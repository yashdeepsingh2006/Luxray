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
  ExplorationOpenApiSpec,
  ExplorationReport,
  ExplorationTask,
} from '@luxray/shared';
import { runTestJob } from './test-job.js';

export interface TaskExecutorLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  debug: (...args: unknown[]) => void;
}

/** What a job implementation may use while it runs. */
export interface JobExecutionContext {
  readonly signal: AbortSignal;
  readonly reportProgress: (percent: number, message: string) => void;
  readonly checkpoint: (label: string, state: Record<string, unknown>) => void;
  readonly sleep: (ms: number) => Promise<void>;
}

/**
 * What an exploration run hands back.
 *
 * The summary is free-form and lands in the task history; the report is the
 * typed outcome and rides in the completion frame, so the control plane stores
 * it atomically with the COMPLETED status.
 */
export interface ExplorationJobResult {
  readonly summary: Record<string, unknown>;
  readonly report: ExplorationReport;
  /**
   * Specifications generated from captured traffic, omitted when the crawl saw
   * no API traffic or the documents exceeded the transport budget.
   */
  readonly openApi?: ExplorationOpenApiSpec;
}

/**
 * Executes one `EXPLORATION` job. Injected rather than imported so the executor
 * keeps no browser dependency: the CLI supplies the isolated browser worker.
 */
export type ExplorationJobRunner = (
  execution: JobExecutionContext,
  task: ExplorationTask,
) => Promise<ExplorationJobResult>;

export type JobOutcome = 'completed' | 'failed' | 'stopped';

/** Result of waiting for a specific task to start executing locally. */
export type JobStartOutcome = 'started' | 'timeout';

/** How a job ended, for callers that drive one task at a time. */
export interface JobFinishedInfo {
  readonly taskId: string;
  readonly leaseId: string;
  readonly jobType: string;
  readonly outcome: JobOutcome;
  readonly stopReason: StopReason | null;
  readonly error: string | null;
}

export interface TaskExecutorOptions {
  readonly agentId: string;
  /** Transport sink. Returns false when the socket is not currently usable. */
  readonly send: (message: AgentTaskClientMessage) => boolean;
  /** Jobs this process will run at once. M3 defaults to a single job. */
  readonly maxConcurrentJobs?: number;
  /** Hard limit for one job; exceeding it fails the task. */
  readonly maxJobDurationMs?: number;
  /** Hard limit for one exploration job; browsers are slower than test jobs. */
  readonly explorationMaxDurationMs?: number;
  /** Minimum gap between progress frames. */
  readonly progressIntervalMs?: number;
  /** Overrides lease-based renewal interval. */
  readonly leaseRenewIntervalMs?: number;
  /** Largest checkpoint payload the transport will carry. */
  readonly checkpointMaxBytes?: number;
  /** Runs `EXPLORATION` offers. Without it, exploration fails honestly. */
  readonly explorationRunner?: ExplorationJobRunner;
  /** Fires exactly once per job, whatever the ending was. */
  readonly onJobFinished?: (info: JobFinishedInfo) => void;
  readonly testSteps?: number;
  readonly testStepDelayMs?: number;
  readonly now?: () => number;
  readonly logger?: TaskExecutorLogger;
}

type StopReason = 'cancel' | 'pause' | 'superseded' | 'fenced' | 'timeout' | 'shutdown';

interface StartWaiter {
  readonly resolve: (outcome: JobStartOutcome) => void;
  timer: NodeJS.Timeout | null;
}

interface ActiveJob {
  readonly key: string;
  readonly leaseId: string;
  readonly taskId: string;
  readonly offer: AgentTaskOfferMessage;
  readonly controller: AbortController;
  leaseExpiresAt: number;
  stopReason: StopReason | null;
  settled: boolean;
  outcome: JobOutcome | null;
  outcomeError: string | null;
  lastProgressAt: number;
  lastPercentSent: number;
  pendingProgress: { percent: number; message: string } | null;
  progressTimer: NodeJS.Timeout | null;
  renewTimer: NodeJS.Timeout | null;
  timeoutTimer: NodeJS.Timeout | null;
}

const DEFAULT_MAX_CONCURRENT_JOBS = 1;
const DEFAULT_MAX_JOB_DURATION_MS = 120_000;
const DEFAULT_EXPLORATION_MAX_DURATION_MS = 10 * 60_000;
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
  private readonly explorationMaxDurationMs: number;
  private readonly progressIntervalMs: number;
  private readonly leaseRenewIntervalMs: number | null;
  private readonly checkpointMaxBytes: number;
  private readonly explorationRunner: ExplorationJobRunner | null;
  private readonly testSteps: number | undefined;
  private readonly testStepDelayMs: number | undefined;
  private readonly now: () => number;
  private readonly logger: TaskExecutorLogger;

  private readonly running = new Map<string, ActiveJob>();
  private readonly runs = new Map<string, Promise<void>>();
  private readonly queued: AgentTaskOfferMessage[] = [];
  /** Tasks this process has accepted a lease for, used by `waitForJobStarted`. */
  private readonly startedTaskIds = new Set<string>();
  private readonly startWaiters = new Map<string, StartWaiter[]>();
  private shuttingDown = false;

  constructor(private readonly options: TaskExecutorOptions) {
    this.maxConcurrentJobs = clampInt(options.maxConcurrentJobs ?? DEFAULT_MAX_CONCURRENT_JOBS, 1, 16);
    this.maxJobDurationMs = Math.max(1, options.maxJobDurationMs ?? DEFAULT_MAX_JOB_DURATION_MS);
    this.explorationMaxDurationMs = Math.max(
      1,
      options.explorationMaxDurationMs ?? DEFAULT_EXPLORATION_MAX_DURATION_MS,
    );
    this.progressIntervalMs = Math.max(0, options.progressIntervalMs ?? DEFAULT_PROGRESS_INTERVAL_MS);
    this.leaseRenewIntervalMs = options.leaseRenewIntervalMs ?? null;
    this.checkpointMaxBytes = Math.max(
      256,
      options.checkpointMaxBytes ?? DEFAULT_CHECKPOINT_MAX_BYTES,
    );
    this.explorationRunner = options.explorationRunner ?? null;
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

  /**
   * Resolves once this process has begun executing `taskId`, or with
   * `'timeout'` when no offer arrives within `timeoutMs`.
   *
   * This bounds the handoff only, never the work: a crawl of a heavy site
   * legitimately takes minutes, and its own limits decide when to give up. The
   * already-started set is checked first because an offer can be acknowledged
   * before the caller learns the task id, so a bare timer would race.
   */
  public waitForJobStarted(taskId: string, timeoutMs: number): Promise<JobStartOutcome> {
    if (this.startedTaskIds.has(taskId)) return Promise.resolve('started');

    return new Promise<JobStartOutcome>((resolve) => {
      const waiter: StartWaiter = { resolve, timer: null };
      waiter.timer = setTimeout(
        () => this.settleStartWaiter(taskId, waiter, 'timeout'),
        Math.max(0, timeoutMs),
      );
      waiter.timer.unref?.();

      const waiters = this.startWaiters.get(taskId) ?? [];
      waiters.push(waiter);
      this.startWaiters.set(taskId, waiters);
    });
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
    if (message.retryable) {
      this.logger.debug(
        `Task ${message.taskId}: ${message.code} — ${message.message} (retryable, still running).`,
      );
      return;
    }

    this.logger.warn(
      `Task ${message.taskId} rejected by the control plane: ${message.code} — ${message.message}`,
    );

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

  /**
   * Fails every in-flight job with an operator-supplied reason, then stops it.
   *
   * `shutdown()` alone leaves the server to reclaim the task when the lease
   * expires, which is right for an abrupt exit but wrong for Ctrl+C: the
   * operator deliberately stopped the run, and the task history should say so
   * immediately instead of waiting out the lease.
   */
  public failActiveJobs(reason: string): void {
    for (const job of [...this.running.values()]) {
      if (job.settled) continue;
      this.sendFailure(job, reason);
      this.stop(job, 'shutdown');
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

  /** Records a start and wakes anyone watching for this task. */
  private noteJobStarted(taskId: string): void {
    this.startedTaskIds.add(taskId);

    const waiters = this.startWaiters.get(taskId);
    if (!waiters) return;
    this.startWaiters.delete(taskId);

    for (const waiter of waiters) {
      if (waiter.timer) {
        clearTimeout(waiter.timer);
        waiter.timer = null;
      }
      waiter.resolve('started');
    }
  }

  private settleStartWaiter(
    taskId: string,
    waiter: StartWaiter,
    outcome: JobStartOutcome,
  ): void {
    if (waiter.timer) {
      clearTimeout(waiter.timer);
      waiter.timer = null;
    }

    const waiters = this.startWaiters.get(taskId);
    if (waiters) {
      const index = waiters.indexOf(waiter);
      if (index >= 0) waiters.splice(index, 1);
      if (waiters.length === 0) this.startWaiters.delete(taskId);
    }

    waiter.resolve(outcome);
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
      outcome: null,
      outcomeError: null,
      lastProgressAt: 0,
      lastPercentSent: 0,
      pendingProgress: null,
      progressTimer: null,
      renewTimer: null,
      timeoutTimer: null,
    };

    this.running.set(job.key, job);
    this.noteJobStarted(job.taskId);
    this.sendAck(offer);
    this.startRenewal(job);

    job.timeoutTimer = setTimeout(() => {
      this.stop(job, 'timeout');
    }, this.jobDurationLimitMs(offer.task.jobType));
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
      const jobType = job.offer.task.jobType;

      if (jobType === 'TEST') {
        const result = await runTestJob(this.jobContext(job), {
          steps: this.testSteps,
          stepDelayMs: this.testStepDelayMs,
        });

        if (job.stopReason !== null) return;

        this.sendCompletion(job, {
          jobType,
          steps: result.steps,
          completedSteps: result.completedSteps,
          durationMs: result.durationMs,
        });
        this.logger.info(`Task ${job.taskId} completed in ${result.durationMs}ms.`);
        return;
      }

      if (jobType === 'EXPLORATION') {
        if (!this.explorationRunner) {
          this.sendFailure(
            job,
            'This agent build has no exploration runner installed, so it cannot execute EXPLORATION jobs.',
          );
          return;
        }

        const startedAt = this.now();
        const { summary, report, openApi } = await this.explorationRunner(
          this.jobContext(job),
          job.offer.task,
        );
        if (job.stopReason !== null) return;

        this.sendCompletion(
          job,
          {
            jobType,
            durationMs: this.now() - startedAt,
            ...summary,
          },
          report,
          openApi,
        );
        this.logger.info(
          `Exploration task ${job.taskId} completed in ${this.now() - startedAt}ms.`,
        );
        return;
      }

      this.sendFailure(
        job,
        `Job type ${String(jobType)} is not executable by this agent build.`,
      );
    } catch (err) {
      if (job.stopReason === 'timeout') {
        this.sendFailure(
          job,
          `Job exceeded the local ${this.jobDurationLimitMs(job.offer.task.jobType)}ms execution limit.`,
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

  private sendCompletion(
    job: ActiveJob,
    summary: Record<string, unknown>,
    report?: ExplorationReport,
    openApi?: ExplorationOpenApiSpec,
  ): void {
    const message: AgentTaskCompleteMessage = {
      ...this.base(),
      type: 'task.complete',
      taskId: job.taskId,
      leaseId: job.leaseId,
      summary,
      ...(report ? { report } : {}),
      ...(openApi ? { openApi } : {}),
    };
    if (!this.send(message)) {
      // Silently claiming success while the report never left the process is
      // the worst possible failure mode; make it visible and make the command
      // exit non-zero instead of reporting a completion the server never saw.
      const error =
        'The completion report could not be sent because the agent transport is closed.';
      this.logger.error(
        `Could not report completion for task ${job.taskId}: ${error} ` +
          'The lease will expire and the queue will decide what happens next.',
      );
      job.outcome = 'failed';
      job.outcomeError = error;
      return;
    }
    if (job.outcome === null) job.outcome = 'completed';
  }

  private jobDurationLimitMs(jobType: string): number {
    return jobType === 'EXPLORATION' ? this.explorationMaxDurationMs : this.maxJobDurationMs;
  }

  private jobContext(job: ActiveJob): JobExecutionContext {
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
    if (!this.send(message)) {
      this.logger.warn(
        `Could not report failure for task ${job.taskId}: the transport is closed. ` +
          'The lease will expire and the queue will decide what happens next.',
      );
    }
    this.logger.warn(`Task ${job.taskId} failed: ${message.error}`);
    if (job.outcome === null) {
      job.outcome = 'failed';
      job.outcomeError = message.error;
    }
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

    try {
      this.options.onJobFinished?.({
        taskId: job.taskId,
        leaseId: job.leaseId,
        jobType: job.offer.task.jobType,
        outcome: job.outcome ?? 'stopped',
        stopReason: job.stopReason,
        error: job.outcomeError,
      });
    } catch (err) {
      this.logger.warn(`onJobFinished listener failed: ${(err as Error).message}`);
    }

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
