import type {
  CrawlPageResult,
  ExplorationOpenApiDocument,
  ExplorationOpenApiSummary,
  ExplorationReport,
  ExplorationTaskCheckpoint,
  ExplorationTaskEvent,
  ExplorationTaskEventType,
  ExplorationTaskPage,
  ExplorationTaskProgress,
  ExplorationTaskReport,
  ExplorationTaskStatus,
  TaskProcessingStatus,
} from '@luxray/shared';
import type { ExplorationTaskEntity } from './exploration-task.entity';

export const TASK_REPOSITORY = Symbol('EXPLORATION_TASK_REPOSITORY');

export interface NewTaskEvent {
  readonly type: ExplorationTaskEventType;
  readonly fromStatus: ExplorationTaskStatus | null;
  readonly toStatus: ExplorationTaskStatus | null;
  readonly actorUserId?: string | null;
  readonly actorAgentId?: string | null;
  readonly metadata?: Record<string, unknown>;
  readonly createdAt: number;
}

/**
 * Fields a lifecycle action may change. Anything omitted is left untouched, so
 * a transition never silently clears state the action did not address.
 */
export interface TaskTransitionPatch {
  readonly assignedAgentId?: string | null;
  readonly leaseId?: string | null;
  readonly leaseExpiresAt?: number | null;
  readonly acknowledgedAt?: number | null;
  readonly progress?: ExplorationTaskProgress | null;
  readonly lastError?: string | null;
  readonly startedAt?: number | null;
  readonly completedAt?: number | null;
  readonly pausedAt?: number | null;
  readonly cancelledAt?: number | null;
  /** Assignment consumes one retry attempt. */
  readonly incrementAttempts?: boolean;
}

/**
 * Atomic transition request.
 *
 * `from` is a guard, not a hint: the SQL adapter only applies the update when
 * the stored status is still one of those values, so two concurrent callers
 * cannot both win. When `expectLease` is present, the update additionally
 * requires the stored lease token and expiry to match — that is how lease
 * reclamation avoids stealing a lease that was renewed in the meantime.
 */
/**
 * Structured outcome applied together with the COMPLETED transition.
 *
 * It is part of the transition input rather than a separate write so the task
 * can never be marked complete without its report, and a report can never be
 * stored for a task that stayed running.
 */
export interface TransitionReportInput {
  readonly attempt: number;
  readonly agentId: string;
  readonly pageCount: number;
  readonly pageDigest: string;
  readonly report: ExplorationReport;
  readonly receivedAt: number;
}

/**
 * Raised inside a transition transaction when a report for the same attempt is
 * already stored with different content. It aborts the whole transaction, which
 * is why it is an error rather than a nullable result.
 */
export class TaskReportConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TaskReportConflictError';
  }
}

/**
 * One serialized document as it will be stored.
 *
 * The digest is computed by the service from the exact content, so a replay is
 * compared without re-serializing the specification.
 */
export interface TransitionOpenApiDocumentInput {
  readonly content: string;
  readonly digest: string;
  readonly byteLength: number;
}

/**
 * Generated specification applied together with the COMPLETED transition.
 *
 * `json` and `yaml` are both null only when the documents were omitted because
 * they exceeded the transport budget; the summary then carries the reason.
 */
export interface TransitionOpenApiInput {
  readonly attempt: number;
  readonly agentId: string;
  readonly summary: ExplorationOpenApiSummary;
  readonly json: TransitionOpenApiDocumentInput | null;
  readonly yaml: TransitionOpenApiDocumentInput | null;
  readonly receivedAt: number;
}

/** A stored specification, including the bytes a download would return. */
export interface StoredTaskOpenApi {
  readonly taskId: string;
  readonly attempt: number;
  readonly agentId: string;
  readonly receivedAt: number;
  readonly summary: ExplorationOpenApiSummary;
  readonly json: ExplorationOpenApiDocument | null;
  readonly yaml: ExplorationOpenApiDocument | null;
}

/**
 * Raised inside a transition transaction when a specification for the same
 * attempt is already stored with different content. Like the report conflict,
 * it aborts the whole transaction.
 */
export class TaskOpenApiConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TaskOpenApiConflictError';
  }
}

export interface TaskTransitionInput {
  readonly to: ExplorationTaskStatus;
  readonly from: readonly ExplorationTaskStatus[];
  readonly at: number;
  readonly expectLease?: { readonly leaseId: string; readonly expiresAt: number };
  /** Additional fence: the stored attempt must still be this value. */
  readonly expectAttempt?: number;
  readonly patch?: TaskTransitionPatch;
  readonly event: NewTaskEvent;
  /** Written in the same transaction, after the guarded UPDATE succeeds. */
  readonly report?: TransitionReportInput;
  /** Written in the same transaction as the report. */
  readonly openApi?: TransitionOpenApiInput;
}

export interface ProcessingTransitionInput {
  readonly to: TaskProcessingStatus;
  readonly from: readonly TaskProcessingStatus[];
  readonly at: number;
  readonly event: NewTaskEvent;
}

export interface CreateTaskInput {
  readonly task: ExplorationTaskEntity;
  readonly event: NewTaskEvent;
}

export interface TaskCursor {
  readonly createdAt: number;
  readonly id: string;
}

export interface TaskListQuery {
  readonly workspaceId: string;
  readonly status?: ExplorationTaskStatus;
  readonly agentId?: string;
  readonly limit: number;
  readonly cursor?: TaskCursor | null;
}

export interface TaskPage {
  readonly tasks: readonly ExplorationTaskEntity[];
  readonly nextCursor: TaskCursor | null;
}

export interface AppendCheckpointInput {
  readonly id: string;
  readonly workspaceId: string;
  readonly taskId: string;
  readonly label: string;
  readonly state: Record<string, unknown>;
  readonly at: number;
  /**
   * Required while the task is leased. A mismatched token means the caller is
   * a superseded execution agent and its checkpoint is rejected.
   */
  readonly leaseId?: string | null;
  readonly actorUserId?: string | null;
  readonly actorAgentId?: string | null;
}

export interface AppendCheckpointResult {
  readonly task: ExplorationTaskEntity;
  readonly checkpoint: ExplorationTaskCheckpoint;
}

/**
 * Page observations streamed by the agent.
 *
 * The observations carry the attempt that produced them, and the adapter only
 * accepts them while that attempt is the task's current one. This is what makes
 * a page from a fenced execution harmless even if Kafka delivers it late.
 */
export interface AppendPagesInput {
  readonly workspaceId: string;
  readonly taskId: string;
  readonly agentId: string;
  readonly pages: readonly CrawlPageResult[];
}

export interface ExplorationTaskRepository {
  /**
   * Inserts the task and its CREATED event in one transaction. A replay of an
   * idempotency key returns the stored task with `replayed: true` instead of
   * creating a second one.
   */
  create(input: CreateTaskInput): Promise<{ task: ExplorationTaskEntity; replayed: boolean }>;

  findById(workspaceId: string, id: string): Promise<ExplorationTaskEntity | null>;
  findByIdempotencyKey(
    workspaceId: string,
    key: string,
  ): Promise<ExplorationTaskEntity | null>;

  list(query: TaskListQuery): Promise<TaskPage>;

  /** Returns null when nothing matched the status/lease guards. */
  transition(
    workspaceId: string,
    id: string,
    input: TaskTransitionInput,
  ): Promise<ExplorationTaskEntity | null>;

  transitionProcessing(
    workspaceId: string,
    id: string,
    input: ProcessingTransitionInput,
  ): Promise<ExplorationTaskEntity | null>;

  /** Extends the lease only when `leaseId` is still the current token. */
  renewLease(
    workspaceId: string,
    id: string,
    leaseId: string,
    expiresAt: number,
    event: NewTaskEvent,
  ): Promise<ExplorationTaskEntity | null>;

  /**
   * Records the agent's acceptance of the current lease. Returns null when the
   * lease no longer matches, the task is not active, or it was already
   * acknowledged by a different lease.
   */
  acknowledgeLease(
    workspaceId: string,
    id: string,
    leaseId: string,
    at: number,
    event: NewTaskEvent,
  ): Promise<ExplorationTaskEntity | null>;

  /**
   * Stores progress and implicitly extends the lease. Guarded on both the
   * lease token and an active status, so a superseded agent cannot write
   * progress over the current execution.
   */
  updateProgress(
    workspaceId: string,
    id: string,
    leaseId: string,
    progress: ExplorationTaskProgress,
    leaseExpiresAt: number,
    event: NewTaskEvent,
  ): Promise<ExplorationTaskEntity | null>;

  /**
   * Assignments handed to an agent whose offer has not been acknowledged and
   * whose lease has not expired. Used to replay offers after a reconnect.
   */
  findPendingAssignments(
    agentId: string,
    now: number,
    limit: number,
  ): Promise<readonly ExplorationTaskEntity[]>;

  /**
   * Appends a checkpoint under the task's row lock, assigns the next sequence,
   * and records the event. Returns null when the task is missing, terminal, or
   * the lease token does not match.
   */
  appendCheckpoint(input: AppendCheckpointInput): Promise<AppendCheckpointResult | null>;

  listEvents(
    workspaceId: string,
    taskId: string,
    limit: number,
  ): Promise<readonly ExplorationTaskEvent[]>;

  listCheckpoints(
    workspaceId: string,
    taskId: string,
    limit: number,
  ): Promise<readonly ExplorationTaskCheckpoint[]>;

  /**
   * Stores page observations streamed by the agent.
   *
   * Idempotent on `(taskId, url)`: Kafka delivers at least once, and a
   * redelivered page must not become a second row. The sequence is display
   * order only, because a retried browser restarts numbering at one.
   *
   * Only pages from the task's current agent and current attempt are accepted,
   * and only while the task is executing. A page that arrives after completion
   * is ignored rather than mutating a finished run. Returns the number of rows
   * written/updated; zero means the write was fenced or the task is gone.
   */
  appendPages(input: AppendPagesInput): Promise<number>;

  listPages(
    workspaceId: string,
    taskId: string,
    limit: number,
  ): Promise<readonly ExplorationTaskPage[]>;

  /**
   * The structured report stored for one attempt, or the latest report when no
   * attempt is named. Null for TEST tasks and for runs that never completed.
   */
  findReport(
    workspaceId: string,
    taskId: string,
    attempt?: number,
  ): Promise<ExplorationTaskReport | null>;

  /**
   * The generated specification stored for one attempt, or the latest one.
   * Null when the crawl observed no API traffic.
   */
  findOpenApi(
    workspaceId: string,
    taskId: string,
    attempt?: number,
  ): Promise<StoredTaskOpenApi | null>;

  /** Candidates whose lease has expired. Policy lives in the service. */
  findExpiredLeases(now: number, limit: number): Promise<readonly ExplorationTaskEntity[]>;

  clear(): Promise<void>;
}
