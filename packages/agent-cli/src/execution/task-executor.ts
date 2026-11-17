import type {
  AgentTaskCancelMessage,
  AgentTaskCheckpointMessage,
  AgentTaskClientMessage,
  AgentTaskCompleteMessage,
  AgentTaskFailMessage,
  AgentTaskNackMessage,
  AgentTaskOfferMessage,
  AgentTaskPauseMessage,
  AgentTaskProgressMessage,
  AgentTaskRenewMessage,
  AgentTaskRenewedMessage,
} from '@luxray/shared';
import { runTestJob } from './test-job.js';

export interface TaskExecutorLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  debug: (...args: unknown[]) => void;
}

export interface TaskExecutorOptions {
  readonly agentId: string;
  /** Transport sink. Returns false when the socket is not currently usable. */
  readonly send: (message: AgentTaskClientMessage) => boolean;
  /** Jobs this process will run at once. M3 defaults to a single job. */
  readonly maxConcurrentJobs?: number;
  /** Hard limit for one job; exceeding it fails the task. */
  readonly maxJobDurationMs?: number;
  /** Minimum gap between progress frames. */
  readonly progressIntervalMs?: number;
  /** Overrides lease-based renewal interval. */
  readonly leaseRenewIntervalMs?: number;
  /** Largest checkpoint payload the transport will carry. */
  readonly checkpointMaxBytes?: number;
  readonly testSteps?: number;
  readonly testStepDelayMs?: number;
  readonly now?: () => number;
  readonly logger?: TaskExecutorLogger;
}

type StopReason = 'cancel' | 'pause' | 'superseded' | 'fenced' | 'timeout' | 'shutdown';

interface ActiveJob {
  readonly key: string;
  readonly leaseId: string;
  readonly taskId: string;
  readonly offer: AgentTaskOfferMessage;
  readonly controller: AbortController;
  leaseExpiresAt: number;
  stopReason: StopReason | null;
  settled: boolean;
  lastProgressAt: number;
  lastPercentSent: number;
  pendingProgress: { percent: number; message: string } | null;
  progressTimer: NodeJS.Timeout | null;
  renewTimer: NodeJS.Timeout | null;
  timeoutTimer: NodeJS.Timeout | null;
}

const DEFAULT_MAX_CONCURRENT_JOBS = 1;
const DEFAULT_MAX_JOB_DURATION_MS = 120_000;
const DEFAULT_PROGRESS_INTERVAL_MS = 1_000;
const DEFAULT_CHECKPOINT_MAX_BYTES = 16 * 1024;
const MIN_RENEW_INTERVAL_MS = 1_000;
const MAX_RENEW_INTERVAL_MS = 60_000;
const MAX_ERROR_LENGTH = 2_000;

/**
 * Owns local execution state for assigned jobs.
 *
 * The server is authoritative for leases and lifecycle. This class keeps only
 * what it needs to run work safely: a per-lease dedupe key, an abort signal,
 * throttled progress, and a renewal timer. It deliberately performs no
 * autonomous exploration.
 */
export class TaskExecutor {
  private readonly maxConcurrentJobs: number;
  private readonly maxJobDurationMs: number;
  private readonly progressIntervalMs: number;
  private readonly leaseRenewIntervalMs: number | null;
  private readonly checkpointMaxBytes: number;
  private readonly testSteps: number | undefined;
  private readonly testStepDelayMs: number | undefined;
  private readonly now: () => number;
  private readonly logger: TaskExecutorLogger;

  private readonly running = new Map<string, ActiveJob>();
  private readonly runs = new Map<string, Promise<void>>();
  private readonly queued: AgentTaskOfferMessage[] = [];
  private shuttingDown = false;

  constructor(private readonly options: TaskExecutorOptions) {
    this.maxConcurrentJobs = clampInt(options.maxConcurrentJobs ?? DEFAULT_MAX_CONCURRENT_JOBS, 1, 16);
    this.maxJobDurationMs = Math.max(1, options.maxJobDurationMs ?? DEFAULT_MAX_JOB_DURATION_MS);
    this.progressIntervalMs = Math.max(0, options.progressIntervalMs ?? DEFAULT_PROGRESS_INTERVAL_MS);
    this.leaseRenewIntervalMs = options.leaseRenewIntervalMs ?? null;
    this.checkpointMaxBytes = Math.max(
      256,
      options.checkpointMaxBytes ?? DEFAULT_CHECKPOINT_MAX_BYTES,
    );
    this.testSteps = options.testSteps;
    this.testStepDelayMs = options.testStepDelayMs;
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? {
      info: (...args) => console.log('[TaskExecutor]', ...args),
      warn: (...args) => console.warn('[TaskExecutor:WARN]', ...args),
      error: (...args) => console.error('[TaskExecutor:ERROR]', ...args),
      debug: () => {},
    };
  }

  public getRunningJobCount(): number {
    return this.running.size;
  }

  public getQueuedJobCount(): number {
    return this.queued.length;
  }

  /** Accepts an offer. Duplicate offers for the same lease are acknowledged twice. */
  public handleOffer(offer: AgentTaskOfferMessage): void {
    if (this.shuttingDown) return;

    if (offer.leaseExpiresAt <= this.now()) {
      this.logger.warn(
        `Ignoring expired offer for task ${offer.task.id} (lease ${offer.leaseId}).`,
      );
      return;
    }

    const key = this.jobKey(offer.task.id, offer.leaseId);
    const existing = this.running.get(key);
    if (existing) {
      // At-least-once delivery after a reconnect: acknowledge again, never run
      // the same lease twice in this process.
      this.sendAck(offer);
      return;
    }

    if (this.queued.some((entry) => this.jobKey(entry.task.id, entry.leaseId) === key)) {
      return;
    }

    if (this.running.size >= this.maxConcurrentJobs) {
      this.queued.push(offer);
      this.logger.info(
        `Queued task ${offer.task.id}; ${this.running.size}/${this.maxConcurrentJobs} jobs active.`,
      );
      return;
    }

    this.start(offer);
  }

  public handleCancel(message: AgentTaskCancelMessage): void {
    for (const job of this.running.values()) {
      if (job.taskId !== message.taskId) continue;
      if (message.leaseId !== null && message.leaseId !== job.leaseId) continue;
      this.stop(job, 'cancel');
    }
  }

  public handlePause(message: AgentTaskPauseMessage): void {
    for (const job of this.running.values()) {
      if (job.taskId === message.taskId) this.stop(job, 'pause');
    }
  }

  public handleNack(message: AgentTaskNackMessage): void {
    // A retryable rejection is a transient action failure; keep executing and
    // let the next progress frame or renewal retry. Fencing is final.
    if (message.retryable) return;

    for (const job of this.running.values()) {
      if (job.taskId !== message.taskId) continue;
      if (message.leaseId !== null && message.leaseId !== job.leaseId) continue;
      this.stop(job, 'fenced');
    }
  }

  public handleRenewed(message: AgentTaskRenewedMessage): void {
    for (const job of this.running.values()) {
      if (job.taskId === message.taskId && job.leaseId === message.leaseId) {
        job.leaseExpiresAt = message.leaseExpiresAt;
      }
    }
  }

  /** Stops everything and waits for in-flight jobs to unwind. */
  public async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.queued.length = 0;

    for (const job of [...this.running.values()]) {
      this.stop(job, 'shutdown');
    }

    await Promise.allSettled([...this.runs.values()]);
  }

  private start(offer: AgentTaskOfferMessage): void {
    const job: ActiveJob = {
      key: this.jobKey(offer.task.id, offer.leaseId),
      leaseId: offer.leaseId,
      taskId: offer.task.id,
      offer,
      controller: new AbortController(),
      leaseExpiresAt: offer.leaseExpiresAt,
      stopReason: null,
      settled: false,
      lastProgressAt: 0,
      lastPercentSent: 0,
      pendingProgress: null,
      progressTimer: null,
      renewTimer: null,
      timeoutTimer: null,
    };

    this.running.set(job.key, job);
    this.sendAck(offer);
    this.startRenewal(job);

    job.timeoutTimer = setTimeout(() => {
      this.stop(job, 'timeout');
    }, this.maxJobDurationMs);
    job.timeoutTimer.unref?.();

    this.logger.info(
      `Starting ${offer.task.jobType} task ${offer.task.id} (lease ${offer.leaseId}, attempt ${offer.attempt}).`,
    );

    const run = this.execute(job).finally(() => {
      this.settle(job);
    });
    this.runs.set(job.key, run);
  }

  private async execute(job: ActiveJob): Promise<void> {
    try {
      if (job.offer.task.jobType !== 'TEST') {
        this.sendFailure(
          job,
          `Job type ${job.offer.task.jobType} is not executable by this agent build. ` +
            'Isolated browser exploration is scheduled for Milestone 4.',
        );
        return;
      }

      const result = await runTestJob(this.jobContext(job), {
        steps: this.testSteps,
        stepDelayMs: this.testStepDelayMs,
      });

      if (job.stopReason !== null) return;

      const message: AgentTaskCompleteMessage = {
        ...this.base(),
        type: 'task.complete',
        taskId: job.taskId,
        leaseId: job.leaseId,
        summary: {
          jobType: job.offer.task.jobType,
          steps: result.steps,
          completedSteps: result.completedSteps,
          durationMs: result.durationMs,
        },
      };
      this.send(message);
      this.logger.info(`Task ${job.taskId} completed in ${result.durationMs}ms.`);
    } catch (err) {
      if (job.stopReason === 'timeout') {
        this.sendFailure(
          job,
          `Job exceeded the local ${this.maxJobDurationMs}ms execution limit.`,
        );
        return;
      }
      if (job.stopReason !== null || job.controller.signal.aborted) {
        this.logger.debug(`Task ${job.taskId} stopped (${job.stopReason ?? 'aborted'}).`);
        return;
      }
      this.sendFailure(job, this.errorMessage(err));
    }
  }

  private jobContext(job: ActiveJob): {
    signal: AbortSignal;
    reportProgress: (percent: number, message: string) => void;
    checkpoint: (label: string, state: Record<string, unknown>) => void;
    sleep: (ms: number) => Promise<void>;
  } {
    return {
      signal: job.controller.signal,
      reportProgress: (percent, message) => this.reportProgress(job, percent, message),
      checkpoint: (label, state) => this.reportCheckpoint(job, label, state),
      sleep: (ms) => this.sleep(ms, job.controller.signal),
    };
  }

  /** Abortable delay so cancellation and timeout do not wait for a step. */
  private sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(abortError());
        return;
      }

      const onAbort = (): void => {
        clearTimeout(timer);
        reject(abortError());
      };

      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);

      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private reportProgress(job: ActiveJob, percent: number, message: string): void {
    if (job.settled || job.stopReason !== null) return;

    // Progress is a monotonic contract: consumers assume a percentage never
    // moves backwards. A throttled flush must not resurrect an older value
    // after a newer direct send.
    const value = Math.max(0, Math.min(100, Math.round(percent)));
    if (value < job.lastPercentSent) return;

    const now = this.now();
    if (now - job.lastProgressAt < this.progressIntervalMs) {
      if (job.pendingProgress === null || value >= job.pendingProgress.percent) {
        job.pendingProgress = { percent: value, message };
      }
      if (!job.progressTimer) {
        job.progressTimer = setTimeout(() => {
          job.progressTimer = null;
          this.flushProgress(job);
        }, this.progressIntervalMs);
        job.progressTimer.unref?.();
      }
      return;
    }

    this.sendProgress(job, value, message);
  }

  private flushProgress(job: ActiveJob): void {
    if (job.settled || job.stopReason !== null) return;
    const pending = job.pendingProgress;
    if (!pending) return;
    this.sendProgress(job, pending.percent, pending.message);
  }

  private sendProgress(job: ActiveJob, percent: number, message: string): void {
    // A direct send supersedes anything queued for the throttle window.
    if (job.progressTimer) {
      clearTimeout(job.progressTimer);
      job.progressTimer = null;
    }
    job.pendingProgress = null;
    job.lastPercentSent = Math.max(job.lastPercentSent, percent);

    const progress: AgentTaskProgressMessage = {
      ...this.base(),
      type: 'task.progress',
      taskId: job.taskId,
      leaseId: job.leaseId,
      percent: job.lastPercentSent,
      message,
    };
    job.lastProgressAt = this.now();
    this.send(progress);
  }

  private reportCheckpoint(job: ActiveJob, label: string, state: Record<string, unknown>): void {
    if (job.settled || job.stopReason !== null) return;

    const serialized = JSON.stringify(state);
    if (Buffer.byteLength(serialized, 'utf8') > this.checkpointMaxBytes) {
      this.logger.warn(
        `Skipping checkpoint "${label}" for task ${job.taskId}: exceeds ${this.checkpointMaxBytes} bytes.`,
      );
      return;
    }

    const message: AgentTaskCheckpointMessage = {
      ...this.base(),
      type: 'task.checkpoint',
      taskId: job.taskId,
      leaseId: job.leaseId,
      label,
      state,
    };
    this.send(message);
  }

  private sendAck(offer: AgentTaskOfferMessage): void {
    this.send({
      ...this.base(),
      type: 'task.ack',
      taskId: offer.task.id,
      leaseId: offer.leaseId,
    });
  }

  private sendFailure(job: ActiveJob, error: string): void {
    const message: AgentTaskFailMessage = {
      ...this.base(),
      type: 'task.fail',
      taskId: job.taskId,
      leaseId: job.leaseId,
      error: error.slice(0, MAX_ERROR_LENGTH),
    };
    this.send(message);
    this.logger.warn(`Task ${job.taskId} failed: ${message.error}`);
  }

  private startRenewal(job: ActiveJob): void {
    const interval =
      this.leaseRenewIntervalMs ??
      clampInt(
        Math.floor((job.leaseExpiresAt - this.now()) / 3),
        MIN_RENEW_INTERVAL_MS,
        MAX_RENEW_INTERVAL_MS,
      );

    job.renewTimer = setInterval(() => {
      if (job.settled || job.stopReason !== null) return;
      const message: AgentTaskRenewMessage = {
        ...this.base(),
        type: 'task.renew',
        taskId: job.taskId,
        leaseId: job.leaseId,
      };
      this.send(message);
    }, interval);
    job.renewTimer.unref?.();
  }

  private stop(job: ActiveJob, reason: StopReason): void {
    if (job.settled) return;
    // Timeout and fencing are terminal; they must not be overwritten by a late
    // cancel frame for the same job.
    if (job.stopReason === null) {
      job.stopReason = reason;
      this.logger.info(`Stopping task ${job.taskId}: ${reason}.`);
    }
    job.controller.abort();
  }

  private settle(job: ActiveJob): void {
    if (job.settled) return;
    job.settled = true;

    if (job.progressTimer) {
      clearTimeout(job.progressTimer);
      job.progressTimer = null;
    }
    if (job.renewTimer) {
      clearInterval(job.renewTimer);
      job.renewTimer = null;
    }
    if (job.timeoutTimer) {
      clearTimeout(job.timeoutTimer);
      job.timeoutTimer = null;
    }

    this.running.delete(job.key);
    this.runs.delete(job.key);
    this.pump();
  }

  private pump(): void {
    if (this.shuttingDown) return;

    while (this.running.size < this.maxConcurrentJobs && this.queued.length > 0) {
      const next = this.queued.shift();
      if (!next) return;

      if (next.leaseExpiresAt <= this.now()) {
        this.logger.warn(`Dropping queued offer for task ${next.task.id}: lease expired.`);
        continue;
      }
      if (this.running.has(this.jobKey(next.task.id, next.leaseId))) continue;

      this.start(next);
    }
  }

  private send(message: AgentTaskClientMessage): boolean {
    try {
      return this.options.send(message);
    } catch (err) {
      this.logger.warn(`Failed to send ${message.type}: ${(err as Error).message}`);
      return false;
    }
  }

  private base(): { version: '1.0'; agentId: string; timestamp: number } {
    return {
      version: '1.0',
      agentId: this.options.agentId,
      timestamp: Date.now(),
    };
  }

  private jobKey(taskId: string, leaseId: string): string {
    return `${taskId}:${leaseId}`;
  }

  private errorMessage(err: unknown): string {
    if (err instanceof Error && err.message.trim().length > 0) return err.message;
    return 'Unknown execution error.';
  }
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function abortError(): Error {
  const error = new Error('Job aborted.');
  error.name = 'AbortError';
  return error;
}
