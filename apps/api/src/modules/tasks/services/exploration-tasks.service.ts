import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import * as crypto from 'node:crypto';
import type {
  CrawlPageResult,
  ExplorationJobType,
  ExplorationOpenApiDocument,
  ExplorationOpenApiFormat,
  ExplorationOpenApiSummary,
  ExplorationReport,
  ExplorationReportAuthentication,
  ExplorationReportLimits,
  ExplorationReportTotals,
  ExplorationTask,
  ExplorationTaskCheckpoint,
  ExplorationTaskEvent,
  ExplorationTaskOpenApi,
  ExplorationTaskPage,
  ExplorationTaskProgress,
  ExplorationTaskReport,
  ExplorationTaskScope,
  ExplorationTaskStatus,
  ListExplorationTasksResponse,
  ReportableExplorationTaskStatus,
  TaskProcessingStatus,
} from '@luxray/shared';
import { CONFIG, type AppConfig } from '../../../config/app-config';
import { AGENT_REPOSITORY, type AgentRepository } from '../../agents/domain/agent.repository';
import { ExplorationTaskEntity } from '../domain/exploration-task.entity';
import type {
  StoredTaskOpenApi,
  TaskCursor,
  TransitionOpenApiDocumentInput,
  TransitionOpenApiInput,
  TransitionReportInput,
} from '../domain/task.repository';
import {
  TASK_REPOSITORY,
  TaskOpenApiConflictError,
  TaskReportConflictError,
  type ExplorationTaskRepository,
} from '../domain/task.repository';
import {
  canTransitionExploration,
  canTransitionProcessing,
  isExplorationTaskStatus,
  isTaskProcessingStatus,
  REPORTABLE_EXPLORATION_STATUSES,
} from '../domain/task-status';

const MAX_NAME_LENGTH = 120;
const MAX_URL_LENGTH = 2048;
const MAX_IDEMPOTENCY_KEY_LENGTH = 200;
const MAX_SCOPE_BYTES = 16 * 1024;
const MAX_CHECKPOINT_BYTES = 256 * 1024;
const MAX_SUMMARY_BYTES = 16 * 1024;
/** A report is metadata only; anything larger is a bug, not a big crawl. */
const MAX_REPORT_BYTES = 64 * 1024;
const MAX_REPORT_PAGES = 10_000;
const MAX_PROGRESS_MESSAGE_LENGTH = 500;
const MAX_ALLOWED_DOMAINS = 20;
const MAX_LIST_LIMIT = 100;
const DEFAULT_LIST_LIMIT = 20;
const DEFAULT_MAX_ATTEMPTS = 3;
const MAX_ATTEMPTS_LIMIT = 10;
const MAX_SWEEP_BATCH = 50;
const EVENT_PAGE_SIZE = 100;
const DETAIL_EVENT_LIMIT = 50;
/** Hard cap on page rows returned for one task; a crawl limit, not a UI page. */
const MAX_TASK_PAGES = 5_000;
const DEFAULT_TEST_START_URL = 'https://test-job.luxray.invalid/';

const SCOPE_KEYS = ['allowedDomains', 'maxDepth', 'maxPages', 'includeSubdomains'] as const;

const REPORT_KEYS = [
  'version',
  'taskId',
  'attempt',
  'outcome',
  'startUrl',
  'startedAt',
  'finishedAt',
  'durationMs',
  'truncatedByLimit',
  'limits',
  'totals',
  'authentication',
  'pageCount',
  'pageDigest',
  'artifactDir',
] as const;

const REPORT_LIMIT_KEYS = [
  'maxPages',
  'maxDepth',
  'pageTimeoutMs',
  'settleTimeoutMs',
  'maxDurationMs',
  'checkpointEveryPages',
] as const;

const REPORT_TOTAL_KEYS = [
  'pagesVisited',
  'pagesFailed',
  'duplicatePages',
  'authRequiredPages',
  'transactionsCaptured',
  'linksDiscovered',
  'frontierRemaining',
] as const;

const REPORT_AUTH_KEYS = ['strategy', 'loginUrl', 'finalUrl', 'cookies', 'headers'] as const;

const REPORT_AUTH_STRATEGIES = [
  'form',
  'manual',
  'headers',
  'cookies',
  'session',
] as const;

const REPORT_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

/**
 * A specification is generated, not typed by an operator: this is a sanity
 * ceiling, not a product limit. The agent's transport budget is 768 KiB for
 * both documents together; the API accepts a little more so a policy change in
 * the agent does not require a lockstep server release.
 */
const MAX_OPENAPI_DOCUMENT_BYTES = 900 * 1024;
const MAX_OPENAPI_TOTAL_BYTES = 1024 * 1024;
/**
 * Ceiling for the sizes an omitted specification may report.
 *
 * Omitted documents do not travel in the completion frame, so the transport
 * budget above does not apply to their counts. The only genuine bound is
 * storage: both counts land in PostgreSQL `integer` columns. A crawl large
 * enough to exceed this cannot be recorded at all, which is a schema limit
 * rather than a policy choice, and it is far above any spec a crawl produces.
 */
const MAX_OPENAPI_METADATA_BYTES = 2_147_483_647;
const MAX_OPENAPI_ENDPOINTS = 100_000;
const MAX_OPENAPI_RELATIONSHIPS = 1_000_000;
const OPENAPI_KEYS = ['version', 'taskId', 'attempt', 'summary', 'json', 'yaml'] as const;
const OPENAPI_SUMMARY_KEYS = [
  'version',
  'endpointCount',
  'schemaCount',
  'relationshipCount',
  'sourceTransactions',
  'generatedAt',
  'jsonBytes',
  'yamlBytes',
  'omission',
] as const;
const OPENAPI_DOCUMENT_KEYS = ['format', 'contentType', 'byteLength', 'content'] as const;
const OPENAPI_OMISSION_KEYS = ['reason', 'limitBytes', 'byteLength'] as const;

const DOMAIN_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export interface CreateTaskOptions {
  readonly startUrl?: string;
  readonly jobType?: ExplorationJobType;
  readonly name?: string;
  readonly scope?: ExplorationTaskScope;
  readonly maxAttempts?: number;
  readonly idempotencyKey?: string | null;
  /** Set when an agent requested the task from its own CLI. */
  readonly createdByAgentId?: string | null;
}

export type TaskAssignmentListener = (task: ExplorationTask) => void;

/**
 * Control-plane change the gateway must push to a live agent. The lease is
 * captured before the transition clears it, so the agent can be told exactly
 * which execution was stopped.
 */
export interface TaskControlEvent {
  readonly type: 'CANCELLED' | 'PAUSED';
  readonly agentId: string;
  readonly workspaceId: string;
  readonly taskId: string;
  readonly leaseId: string | null;
  readonly reason: string;
}

export type TaskControlListener = (event: TaskControlEvent) => void;

/**
 * One durable lifecycle change, as it happened.
 *
 * The service emits this after the repository accepted the change, so it is a
 * fact, not an intention: a rejected transition emits nothing. It mirrors the
 * row in `exploration_task_events`; that table remains the history of record and
 * this exists so the same fact can leave the process without a database query.
 */
export interface TaskLifecycleEvent {
  readonly task: ExplorationTask;
  readonly type: string;
  readonly detail: Record<string, unknown> | null;
}

export type TaskLifecycleListener = (event: TaskLifecycleEvent) => void;

@Injectable()
export class ExplorationTasksService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ExplorationTasksService.name);
  private sweepTimer: NodeJS.Timeout | null = null;
  private readonly assignmentListeners = new Set<TaskAssignmentListener>();
  private readonly controlListeners = new Set<TaskControlListener>();
  private readonly lifecycleListeners = new Set<TaskLifecycleListener>();

  constructor(
    @Inject(TASK_REPOSITORY) private readonly repository: ExplorationTaskRepository,
    @Inject(AGENT_REPOSITORY) private readonly agents: AgentRepository,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** Fires when a task receives a lease, so a connected agent can be offered it. */
  public onAssignment(listener: TaskAssignmentListener): () => void {
    this.assignmentListeners.add(listener);
    return () => {
      this.assignmentListeners.delete(listener);
    };
  }

  /** Fires when an operator cancels or pauses work an agent may still run. */
  public onControl(listener: TaskControlListener): () => void {
    this.controlListeners.add(listener);
    return () => {
      this.controlListeners.delete(listener);
    };
  }

  /** Fires after every accepted lifecycle change. Never fires twice for one row. */
  public onLifecycle(listener: TaskLifecycleListener): () => void {
    this.lifecycleListeners.add(listener);
    return () => {
      this.lifecycleListeners.delete(listener);
    };
  }

  public async onModuleInit(): Promise<void> {
    // Leases issued by a previous process cannot be honoured: that process is
    // gone. Reclaim them before accepting new work.
    const reclaimed = await this.sweepExpiredLeases();
    if (reclaimed > 0) {
      this.logger.warn(`Reclaimed ${reclaimed} expired task lease(s) at startup.`);
    }

    const ttlMs = this.config.taskLeaseTtlSeconds * 1000;
    const intervalMs = Math.max(5_000, Math.min(60_000, Math.floor(ttlMs / 4)));
    this.sweepTimer = setInterval(() => {
      void this.sweepExpiredLeases().catch((error: unknown) => {
        this.logger.error(`Lease sweep failed: ${(error as Error).message}`);
      });
    }, intervalMs);
    this.sweepTimer.unref?.();
  }

  public onModuleDestroy(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Creation and reads                                                       */
  /* ---------------------------------------------------------------------- */

  public async createTask(
    workspaceId: string,
    userId: string | null,
    options: CreateTaskOptions,
  ): Promise<ExplorationTask> {
    const jobType = this.normalizeJobType(options.jobType);
    const startUrl = this.normalizeStartUrl(options.startUrl, jobType);
    const name = this.normalizeName(options.name, startUrl);
    const scope = this.normalizeScope(options.scope, startUrl);
    const maxAttempts = this.normalizeMaxAttempts(options.maxAttempts);
    const idempotencyKey = this.normalizeIdempotencyKey(options.idempotencyKey);
    const fingerprint = fingerprintOf({ startUrl, jobType, name, scope, maxAttempts });

    if (idempotencyKey !== null) {
      const existing = await this.repository.findByIdempotencyKey(workspaceId, idempotencyKey);
      if (existing) {
        this.assertSameRequest(existing, fingerprint);
        return existing.toDto();
      }
    }

    const now = Date.now();
    const task = new ExplorationTaskEntity({
      id: `task_${crypto.randomUUID()}`,
      workspaceId,
      createdByUserId: userId,
      createdByAgentId: options.createdByAgentId ?? null,
      name,
      startUrl,
      jobType,
      scope,
      explorationStatus: 'QUEUED',
      processingStatus: 'NOT_STARTED',
      attempts: 0,
      maxAttempts,
      idempotencyKey,
      requestFingerprint: fingerprint,
      createdAt: now,
      updatedAt: now,
    });

    const { task: stored, replayed } = await this.repository.create({
      task,
      event: {
        type: 'CREATED',
        fromStatus: null,
        toStatus: 'QUEUED',
        actorUserId: userId,
        actorAgentId: options.createdByAgentId ?? null,
        metadata: { startUrl, maxAttempts },
        createdAt: now,
      },
    });

    if (replayed) {
      // Another request won the insert between the lookup and the write.
      this.assertSameRequest(stored, fingerprint);
      return stored.toDto();
    }

    const dto = stored.toDto();
    this.emitLifecycle(dto, 'CREATED', { startUrl, maxAttempts });
    return dto;
  }

  public async listTasks(
    workspaceId: string,
    query: {
      readonly status?: string;
      readonly agentId?: string;
      readonly limit?: number;
      readonly cursor?: string | null;
    },
  ): Promise<ListExplorationTasksResponse> {
    const status = this.parseStatusFilter(query.status);
    const agentId = this.parseAgentFilter(query.agentId);
    const limit = this.parseLimit(query.limit);
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;

    const page = await this.repository.list({
      workspaceId,
      status: status ?? undefined,
      agentId: agentId ?? undefined,
      limit,
      cursor,
    });

    return {
      tasks: page.tasks.map((task) => task.toDto()),
      nextCursor: page.nextCursor ? encodeCursor(page.nextCursor) : null,
    };
  }

  public async getTaskDetail(
    workspaceId: string,
    taskId: string,
  ): Promise<{ task: ExplorationTask; events: readonly ExplorationTaskEvent[] }> {
    const task = await this.requireTask(workspaceId, taskId);
    const events = await this.repository.listEvents(workspaceId, taskId, DETAIL_EVENT_LIMIT);
    return { task: task.toDto(), events };
  }

  public async listTaskEvents(
    workspaceId: string,
    taskId: string,
  ): Promise<readonly ExplorationTaskEvent[]> {
    await this.requireTask(workspaceId, taskId);
    return this.repository.listEvents(workspaceId, taskId, EVENT_PAGE_SIZE);
  }

  public async listTaskCheckpoints(
    workspaceId: string,
    taskId: string,
  ): Promise<readonly ExplorationTaskCheckpoint[]> {
    await this.requireTask(workspaceId, taskId);
    return this.repository.listCheckpoints(workspaceId, taskId, EVENT_PAGE_SIZE);
  }

  public async listTaskPages(
    workspaceId: string,
    taskId: string,
  ): Promise<readonly ExplorationTaskPage[]> {
    await this.requireTask(workspaceId, taskId);
    return this.repository.listPages(workspaceId, taskId, MAX_TASK_PAGES);
  }

  /**
   * The structured outcome of the attempt that completed the task, or null when
   * the task never completed (or completed without a report, as a TEST job can).
   */
  public async getTaskReport(
    workspaceId: string,
    taskId: string,
  ): Promise<ExplorationTaskReport | null> {
    await this.requireTask(workspaceId, taskId);
    return this.repository.findReport(workspaceId, taskId);
  }

  /**
   * Metadata about the specification generated for the completed attempt.
   *
   * Null when the crawl saw no API traffic. The documents themselves are read
   * from {@link getTaskOpenApiDocument}, so listing what is available does not
   * transfer hundreds of kilobytes.
   */
  public async getTaskOpenApi(
    workspaceId: string,
    taskId: string,
  ): Promise<ExplorationTaskOpenApi | null> {
    await this.requireTask(workspaceId, taskId);
    const stored = await this.repository.findOpenApi(workspaceId, taskId);
    if (!stored) return null;
    return {
      taskId: stored.taskId,
      attempt: stored.attempt,
      agentId: stored.agentId,
      receivedAt: stored.receivedAt,
      summary: stored.summary,
    };
  }

  /**
   * One serialization of the stored specification.
   *
   * A spec whose content was omitted because it exceeded the transport budget
   * is a conflict, not a missing resource: the generation happened, the bytes
   * are only on the agent's disk.
   */
  public async getTaskOpenApiDocument(
    workspaceId: string,
    taskId: string,
    format: ExplorationOpenApiFormat,
  ): Promise<ExplorationOpenApiDocument> {
    await this.requireTask(workspaceId, taskId);
    const stored = await this.repository.findOpenApi(workspaceId, taskId);
    if (!stored) {
      throw new NotFoundException('No OpenAPI specification was generated for this task.');
    }

    const document = format === 'json' ? stored.json : stored.yaml;
    if (!document) {
      const omission = stored.summary.omission;
      throw new ConflictException(
        omission
          ? `The OpenAPI ${format} document was not uploaded: ${omission.byteLength} bytes ` +
              `exceeded the ${omission.limitBytes}-byte transport budget. ` +
              'The agent wrote it to the task artifact directory.'
          : `The OpenAPI ${format} document is not available.`,
      );
    }
    return document;
  }

  /**
   * Persists pages that streamed in while the agent crawled.
   *
   * Deliberately silent in the lifecycle feed: the page results have their own
   * stream, and mirroring them again as task events would double every page in
   * the event log. Returns the number of rows inserted or genuinely changed, so
   * a fenced page or an identical redelivery is visible as zero.
   */
  public async recordCrawlPages(
    workspaceId: string,
    agentId: string,
    taskId: string,
    pages: readonly CrawlPageResult[],
  ): Promise<number> {
    return this.repository.appendPages({ workspaceId, taskId, agentId, pages });
  }

  /* ---------------------------------------------------------------------- */
  /* Lifecycle actions                                                        */
  /* ---------------------------------------------------------------------- */

  public async cancelTask(
    workspaceId: string,
    userId: string | null,
    taskId: string,
    actorAgentId: string | null = null,
  ): Promise<ExplorationTask> {
    const task = await this.requireTask(workspaceId, taskId);
    if (task.explorationStatus === 'CANCELLED') return task.toDto();
    this.assertTransition(task, 'CANCELLED');

    const now = Date.now();
    const fencedAgentId = task.assignedAgentId;
    const fencedLeaseId = task.leaseId;
    const updated = await this.repository.transition(workspaceId, taskId, {
      from: [task.explorationStatus],
      to: 'CANCELLED',
      at: now,
      patch: {
        cancelledAt: now,
        assignedAgentId: null,
        leaseId: null,
        leaseExpiresAt: null,
        acknowledgedAt: null,
      },
      event: {
        type: 'CANCELLED',
        fromStatus: task.explorationStatus,
        toStatus: 'CANCELLED',
        actorUserId: userId,
        actorAgentId,
        metadata: fencedAgentId ? { fencedAgentId } : undefined,
        createdAt: now,
      },
    });

    if (updated) {
      const dto = updated.toDto();
      this.emitLifecycle(dto, 'CANCELLED', { fencedAgentId });
      if (fencedAgentId) {
        this.emitControl({
          type: 'CANCELLED',
          agentId: fencedAgentId,
          workspaceId,
          taskId,
          leaseId: fencedLeaseId,
          reason: 'Task was cancelled by a workspace operator.',
        });
      }
      return dto;
    }

    const current = await this.requireTask(workspaceId, taskId);
    if (current.explorationStatus === 'CANCELLED') return current.toDto();
    throw new ConflictException(
      `Task changed to ${current.explorationStatus} before cancellation could be applied.`,
    );
  }

  public async pauseTask(
    workspaceId: string,
    userId: string,
    taskId: string,
  ): Promise<ExplorationTask> {
    const task = await this.requireTask(workspaceId, taskId);
    if (task.explorationStatus === 'PAUSED') return task.toDto();
    this.assertTransition(task, 'PAUSED');

    const now = Date.now();
    const fencedAgentId = task.assignedAgentId;
    const fencedLeaseId = task.leaseId;
    const updated = await this.repository.transition(workspaceId, taskId, {
      from: [task.explorationStatus],
      to: 'PAUSED',
      at: now,
      // Releasing the lease is the point of pausing: a running agent that
      // keeps sending renewals or checkpoints is fenced out immediately.
      patch: {
        pausedAt: now,
        leaseId: null,
        leaseExpiresAt: null,
        acknowledgedAt: null,
      },
      event: {
        type: 'PAUSED',
        fromStatus: task.explorationStatus,
        toStatus: 'PAUSED',
        actorUserId: userId,
        metadata: fencedAgentId ? { fencedAgentId } : undefined,
        createdAt: now,
      },
    });

    if (updated) {
      const dto = updated.toDto();
      this.emitLifecycle(dto, 'PAUSED', { fencedAgentId });
      if (fencedAgentId) {
        this.emitControl({
          type: 'PAUSED',
          agentId: fencedAgentId,
          workspaceId,
          taskId,
          leaseId: fencedLeaseId,
          reason: 'Task was paused by a workspace operator.',
        });
      }
      return dto;
    }
    return this.resolveConcurrentTransition(workspaceId, taskId, 'pause', 'PAUSED');
  }

  public async resumeTask(
    workspaceId: string,
    userId: string,
    taskId: string,
  ): Promise<ExplorationTask> {
    const task = await this.requireTask(workspaceId, taskId);
    if (task.explorationStatus === 'QUEUED') return task.toDto();
    if (task.explorationStatus !== 'PAUSED') {
      throw new ConflictException(
        `Only a paused task can be resumed (current status: ${task.explorationStatus}).`,
      );
    }

    const now = Date.now();
    const updated = await this.repository.transition(workspaceId, taskId, {
      from: ['PAUSED'],
      to: 'QUEUED',
      at: now,
      patch: {
        pausedAt: null,
        assignedAgentId: null,
        leaseId: null,
        leaseExpiresAt: null,
        acknowledgedAt: null,
        progress: null,
        lastError: null,
      },
      event: {
        type: 'RESUMED',
        fromStatus: 'PAUSED',
        toStatus: 'QUEUED',
        actorUserId: userId,
        createdAt: now,
      },
    });

    if (updated) {
      const dto = updated.toDto();
      this.emitLifecycle(dto, 'RESUMED');
      return dto;
    }
    return this.resolveConcurrentTransition(workspaceId, taskId, 'resume', 'QUEUED');
  }

  public async retryTask(
    workspaceId: string,
    userId: string,
    taskId: string,
  ): Promise<ExplorationTask> {
    const task = await this.requireTask(workspaceId, taskId);
    if (task.explorationStatus === 'QUEUED') return task.toDto();
    if (task.explorationStatus !== 'FAILED') {
      throw new ConflictException(
        `Only a failed task can be retried (current status: ${task.explorationStatus}).`,
      );
    }
    if (task.attempts >= task.maxAttempts) {
      throw new ConflictException(
        `Retry budget exhausted (${task.attempts}/${task.maxAttempts} attempts used). Create a new task instead.`,
      );
    }

    const now = Date.now();
    const updated = await this.repository.transition(workspaceId, taskId, {
      from: ['FAILED'],
      to: 'QUEUED',
      at: now,
      patch: {
        lastError: null,
        assignedAgentId: null,
        leaseId: null,
        leaseExpiresAt: null,
        acknowledgedAt: null,
        progress: null,
      },
      event: {
        type: 'RETRY_SCHEDULED',
        fromStatus: 'FAILED',
        toStatus: 'QUEUED',
        actorUserId: userId,
        metadata: { attempts: task.attempts, maxAttempts: task.maxAttempts },
        createdAt: now,
      },
    });

    if (updated) {
      const dto = updated.toDto();
      this.emitLifecycle(dto, 'RETRY_SCHEDULED', {
        attempts: task.attempts,
        maxAttempts: task.maxAttempts,
      });
      return dto;
    }
    return this.resolveConcurrentTransition(workspaceId, taskId, 'retry', 'QUEUED');
  }

  /**
   * Issues a lease and hands the queued task to an agent.
   *
   * The agent does not need to be connected yet: assignment is a durable
   * scheduling decision, and an agent that never picks the job up simply lets
   * the lease expire back into the queue. Requiring a live socket here would
   * make assignment impossible to replay after an API restart.
   */
  public async assignTask(
    workspaceId: string,
    userId: string,
    taskId: string,
    agentId: string,
  ): Promise<ExplorationTask> {
    return this.performAssignment(workspaceId, taskId, agentId, {
      actorUserId: userId,
      actorAgentId: null,
    });
  }

  /**
   * Terminal-first entry point: an agent asks the control plane to run a URL it
   * was given locally. The task is created in the agent's own workspace and
   * assigned to that same agent; no other agent can be named.
   *
   * Agent-originated tasks carry `createdByAgentId` and no user, so the audit
   * trail stays honest about who asked for the crawl.
   */
  public async createAndAssignForAgent(
    agent: { readonly id: string; readonly workspaceId: string },
    options: CreateTaskOptions,
  ): Promise<ExplorationTask> {
    const task = await this.createTask(agent.workspaceId, null, {
      ...options,
      createdByAgentId: agent.id,
    });

    try {
      return await this.performAssignment(agent.workspaceId, task.id, agent.id, {
        actorUserId: null,
        actorAgentId: agent.id,
      });
    } catch (error) {
      // The task exists and is queued, but the CLI asked for immediately
      // runnable work. Cancel it so a broken request does not leave an
      // unassigned task behind that nobody will ever pick up.
      await this.cancelTask(agent.workspaceId, null, task.id, agent.id).catch(() => {});
      throw error;
    }
  }

  private async performAssignment(
    workspaceId: string,
    taskId: string,
    agentId: string,
    actor: { readonly actorUserId: string | null; readonly actorAgentId: string | null },
  ): Promise<ExplorationTask> {
    const agentKey = typeof agentId === 'string' ? agentId.trim() : '';
    if (!agentKey) {
      throw new BadRequestException('agentId is required.');
    }

    const task = await this.requireTask(workspaceId, taskId);
    if (task.explorationStatus !== 'QUEUED') {
      throw new ConflictException(
        `Only a queued task can be assigned (current status: ${task.explorationStatus}).`,
      );
    }
    if (task.attempts >= task.maxAttempts) {
      throw new ConflictException(
        `Retry budget exhausted (${task.attempts}/${task.maxAttempts} attempts used).`,
      );
    }

    const agent = await this.agents.findByWorkspaceAndId(workspaceId, agentKey);
    if (!agent) {
      throw new NotFoundException(`Agent ${agentKey} not found in workspace ${workspaceId}.`);
    }
    if (agent.status === 'REVOKED') {
      throw new ConflictException('Cannot assign work to a revoked agent.');
    }

    const now = Date.now();
    const leaseId = `lease_${crypto.randomUUID()}`;
    const leaseExpiresAt = now + this.config.taskLeaseTtlSeconds * 1000;

    const updated = await this.repository.transition(workspaceId, taskId, {
      from: ['QUEUED'],
      to: 'INITIALIZING',
      at: now,
      patch: {
        assignedAgentId: agent.id,
        leaseId,
        leaseExpiresAt,
        acknowledgedAt: null,
        progress: null,
        incrementAttempts: true,
        startedAt: task.startedAt ?? now,
        lastError: null,
      },
      event: {
        type: 'ASSIGNED',
        fromStatus: 'QUEUED',
        toStatus: 'INITIALIZING',
        actorUserId: actor.actorUserId,
        actorAgentId: actor.actorAgentId,
        metadata: {
          agentId: agent.id,
          leaseExpiresAt,
          attempt: task.attempts + 1,
        },
        createdAt: now,
      },
    });

    if (!updated) {
      throw new ConflictException('Task was assigned or changed by another request.');
    }

    const dto = updated.toDto();
    this.emitAssignment(dto);
    this.emitLifecycle(dto, 'ASSIGNED', {
      agentId: agent.id,
      leaseExpiresAt,
      attempt: task.attempts + 1,
    });
    return dto;
  }

  public async renewTaskLease(
    workspaceId: string,
    taskId: string,
    leaseId: string,
  ): Promise<ExplorationTask> {
    const token = typeof leaseId === 'string' ? leaseId.trim() : '';
    if (!token) {
      throw new BadRequestException('leaseId is required.');
    }

    const task = await this.requireTask(workspaceId, taskId);
    if (task.leaseId === null) {
      throw new ConflictException('Task does not hold a lease.');
    }
    if (task.leaseId !== token) {
      throw new ConflictException('Lease token is no longer current.');
    }

    const now = Date.now();
    if (task.isLeaseExpired(now)) {
      throw new ConflictException('Lease has expired; the task must be reassigned.');
    }

    const leaseExpiresAt = now + this.config.taskLeaseTtlSeconds * 1000;
    const updated = await this.repository.renewLease(workspaceId, taskId, token, leaseExpiresAt, {
      type: 'LEASE_RENEWED',
      fromStatus: null,
      toStatus: null,
      actorAgentId: task.assignedAgentId,
      metadata: { expiresAt: leaseExpiresAt },
      createdAt: now,
    });

    if (!updated) {
      throw new ConflictException('Lease can no longer be renewed for this task state.');
    }

    const dto = updated.toDto();
    this.emitLifecycle(dto, 'LEASE_RENEWED', { expiresAt: leaseExpiresAt });
    return dto;
  }

  /**
   * Execution progress reported by the agent holding the lease. Control-plane
   * targets (pause/cancel/requeue) are intentionally not accepted here: they
   * have dedicated, audited actions.
   */
  public async reportStatus(
    workspaceId: string,
    userId: string | null,
    taskId: string,
    report: {
      readonly status: ReportableExplorationTaskStatus;
      readonly error?: string;
      readonly leaseId?: string | null;
      /** Execution summary the agent reported, kept in the event history. */
      readonly summary?: Record<string, unknown>;
      /**
       * Structured outcome of a crawl. Only an agent sends this, and only with
       * COMPLETED; it is stored in the same transaction as the transition.
       */
      readonly crawlReport?: unknown;
      /**
       * OpenAPI documents generated from the same crawl. Separate from the
       * report because a specification is much larger than crawl metadata.
       */
      readonly openApi?: unknown;
    },
  ): Promise<ExplorationTask> {
    if (!(REPORTABLE_EXPLORATION_STATUSES as readonly string[]).includes(report.status)) {
      throw new BadRequestException(
        `Executions may only report ${REPORTABLE_EXPLORATION_STATUSES.join(', ')}.`,
      );
    }

    const task = await this.requireTask(workspaceId, taskId);

    if (task.leaseId !== null && task.leaseId !== (report.leaseId?.trim() || null)) {
      throw new ConflictException(
        'Status rejected: the supplied lease token is not the current one.',
      );
    }

    const now = Date.now();
    const storedReport =
      report.crawlReport === undefined
        ? undefined
        : this.normalizeCrawlReport(report.crawlReport, task, now);
    const storedOpenApi =
      report.openApi === undefined
        ? undefined
        : this.normalizeOpenApiSpec(report.openApi, task, now);

    if (storedReport && report.status !== 'COMPLETED') {
      throw new BadRequestException('A crawl report accompanies only a COMPLETED status.');
    }
    if (storedOpenApi && report.status !== 'COMPLETED') {
      throw new BadRequestException('An OpenAPI specification accompanies only a COMPLETED status.');
    }
    if (storedOpenApi && !storedReport) {
      throw new BadRequestException(
        'An OpenAPI specification must accompany the crawl report of the same attempt.',
      );
    }
    if (storedOpenApi && storedReport && storedOpenApi.attempt !== storedReport.attempt) {
      throw new BadRequestException(
        'The OpenAPI specification and the crawl report must describe the same attempt.',
      );
    }

    if (task.explorationStatus === report.status) {
      // Kafka is at-least-once, so a duplicate completion must be a no-op. A
      // second account of the same attempt that names a different page set is a
      // contradiction, not a duplicate, and is rejected instead of overwriting.
      if (storedReport) {
        await this.assertStoredReportMatches(workspaceId, taskId, storedReport);
      }
      if (storedOpenApi) {
        await this.assertStoredOpenApiMatches(workspaceId, taskId, storedOpenApi);
      }
      return task.toDto();
    }
    this.assertTransition(task, report.status);

    const error = this.normalizeFailureReason(report.error);
    if (report.status === 'FAILED' && error === null) {
      throw new BadRequestException('error is required when reporting FAILED.');
    }

    const summary = this.normalizeSummary(report.summary);
    const metadata: Record<string, unknown> = {};
    if (error) metadata['error'] = error;
    if (summary) metadata['summary'] = summary;

    const terminal = report.status === 'COMPLETED' || report.status === 'FAILED';

    let updated: ExplorationTaskEntity | null;
    try {
      updated = await this.repository.transition(workspaceId, taskId, {
        from: [task.explorationStatus],
        to: report.status,
        at: now,
        // Fenced on the attempt the report names, so an attempt that was
        // requeued and reassigned between the read and this write loses.
        expectAttempt: storedReport?.attempt,
        report: storedReport,
        openApi: storedOpenApi,
        patch: {
          lastError: report.status === 'FAILED' ? error : null,
          completedAt: report.status === 'COMPLETED' ? now : null,
          leaseId: terminal ? null : undefined,
          leaseExpiresAt: terminal ? null : undefined,
          acknowledgedAt: terminal ? null : undefined,
          progress:
            report.status === 'COMPLETED'
              ? { percent: 100, message: 'Completed', updatedAt: now }
              : undefined,
        },
        event: {
          type: 'STATUS_CHANGED',
          fromStatus: task.explorationStatus,
          toStatus: report.status,
          actorUserId: userId,
          // Only attribute execution reports to the agent. An operator acting
          // through HTTP is identified by their user id and must not be recorded
          // as the agent that was assigned the task.
          actorAgentId: userId === null ? task.assignedAgentId : null,
          metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
          createdAt: now,
        },
      });
    } catch (err) {
      // The conflicting write aborted the transaction: the task is still in its
      // previous status and holds no second report.
      if (err instanceof TaskReportConflictError) {
        throw new ConflictException(err.message);
      }
      if (err instanceof TaskOpenApiConflictError) {
        throw new ConflictException(err.message);
      }
      throw err;
    }

    if (updated) {
      const dto = updated.toDto();
      this.emitLifecycle(dto, 'STATUS_CHANGED', {
        from: task.explorationStatus,
        error,
        summary,
      });
      return dto;
    }

    const current = await this.requireTask(workspaceId, taskId);
    if (current.explorationStatus === report.status) {
      // The transition lost a race but reached the same status. Re-check the
      // stored report so a contradictory payload still fails instead of being
      // mistaken for a duplicate.
      if (storedReport) {
        await this.assertStoredReportMatches(workspaceId, taskId, storedReport);
      }
      if (storedOpenApi) {
        await this.assertStoredOpenApiMatches(workspaceId, taskId, storedOpenApi);
      }
      return current.toDto();
    }
    throw new ConflictException(
      `Task changed to ${current.explorationStatus} before the status report applied.`,
    );
  }

  public async recordCheckpoint(
    workspaceId: string,
    userId: string | null,
    taskId: string,
    checkpoint: {
      readonly label: string;
      readonly state: Record<string, unknown>;
      readonly leaseId?: string | null;
      readonly actorAgentId?: string | null;
    },
  ): Promise<ExplorationTaskCheckpoint> {
    const task = await this.requireTask(workspaceId, taskId);

    const label = typeof checkpoint.label === 'string' ? checkpoint.label.trim() : '';
    if (label.length < 1 || label.length > MAX_NAME_LENGTH) {
      throw new BadRequestException(`label must be between 1 and ${MAX_NAME_LENGTH} characters.`);
    }

    const state = checkpoint.state;
    if (typeof state !== 'object' || state === null || Array.isArray(state)) {
      throw new BadRequestException('state must be a JSON object.');
    }
    const serialized = JSON.stringify(state);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_CHECKPOINT_BYTES) {
      throw new BadRequestException(
        `state must be at most ${MAX_CHECKPOINT_BYTES} bytes when serialized.`,
      );
    }

    const leaseToken = checkpoint.leaseId?.trim() || null;
    if (task.leaseId !== null && task.leaseId !== leaseToken) {
      throw new ConflictException(
        'Checkpoint rejected: the supplied lease token is not the current one.',
      );
    }

    const now = Date.now();
    const result = await this.repository.appendCheckpoint({
      id: `ckpt_${crypto.randomUUID()}`,
      workspaceId,
      taskId,
      label,
      state,
      at: now,
      leaseId: leaseToken,
      actorUserId: userId,
      actorAgentId: checkpoint.actorAgentId ?? null,
    });

    if (result) {
      this.emitLifecycle(task.toDto(), 'CHECKPOINT_RECORDED', {
        label,
        sequence: result.checkpoint.sequence,
      });
      return result.checkpoint;
    }

    // The pre-check above can only be stale if another request changed the
    // task between the read and the write. Re-read for an accurate answer.
    const current = await this.requireTask(workspaceId, taskId);
    throw new ConflictException(
      `Checkpoint rejected for a task in status ${current.explorationStatus}.`,
    );
  }

  /**
   * Advances the intelligence pipeline independently of exploration. This is
   * what makes "regenerate the OpenAPI spec" cheap: it never re-queues the
   * crawl.
   */
  public async updateProcessingStatus(
    workspaceId: string,
    userId: string,
    taskId: string,
    status: TaskProcessingStatus,
  ): Promise<ExplorationTask> {
    if (!isTaskProcessingStatus(status)) {
      throw new BadRequestException(`Unknown processing status: ${String(status)}.`);
    }

    const task = await this.requireTask(workspaceId, taskId);
    if (task.processingStatus === status) return task.toDto();

    if (!canTransitionProcessing(task.processingStatus, status)) {
      throw new ConflictException(
        `Processing cannot move from ${task.processingStatus} to ${status}.`,
      );
    }
    if (
      (status === 'QUEUED' || status === 'PROCESSING') &&
      task.explorationStatus !== 'COMPLETED'
    ) {
      throw new ConflictException(
        `Processing requires a completed exploration (current status: ${task.explorationStatus}).`,
      );
    }

    const now = Date.now();
    const updated = await this.repository.transitionProcessing(workspaceId, taskId, {
      from: [task.processingStatus],
      to: status,
      at: now,
      event: {
        type: 'PROCESSING_STATUS_CHANGED',
        fromStatus: null,
        toStatus: null,
        actorUserId: userId,
        metadata: {
          from: task.processingStatus,
          to: status,
          explorationStatus: task.explorationStatus,
        },
        createdAt: now,
      },
    });

    if (updated) {
      const dto = updated.toDto();
      this.emitLifecycle(dto, 'PROCESSING_STATUS_CHANGED', {
        from: task.processingStatus,
        to: status,
      });
      return dto;
    }

    const current = await this.requireTask(workspaceId, taskId);
    throw new ConflictException(
      `Processing changed to ${current.processingStatus} before this request applied.`,
    );
  }

  /* ---------------------------------------------------------------------- */
  /* Agent-authenticated execution (M3)                                      */
  /* ---------------------------------------------------------------------- */

  /**
   * Offers that were issued but never acknowledged. The gateway replays these
   * when the agent reconnects, so a dropped socket during dispatch does not
   * strand the task until its lease expires.
   */
  public async listPendingAssignments(
    workspaceId: string,
    agentId: string,
  ): Promise<ExplorationTask[]> {
    const tasks = await this.repository.findPendingAssignments(
      agentId,
      Date.now(),
      MAX_SWEEP_BATCH,
    );
    return tasks
      .filter((task) => task.workspaceId === workspaceId)
      .map((task) => task.toDto());
  }

  /**
   * Records that the agent accepted the lease. Idempotent: a replayed offer is
   * acknowledged again without producing a second lifecycle event.
   */
  public async acknowledgeTask(
    workspaceId: string,
    agentId: string,
    taskId: string,
    leaseId: string,
  ): Promise<ExplorationTask> {
    const token = this.requireLeaseToken(leaseId);
    const task = await this.requireTask(workspaceId, taskId);
    this.assertAgentOwnership(task, agentId);

    if (task.leaseId !== token) {
      throw new ConflictException('Acknowledgement rejected: the lease token is not current.');
    }
    if (task.isLeaseExpired(Date.now())) {
      throw new ConflictException('Acknowledgement rejected: the lease has expired.');
    }
    if (task.acknowledgedAt !== null) return task.toDto();

    const now = Date.now();
    const updated = await this.repository.acknowledgeLease(workspaceId, taskId, token, now, {
      type: 'ACKNOWLEDGED',
      fromStatus: task.explorationStatus,
      toStatus: 'RUNNING',
      actorAgentId: agentId,
      metadata: { leaseId: token, attempt: task.attempts },
      createdAt: now,
    });

    if (updated) {
      const dto = updated.toDto();
      this.emitLifecycle(dto, 'ACKNOWLEDGED', { attempt: task.attempts });
      return dto;
    }

    const current = await this.requireTask(workspaceId, taskId);
    if (current.leaseId === token && current.acknowledgedAt !== null) {
      return current.toDto();
    }
    throw new ConflictException('Acknowledgement rejected: the lease is no longer current.');
  }

  /**
   * Stores agent progress and renews the lease in the same atomic update. A
   * fenced agent gets a conflict and must stop: another execution owns the
   * task now.
   */
  public async reportAgentProgress(
    workspaceId: string,
    agentId: string,
    taskId: string,
    leaseId: string,
    report: { readonly percent: unknown; readonly message?: unknown },
  ): Promise<ExplorationTask> {
    const token = this.requireLeaseToken(leaseId);
    const percent = this.normalizePercent(report.percent);
    const message = this.normalizeProgressMessage(report.message);

    const task = await this.requireTask(workspaceId, taskId);
    this.assertAgentOwnership(task, agentId);

    if (task.leaseId !== token) {
      throw new ConflictException('Progress rejected: the lease token is not current.');
    }
    if (task.isLeaseExpired(Date.now())) {
      throw new ConflictException('Progress rejected: the lease has expired.');
    }

    const now = Date.now();
    const progress: ExplorationTaskProgress = { percent, message, updatedAt: now };
    const leaseExpiresAt = now + this.config.taskLeaseTtlSeconds * 1000;

    const updated = await this.repository.updateProgress(
      workspaceId,
      taskId,
      token,
      progress,
      leaseExpiresAt,
      {
        type: 'PROGRESS_REPORTED',
        fromStatus: null,
        toStatus: null,
        actorAgentId: agentId,
        metadata: { percent, message, leaseExpiresAt },
        createdAt: now,
      },
    );

    if (!updated) {
      throw new ConflictException('Progress rejected: the task is no longer executing.');
    }
    const dto = updated.toDto();
    this.emitLifecycle(dto, 'PROGRESS_REPORTED', { percent, message });
    return dto;
  }

  public async renewAgentLease(
    workspaceId: string,
    agentId: string,
    taskId: string,
    leaseId: string,
  ): Promise<ExplorationTask> {
    const task = await this.requireTask(workspaceId, taskId);
    this.assertAgentOwnership(task, agentId);
    return this.renewTaskLease(workspaceId, taskId, leaseId);
  }

  /**
   * Terminal or intermediate status from the agent that owns the task. The
   * lease is checked against the stored row, not trusted from the message.
   */
  public async reportAgentStatus(
    workspaceId: string,
    agentId: string,
    taskId: string,
    leaseId: string | null,
    status: ReportableExplorationTaskStatus,
    error?: string,
    summary?: Record<string, unknown>,
    crawlReport?: unknown,
    openApi?: unknown,
  ): Promise<ExplorationTask> {
    const task = await this.requireTask(workspaceId, taskId);
    this.assertAgentOwnership(task, agentId);

    if (task.leaseId !== null && task.leaseId !== (leaseId ?? null)) {
      throw new ConflictException('Status rejected: the lease token is not current.');
    }

    return this.reportStatus(workspaceId, null, taskId, {
      status,
      error,
      leaseId,
      summary,
      crawlReport,
      openApi,
    });
  }

  public async recordAgentCheckpoint(
    workspaceId: string,
    agentId: string,
    taskId: string,
    leaseId: string,
    label: string,
    state: Record<string, unknown>,
  ): Promise<ExplorationTaskCheckpoint> {
    const task = await this.requireTask(workspaceId, taskId);
    this.assertAgentOwnership(task, agentId);

    if (task.leaseId !== leaseId) {
      throw new ConflictException('Checkpoint rejected: the lease token is not current.');
    }

    return this.recordCheckpoint(workspaceId, null, taskId, {
      label,
      state,
      leaseId,
      actorAgentId: agentId,
    });
  }

  private assertAgentOwnership(task: ExplorationTaskEntity, agentId: string): void {
    if (task.assignedAgentId !== agentId) {
      throw new ConflictException('Task is not assigned to this agent.');
    }
  }

  private requireLeaseToken(raw: string): string {
    const token = typeof raw === 'string' ? raw.trim() : '';
    if (token.length === 0) {
      throw new BadRequestException('leaseId is required.');
    }
    return token;
  }

  private normalizePercent(raw: unknown): number {
    if (typeof raw !== 'number' || !Number.isInteger(raw)) {
      throw new BadRequestException('percent must be an integer.');
    }
    if (raw < 0 || raw > 100) {
      throw new BadRequestException('percent must be between 0 and 100.');
    }
    return raw;
  }

  private normalizeProgressMessage(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string') {
      throw new BadRequestException('message must be a string.');
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    if (trimmed.length > MAX_PROGRESS_MESSAGE_LENGTH) {
      throw new BadRequestException(
        `message must be at most ${MAX_PROGRESS_MESSAGE_LENGTH} characters.`,
      );
    }
    return trimmed;
  }

  private emitAssignment(task: ExplorationTask): void {
    for (const listener of this.assignmentListeners) {
      try {
        listener(task);
      } catch (err) {
        this.logger.error(`Assignment listener failed: ${(err as Error).message}`);
      }
    }
  }

  private emitControl(event: TaskControlEvent): void {
    for (const listener of this.controlListeners) {
      try {
        listener(event);
      } catch (err) {
        this.logger.error(`Control listener failed: ${(err as Error).message}`);
      }
    }
  }

  /**
   * Announces an accepted change. A listener failure is logged, never rethrown:
   * the durable write already happened, and a broken mirror must not turn a
   * successful transition into an error the caller retries.
   */
  private emitLifecycle(
    task: ExplorationTask,
    type: string,
    detail?: Record<string, unknown>,
  ): void {
    if (this.lifecycleListeners.size === 0) return;
    const event: TaskLifecycleEvent = { task, type, detail: detail ?? null };
    for (const listener of this.lifecycleListeners) {
      try {
        listener(event);
      } catch (err) {
        this.logger.error(`Lifecycle listener failed: ${(err as Error).message}`);
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Lease reclamation                                                        */
  /* ---------------------------------------------------------------------- */

  /**
   * Returns expired leases to the queue, or fails the task when its retry
   * budget is spent. Each reclaim is fenced on the exact lease token and
   * expiry that was read, so a renewal that lands in between wins.
   */
  public async sweepExpiredLeases(now: number = Date.now()): Promise<number> {
    const expired = await this.repository.findExpiredLeases(now, MAX_SWEEP_BATCH);
    let reclaimed = 0;

    for (const task of expired) {
      if (task.leaseId === null || task.leaseExpiresAt === null) continue;

      const exhausted = task.attempts >= task.maxAttempts;
      const to: ExplorationTaskStatus = exhausted ? 'FAILED' : 'QUEUED';

      const updated = await this.repository.transition(task.workspaceId, task.id, {
        from: [task.explorationStatus],
        to,
        at: now,
        expectLease: { leaseId: task.leaseId, expiresAt: task.leaseExpiresAt },
        patch: {
          assignedAgentId: null,
          leaseId: null,
          leaseExpiresAt: null,
          acknowledgedAt: null,
          progress: null,
          lastError: exhausted
            ? `Lease expired after ${task.attempts}/${task.maxAttempts} attempts.`
            : null,
        },
        event: {
          type: 'LEASE_EXPIRED',
          fromStatus: task.explorationStatus,
          toStatus: to,
          actorUserId: null,
          actorAgentId: task.assignedAgentId,
          metadata: {
            attempts: task.attempts,
            maxAttempts: task.maxAttempts,
            exhausted,
          },
          createdAt: now,
        },
      });

      if (updated) {
        reclaimed += 1;
        this.emitLifecycle(updated.toDto(), 'LEASE_EXPIRED', {
          attempts: task.attempts,
          maxAttempts: task.maxAttempts,
          exhausted,
        });
      }
    }

    return reclaimed;
  }

  public getLeaseTtlSeconds(): number {
    return this.config.taskLeaseTtlSeconds;
  }

  /* ---------------------------------------------------------------------- */
  /* Validation helpers                                                       */
  /* ---------------------------------------------------------------------- */

  private async requireTask(
    workspaceId: string,
    taskId: string,
  ): Promise<ExplorationTaskEntity> {
    const task = await this.repository.findById(workspaceId, taskId);
    if (!task) {
      throw new NotFoundException(`Task ${taskId} not found in workspace ${workspaceId}.`);
    }
    return task;
  }

  private assertTransition(
    task: ExplorationTaskEntity,
    to: ExplorationTaskStatus,
  ): void {
    if (!canTransitionExploration(task.explorationStatus, to)) {
      throw new ConflictException(
        `Task cannot move from ${task.explorationStatus} to ${to}.`,
      );
    }
  }

  private async resolveConcurrentTransition(
    workspaceId: string,
    taskId: string,
    action: string,
    expected: ExplorationTaskStatus,
  ): Promise<ExplorationTask> {
    const current = await this.requireTask(workspaceId, taskId);
    if (current.explorationStatus === expected) return current.toDto();
    throw new ConflictException(
      `Task changed to ${current.explorationStatus} before ${action} could be applied.`,
    );
  }

  private assertSameRequest(task: ExplorationTaskEntity, fingerprint: string): void {
    if (task.requestFingerprint !== fingerprint) {
      throw new ConflictException(
        'This Idempotency-Key was already used with a different task definition.',
      );
    }
  }

  private normalizeFailureReason(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string') {
      throw new BadRequestException('error must be a string.');
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    if (trimmed.length > 2000) {
      throw new BadRequestException('error must be at most 2000 characters.');
    }
    return trimmed;
  }

  /**
   * Validates an agent's structured report and returns the transition payload.
   *
   * The report crosses a trust boundary (a remote agent serialized it), so it is
   * rebuilt field by field. Unknown keys are rejected rather than copied, which
   * keeps credential-shaped fields from ever being stored by accident.
   */
  private normalizeCrawlReport(
    raw: unknown,
    task: ExplorationTaskEntity,
    receivedAt: number,
  ): TransitionReportInput {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new BadRequestException('report must be a JSON object.');
    }

    if (Buffer.byteLength(JSON.stringify(raw), 'utf8') > MAX_REPORT_BYTES) {
      throw new BadRequestException(
        `report must be at most ${MAX_REPORT_BYTES} bytes when serialized.`,
      );
    }

    const value = raw as Record<string, unknown>;
    this.assertExactKeys(value, REPORT_KEYS, 'report');

    if (value.version !== 1) {
      throw new BadRequestException('report.version must be 1.');
    }
    if (value.taskId !== task.id) {
      throw new BadRequestException('report.taskId does not match the task.');
    }
    if (task.assignedAgentId === null) {
      throw new BadRequestException('A report can only be supplied by the assigned agent.');
    }
    const attempt = this.reportInteger(value.attempt, 'report.attempt', 1, task.maxAttempts);
    if (attempt !== task.attempts) {
      throw new BadRequestException(
        `report.attempt must be the current attempt (${task.attempts}).`,
      );
    }
    if (value.outcome !== 'completed') {
      throw new BadRequestException("report.outcome must be 'completed'.");
    }
    if (typeof value.startUrl !== 'string' || value.startUrl !== task.startUrl) {
      throw new BadRequestException('report.startUrl does not match the task.');
    }

    const startedAt = this.reportInteger(value.startedAt, 'report.startedAt', 1);
    const finishedAt = this.reportInteger(value.finishedAt, 'report.finishedAt', 1);
    if (finishedAt < startedAt) {
      throw new BadRequestException('report.finishedAt must not precede startedAt.');
    }
    const durationMs = this.reportInteger(value.durationMs, 'report.durationMs', 0);
    if (typeof value.truncatedByLimit !== 'boolean') {
      throw new BadRequestException('report.truncatedByLimit must be a boolean.');
    }

    const limits = this.normalizeReportLimits(value.limits);
    const totals = this.normalizeReportTotals(value.totals);
    const authentication = this.normalizeReportAuthentication(value.authentication);
    const pageCount = this.reportInteger(
      value.pageCount,
      'report.pageCount',
      0,
      MAX_REPORT_PAGES,
    );
    if (typeof value.pageDigest !== 'string' || !REPORT_DIGEST_PATTERN.test(value.pageDigest)) {
      throw new BadRequestException('report.pageDigest must be a sha256:<hex> digest.');
    }
    if (
      value.artifactDir !== null &&
      (typeof value.artifactDir !== 'string' ||
        value.artifactDir.length === 0 ||
        value.artifactDir.length > MAX_URL_LENGTH ||
        /[\r\n]/.test(value.artifactDir))
    ) {
      throw new BadRequestException('report.artifactDir must be a path or null.');
    }

    const stored: ExplorationReport = {
      version: 1,
      taskId: task.id,
      attempt,
      outcome: 'completed',
      startUrl: task.startUrl,
      startedAt,
      finishedAt,
      durationMs,
      truncatedByLimit: value.truncatedByLimit,
      limits,
      totals,
      authentication,
      pageCount,
      pageDigest: value.pageDigest,
      artifactDir: value.artifactDir,
    };

    return {
      attempt,
      agentId: task.assignedAgentId,
      pageCount,
      pageDigest: value.pageDigest,
      report: stored,
      receivedAt,
    };
  }

  private normalizeReportLimits(raw: unknown): ExplorationReportLimits {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new BadRequestException('report.limits must be a JSON object.');
    }
    const value = raw as Record<string, unknown>;
    this.assertExactKeys(value, REPORT_LIMIT_KEYS, 'report.limits');

    return {
      maxPages: this.reportInteger(value.maxPages, 'report.limits.maxPages', 1, MAX_REPORT_PAGES),
      maxDepth: this.reportInteger(value.maxDepth, 'report.limits.maxDepth', 1, 20),
      pageTimeoutMs: this.reportInteger(
        value.pageTimeoutMs,
        'report.limits.pageTimeoutMs',
        0,
        600_000,
      ),
      settleTimeoutMs: this.reportInteger(
        value.settleTimeoutMs,
        'report.limits.settleTimeoutMs',
        0,
        600_000,
      ),
      maxDurationMs: this.reportInteger(
        value.maxDurationMs,
        'report.limits.maxDurationMs',
        0,
        86_400_000,
      ),
      checkpointEveryPages: this.reportInteger(
        value.checkpointEveryPages,
        'report.limits.checkpointEveryPages',
        1,
        MAX_REPORT_PAGES,
      ),
    };
  }

  private normalizeReportTotals(raw: unknown): ExplorationReportTotals {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new BadRequestException('report.totals must be a JSON object.');
    }
    const value = raw as Record<string, unknown>;
    this.assertExactKeys(value, REPORT_TOTAL_KEYS, 'report.totals');

    const pagesVisited = this.reportInteger(
      value.pagesVisited,
      'report.totals.pagesVisited',
      0,
      MAX_REPORT_PAGES,
    );

    return {
      pagesVisited,
      pagesFailed: this.reportInteger(
        value.pagesFailed,
        'report.totals.pagesFailed',
        0,
        pagesVisited,
      ),
      duplicatePages: this.reportInteger(
        value.duplicatePages,
        'report.totals.duplicatePages',
        0,
        pagesVisited,
      ),
      authRequiredPages: this.reportInteger(
        value.authRequiredPages,
        'report.totals.authRequiredPages',
        0,
        pagesVisited,
      ),
      transactionsCaptured: this.reportInteger(
        value.transactionsCaptured,
        'report.totals.transactionsCaptured',
        0,
      ),
      linksDiscovered: this.reportInteger(
        value.linksDiscovered,
        'report.totals.linksDiscovered',
        0,
      ),
      frontierRemaining: this.reportInteger(
        value.frontierRemaining,
        'report.totals.frontierRemaining',
        0,
      ),
    };
  }

  private normalizeReportAuthentication(
    raw: unknown,
  ): ExplorationReportAuthentication | null {
    if (raw === null) return null;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      throw new BadRequestException('report.authentication must be an object or null.');
    }
    const value = raw as Record<string, unknown>;
    this.assertExactKeys(value, REPORT_AUTH_KEYS, 'report.authentication');

    const strategy = value.strategy;
    if (
      typeof strategy !== 'string' ||
      !(REPORT_AUTH_STRATEGIES as readonly string[]).includes(strategy)
    ) {
      throw new BadRequestException(
        `report.authentication.strategy must be one of ${REPORT_AUTH_STRATEGIES.join(', ')}.`,
      );
    }

    return {
      strategy: strategy as ExplorationReportAuthentication['strategy'],
      loginUrl: this.reportUrl(value.loginUrl, 'report.authentication.loginUrl'),
      finalUrl: this.reportUrl(value.finalUrl, 'report.authentication.finalUrl'),
      cookies:
        value.cookies === null
          ? null
          : this.reportInteger(value.cookies, 'report.authentication.cookies', 0, 10_000),
      headers: this.reportInteger(value.headers, 'report.authentication.headers', 0, 10_000),
    };
  }

  private reportInteger(raw: unknown, field: string, min: number, max?: number): number {
    if (typeof raw !== 'number' || !Number.isInteger(raw)) {
      throw new BadRequestException(`${field} must be an integer.`);
    }
    if (raw < min || (max !== undefined && raw > max)) {
      throw new BadRequestException(
        max === undefined ? `${field} must be at least ${min}.` : `${field} must be between ${min} and ${max}.`,
      );
    }
    return raw;
  }

  private reportUrl(raw: unknown, field: string): string | null {
    if (raw === null) return null;
    if (typeof raw !== 'string') {
      throw new BadRequestException(`${field} must be a URL or null.`);
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_URL_LENGTH) {
      throw new BadRequestException(`${field} must be between 1 and ${MAX_URL_LENGTH} characters.`);
    }
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new BadRequestException(`${field} must be an absolute URL.`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new BadRequestException(`${field} must use http or https.`);
    }
    if (url.username || url.password) {
      throw new BadRequestException(`${field} must not embed credentials.`);
    }
    return trimmed;
  }

  private assertExactKeys(
    value: Record<string, unknown>,
    keys: readonly string[],
    field: string,
  ): void {
    for (const key of Object.keys(value)) {
      if (!keys.includes(key)) {
        throw new BadRequestException(`${field}.${key} is not a recognized field.`);
      }
    }
    for (const key of keys) {
      if (!(key in value)) {
        throw new BadRequestException(`${field}.${key} is required.`);
      }
    }
  }

  /**
   * The completion already happened. A redelivery must carry the same page set
   * as the stored report; anything else is a different execution claiming the
   * same attempt.
   */
  private async assertStoredReportMatches(
    workspaceId: string,
    taskId: string,
    incoming: TransitionReportInput,
  ): Promise<void> {
    const stored = await this.repository.findReport(workspaceId, taskId, incoming.attempt);
    if (!stored) {
      throw new ConflictException(
        'Task is already completed without a stored report; a report cannot be attached now.',
      );
    }
    if (
      stored.pageDigest !== incoming.pageDigest ||
      stored.pageCount !== incoming.pageCount
    ) {
      throw new ConflictException(
        `A different exploration report is already stored for attempt ${incoming.attempt}.`,
      );
    }
  }

  /**
   * A redelivered completion must describe the same specification. Timestamps
   * are bookkeeping and are not compared: regenerating the same traffic yields
   * the same bytes, just at a different moment.
   */
  private async assertStoredOpenApiMatches(
    workspaceId: string,
    taskId: string,
    incoming: TransitionOpenApiInput,
  ): Promise<void> {
    const stored = await this.repository.findOpenApi(workspaceId, taskId, incoming.attempt);
    if (!stored) {
      throw new ConflictException(
        'Task is already completed without a stored specification; one cannot be attached now.',
      );
    }
    if (!sameOpenApi(stored, incoming)) {
      throw new ConflictException(
        `A different OpenAPI specification is already stored for attempt ${incoming.attempt}.`,
      );
    }
  }

  private normalizeOpenApiSpec(
    raw: unknown,
    task: ExplorationTaskEntity,
    receivedAt: number,
  ): TransitionOpenApiInput {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new BadRequestException('openApi must be a JSON object.');
    }

    const value = raw as Record<string, unknown>;
    this.assertExactKeys(value, OPENAPI_KEYS, 'openApi');

    if (value.version !== 1) {
      throw new BadRequestException('openApi.version must be 1.');
    }
    if (value.taskId !== task.id) {
      throw new BadRequestException('openApi.taskId does not match the task.');
    }
    if (task.assignedAgentId === null) {
      throw new BadRequestException(
        'An OpenAPI specification can only be supplied by the assigned agent.',
      );
    }

    const attempt = this.reportInteger(
      value.attempt,
      'openApi.attempt',
      1,
      task.maxAttempts,
    );
    if (attempt !== task.attempts) {
      throw new BadRequestException(
        `openApi.attempt must be the current attempt (${task.attempts}).`,
      );
    }

    const summary = this.normalizeOpenApiSummary(value.summary);
    const json =
      value.json === null ? null : this.normalizeOpenApiDocument(value.json, 'json');
    const yaml =
      value.yaml === null ? null : this.normalizeOpenApiDocument(value.yaml, 'yaml');

    const omission = summary.omission;
    if (omission) {
      if (json !== null || yaml !== null) {
        throw new BadRequestException(
          'An omitted OpenAPI specification must not carry document content.',
        );
      }
      if (summary.jsonBytes + summary.yamlBytes !== omission.byteLength) {
        throw new BadRequestException(
          'openApi.summary.omission.byteLength must equal jsonBytes + yamlBytes.',
        );
      }
    } else {
      if (json === null || yaml === null) {
        throw new BadRequestException(
          'openApi.json and openApi.yaml are required unless the content was omitted.',
        );
      }
      if (
        json.byteLength !== summary.jsonBytes ||
        yaml.byteLength !== summary.yamlBytes
      ) {
        throw new BadRequestException(
          'openApi.summary byte counts must match the document lengths.',
        );
      }
    }

    return {
      attempt,
      agentId: task.assignedAgentId,
      summary,
      json: json === null ? null : toTransitionDocument(json),
      yaml: yaml === null ? null : toTransitionDocument(yaml),
      receivedAt,
    };
  }

  private normalizeOpenApiSummary(raw: unknown): ExplorationOpenApiSummary {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new BadRequestException('openApi.summary must be a JSON object.');
    }
    const value = raw as Record<string, unknown>;
    this.assertExactKeys(value, OPENAPI_SUMMARY_KEYS, 'openApi.summary');

    if (value.version !== '3.1.0') {
      throw new BadRequestException("openApi.summary.version must be '3.1.0'.");
    }

    const omission = this.normalizeOpenApiOmission(value.omission);

    // When the documents were omitted, no bytes travel in this frame, so the
    // in-frame budget is irrelevant; the counts are metadata bounded only by
    // what the storage columns can hold. A message that still carried content
    // was already rejected above.
    const documentLimit =
      omission === null ? MAX_OPENAPI_DOCUMENT_BYTES : MAX_OPENAPI_METADATA_BYTES;
    const totalLimit =
      omission === null ? MAX_OPENAPI_TOTAL_BYTES : MAX_OPENAPI_METADATA_BYTES;

    const jsonBytes = this.reportInteger(
      value.jsonBytes,
      'openApi.summary.jsonBytes',
      0,
      documentLimit,
    );
    const yamlBytes = this.reportInteger(
      value.yamlBytes,
      'openApi.summary.yamlBytes',
      0,
      documentLimit,
    );
    if (jsonBytes + yamlBytes > totalLimit) {
      throw new BadRequestException(
        `openApi documents must total at most ${totalLimit} bytes.`,
      );
    }

    if (omission === null && (jsonBytes === 0 || yamlBytes === 0)) {
      throw new BadRequestException(
        'openApi.summary byte counts must be positive when nothing was omitted.',
      );
    }

    return {
      version: '3.1.0',
      endpointCount: this.reportInteger(
        value.endpointCount,
        'openApi.summary.endpointCount',
        0,
        MAX_OPENAPI_ENDPOINTS,
      ),
      schemaCount: this.reportInteger(
        value.schemaCount,
        'openApi.summary.schemaCount',
        0,
        MAX_OPENAPI_ENDPOINTS,
      ),
      relationshipCount: this.reportInteger(
        value.relationshipCount,
        'openApi.summary.relationshipCount',
        0,
        MAX_OPENAPI_RELATIONSHIPS,
      ),
      sourceTransactions: this.reportInteger(
        value.sourceTransactions,
        'openApi.summary.sourceTransactions',
        1,
      ),
      generatedAt: this.reportInteger(value.generatedAt, 'openApi.summary.generatedAt', 1),
      jsonBytes,
      yamlBytes,
      omission,
    };
  }

  private normalizeOpenApiOmission(raw: unknown): ExplorationOpenApiSummary['omission'] {
    if (raw === null) return null;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      throw new BadRequestException('openApi.summary.omission must be an object or null.');
    }
    const value = raw as Record<string, unknown>;
    this.assertExactKeys(value, OPENAPI_OMISSION_KEYS, 'openApi.summary.omission');

    if (value.reason !== 'too-large') {
      throw new BadRequestException("openApi.summary.omission.reason must be 'too-large'.");
    }
    const limitBytes = this.reportInteger(
      value.limitBytes,
      'openApi.summary.omission.limitBytes',
      1,
      MAX_OPENAPI_TOTAL_BYTES,
    );
    const byteLength = this.reportInteger(
      value.byteLength,
      'openApi.summary.omission.byteLength',
      1,
      MAX_OPENAPI_METADATA_BYTES,
    );
    if (byteLength <= limitBytes) {
      throw new BadRequestException(
        'openApi.summary.omission.byteLength must exceed the recorded limit.',
      );
    }

    return { reason: 'too-large', limitBytes, byteLength };
  }

  private normalizeOpenApiDocument(
    raw: unknown,
    expectedFormat: ExplorationOpenApiFormat,
  ): ExplorationOpenApiDocument {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new BadRequestException(`openApi.${expectedFormat} must be a JSON object.`);
    }
    const value = raw as Record<string, unknown>;
    this.assertExactKeys(value, OPENAPI_DOCUMENT_KEYS, `openApi.${expectedFormat}`);

    const field = `openApi.${expectedFormat}`;
    if (value.format !== expectedFormat) {
      throw new BadRequestException(`${field}.format must be '${expectedFormat}'.`);
    }
    const expectedContentType =
      expectedFormat === 'json' ? 'application/json' : 'application/yaml';
    if (value.contentType !== expectedContentType) {
      throw new BadRequestException(`${field}.contentType must be '${expectedContentType}'.`);
    }
    if (typeof value.content !== 'string' || value.content.length === 0) {
      throw new BadRequestException(`${field}.content must be a non-empty string.`);
    }

    const byteLength = this.reportInteger(
      value.byteLength,
      `${field}.byteLength`,
      1,
      MAX_OPENAPI_DOCUMENT_BYTES,
    );
    if (Buffer.byteLength(value.content, 'utf8') !== byteLength) {
      throw new BadRequestException(`${field}.byteLength does not match the content.`);
    }

    if (expectedFormat === 'json') {
      this.assertJsonDocument(value.content, field);
    } else if (!/^openapi:\s*3\.1\.0\s*$/m.test(value.content) || !/^paths:/m.test(value.content)) {
      throw new BadRequestException(
        `${field}.content must be an OpenAPI 3.1.0 YAML document with a paths section.`,
      );
    }

    return {
      format: expectedFormat,
      contentType: expectedContentType,
      byteLength,
      content: value.content,
    };
  }

  private assertJsonDocument(content: string, field: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new BadRequestException(`${field}.content is not valid JSON.`);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new BadRequestException(`${field}.content must be a JSON object.`);
    }
    const document = parsed as Record<string, unknown>;
    if (document.openapi !== '3.1.0') {
      throw new BadRequestException(`${field}.content must declare openapi 3.1.0.`);
    }
    if (
      typeof document.paths !== 'object' ||
      document.paths === null ||
      Array.isArray(document.paths)
    ) {
      throw new BadRequestException(`${field}.content must contain a paths object.`);
    }
  }

  private normalizeSummary(raw: unknown): Record<string, unknown> | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      throw new BadRequestException('summary must be a JSON object.');
    }
    const bytes = Buffer.byteLength(JSON.stringify(raw), 'utf8');
    if (bytes > MAX_SUMMARY_BYTES) {
      throw new BadRequestException(
        `summary must be at most ${MAX_SUMMARY_BYTES} bytes when serialized.`,
      );
    }
    return raw as Record<string, unknown>;
  }

  private normalizeJobType(raw: unknown): ExplorationJobType {
    if (raw === undefined || raw === null) return 'EXPLORATION';
    if (raw !== 'TEST' && raw !== 'EXPLORATION') {
      throw new BadRequestException('jobType must be TEST or EXPLORATION.');
    }
    return raw;
  }

  private normalizeStartUrl(raw: unknown, jobType: ExplorationJobType): string {
    let candidate = raw;
    if (candidate === undefined || candidate === null) {
      if (jobType === 'TEST') {
        candidate = DEFAULT_TEST_START_URL;
      } else {
        throw new BadRequestException('startUrl is required for EXPLORATION jobs.');
      }
    }
    if (typeof candidate !== 'string') {
      throw new BadRequestException('startUrl must be a string.');
    }
    const trimmed = candidate.trim();
    if (trimmed.length === 0) {
      if (jobType === 'TEST') return DEFAULT_TEST_START_URL;
      throw new BadRequestException('startUrl is required for EXPLORATION jobs.');
    }
    if (trimmed.length > MAX_URL_LENGTH) {
      throw new BadRequestException(
        `startUrl must be between 1 and ${MAX_URL_LENGTH} characters.`,
      );
    }

    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new BadRequestException('startUrl must be an absolute URL.');
    }

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new BadRequestException('startUrl must use http or https.');
    }
    if (url.username || url.password) {
      throw new BadRequestException('startUrl must not embed credentials.');
    }
    // Fragments identify a position inside a document, not another document.
    url.hash = '';
    return url.toString();
  }

  private normalizeName(raw: unknown, startUrl: string): string {
    if (raw === undefined || raw === null) {
      const url = new URL(startUrl);
      const derived = `${url.hostname}${url.pathname === '/' ? '' : url.pathname}`;
      return derived.slice(0, MAX_NAME_LENGTH);
    }
    if (typeof raw !== 'string') {
      throw new BadRequestException('name must be a string.');
    }
    const trimmed = raw.trim();
    if (trimmed.length < 1 || trimmed.length > MAX_NAME_LENGTH) {
      throw new BadRequestException(
        `name must be between 1 and ${MAX_NAME_LENGTH} characters.`,
      );
    }
    return trimmed;
  }

  private normalizeMaxAttempts(raw: unknown): number {
    if (raw === undefined || raw === null) return DEFAULT_MAX_ATTEMPTS;
    if (typeof raw !== 'number' || !Number.isInteger(raw)) {
      throw new BadRequestException('maxAttempts must be an integer.');
    }
    if (raw < 1 || raw > MAX_ATTEMPTS_LIMIT) {
      throw new BadRequestException(`maxAttempts must be between 1 and ${MAX_ATTEMPTS_LIMIT}.`);
    }
    return raw;
  }

  private normalizeScope(raw: unknown, startUrl: string): ExplorationTaskScope {
    const provided = raw === undefined || raw === null ? {} : raw;
    if (typeof provided !== 'object' || Array.isArray(provided)) {
      throw new BadRequestException('scope must be an object.');
    }

    // Unknown keys are rejected rather than silently ignored: a typo in a
    // crawl limit should fail the request, not produce an unbounded crawl.
    for (const key of Object.keys(provided)) {
      if (!(SCOPE_KEYS as readonly string[]).includes(key)) {
        throw new BadRequestException(`scope.${key} is not a recognized field.`);
      }
    }

    const record = provided as Record<string, unknown>;
    const host = new URL(startUrl).hostname.toLowerCase();

    let allowedDomains: string[];
    if (record.allowedDomains === undefined || record.allowedDomains === null) {
      allowedDomains = [host];
    } else {
      if (!Array.isArray(record.allowedDomains)) {
        throw new BadRequestException('scope.allowedDomains must be an array of hostnames.');
      }
      if (record.allowedDomains.length > MAX_ALLOWED_DOMAINS) {
        throw new BadRequestException(
          `scope.allowedDomains may contain at most ${MAX_ALLOWED_DOMAINS} entries.`,
        );
      }
      allowedDomains = Array.from(
        new Set(
          record.allowedDomains.map((value) => {
            const candidate = typeof value === 'string' ? value.trim().toLowerCase() : '';
            if (candidate.length === 0 || !DOMAIN_PATTERN.test(candidate)) {
              throw new BadRequestException(
                'scope.allowedDomains entries must be bare hostnames (no scheme, port, or path).',
              );
            }
            return candidate;
          }),
        ),
      ).sort();
      if (allowedDomains.length === 0) {
        throw new BadRequestException('scope.allowedDomains must not be empty.');
      }
    }

    const maxDepth = this.boundInteger(record.maxDepth, 3, 1, 20, 'scope.maxDepth');
    const maxPages = this.boundInteger(record.maxPages, 1000, 1, 10_000, 'scope.maxPages');

    let includeSubdomains = false;
    if (record.includeSubdomains !== undefined && record.includeSubdomains !== null) {
      if (typeof record.includeSubdomains !== 'boolean') {
        throw new BadRequestException('scope.includeSubdomains must be a boolean.');
      }
      includeSubdomains = record.includeSubdomains;
    }

    const scope: ExplorationTaskScope = {
      allowedDomains,
      maxDepth,
      maxPages,
      includeSubdomains,
    };

    if (Buffer.byteLength(JSON.stringify(scope), 'utf8') > MAX_SCOPE_BYTES) {
      throw new BadRequestException(`scope must be at most ${MAX_SCOPE_BYTES} bytes.`);
    }

    return scope;
  }

  private boundInteger(
    raw: unknown,
    fallback: number,
    min: number,
    max: number,
    field: string,
  ): number {
    if (raw === undefined || raw === null) return fallback;
    if (typeof raw !== 'number' || !Number.isInteger(raw)) {
      throw new BadRequestException(`${field} must be an integer.`);
    }
    if (raw < min || raw > max) {
      throw new BadRequestException(`${field} must be between ${min} and ${max}.`);
    }
    return raw;
  }

  private normalizeIdempotencyKey(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string') {
      throw new BadRequestException('Idempotency-Key must be a string.');
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    if (trimmed.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      throw new BadRequestException(
        `Idempotency-Key must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters.`,
      );
    }
    if (!/^[\x20-\x7E]+$/.test(trimmed)) {
      throw new BadRequestException('Idempotency-Key must be printable ASCII.');
    }
    return trimmed;
  }

  private parseStatusFilter(raw: string | undefined): ExplorationTaskStatus | null {
    if (raw === undefined || raw.trim() === '') return null;
    const value = raw.trim().toUpperCase();
    if (!isExplorationTaskStatus(value)) {
      throw new BadRequestException(`Unknown status filter: ${raw}.`);
    }
    return value;
  }

  private parseAgentFilter(raw: string | undefined): string | null {
    if (raw === undefined) return null;
    const trimmed = raw.trim();
    if (trimmed === '') return null;
    if (trimmed.length > 100) {
      throw new BadRequestException('agentId filter is too long.');
    }
    return trimmed;
  }

  private parseLimit(raw: unknown): number {
    if (raw === undefined || raw === null) return DEFAULT_LIST_LIMIT;
    const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      throw new BadRequestException('limit must be an integer.');
    }
    if (value < 1 || value > MAX_LIST_LIMIT) {
      throw new BadRequestException(`limit must be between 1 and ${MAX_LIST_LIMIT}.`);
    }
    return value;
  }
}

function fingerprintOf(input: {
  startUrl: string;
  jobType: ExplorationJobType;
  name: string;
  scope: ExplorationTaskScope;
  maxAttempts: number;
}): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        startUrl: input.startUrl,
        jobType: input.jobType,
        name: input.name,
        scope: input.scope,
        maxAttempts: input.maxAttempts,
      }),
      'utf8',
    )
    .digest('hex');
}

/**
 * Hashes the exact bytes that will be stored so a replay is compared without
 * re-serializing: the digest is the identity of the document, not of its graph.
 */
function toTransitionDocument(
  document: ExplorationOpenApiDocument,
): TransitionOpenApiDocumentInput {
  return {
    content: document.content,
    digest: `sha256:${crypto.createHash('sha256').update(document.content, 'utf8').digest('hex')}`,
    byteLength: document.byteLength,
  };
}

/**
 * Replay identity for a specification: the serialized documents, their sizes
 * and the omission reason. `generatedAt` and `receivedAt` travel with the
 * payload but describe when it was produced, not what it says.
 */
function sameOpenApi(stored: StoredTaskOpenApi, incoming: TransitionOpenApiInput): boolean {
  const storedOmission = stored.summary.omission;
  const incomingOmission = incoming.summary.omission;
  const omissionMatches =
    storedOmission === null
      ? incomingOmission === null
      : incomingOmission !== null &&
        storedOmission.reason === incomingOmission.reason &&
        storedOmission.limitBytes === incomingOmission.limitBytes &&
        storedOmission.byteLength === incomingOmission.byteLength;

  return (
    stored.summary.endpointCount === incoming.summary.endpointCount &&
    stored.summary.schemaCount === incoming.summary.schemaCount &&
    stored.summary.relationshipCount === incoming.summary.relationshipCount &&
    stored.summary.sourceTransactions === incoming.summary.sourceTransactions &&
    stored.summary.jsonBytes === incoming.summary.jsonBytes &&
    stored.summary.yamlBytes === incoming.summary.yamlBytes &&
    (stored.json?.content ?? null) === (incoming.json?.content ?? null) &&
    (stored.yaml?.content ?? null) === (incoming.yaml?.content ?? null) &&
    omissionMatches
  );
}

function encodeCursor(cursor: TaskCursor): string {
  return Buffer.from(`${cursor.createdAt}:${cursor.id}`, 'utf8').toString('base64url');
}

function decodeCursor(raw: string): TaskCursor {
  const text = Buffer.from(raw, 'base64url').toString('utf8');
  const match = /^(\d{1,16}):(task_[A-Za-z0-9-]{1,64})$/.exec(text);
  if (!match) {
    throw new BadRequestException('cursor is invalid.');
  }
  return { createdAt: Number(match[1]), id: match[2] };
}
