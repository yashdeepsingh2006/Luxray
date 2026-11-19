import * as crypto from 'node:crypto';
import type {
  CrawlPageResult,
  ExplorationOpenApiDocument,
  ExplorationTaskCheckpoint,
  ExplorationTaskEvent,
  ExplorationTaskEventType,
  ExplorationTaskPage,
  ExplorationTaskProgress,
  ExplorationTaskReport,
} from '@luxray/shared';
import { ExplorationTaskEntity } from '../domain/exploration-task.entity';
import type {
  AppendCheckpointInput,
  AppendCheckpointResult,
  AppendPagesInput,
  CreateTaskInput,
  ExplorationTaskRepository,
  NewTaskEvent,
  ProcessingTransitionInput,
  StoredTaskOpenApi,
  TaskListQuery,
  TaskPage,
  TaskTransitionInput,
  TransitionOpenApiDocumentInput,
  TransitionOpenApiInput,
  TransitionReportInput,
} from '../domain/task.repository';
import {
  TaskOpenApiConflictError,
  TaskReportConflictError,
} from '../domain/task.repository';

import {
  ACTIVE_EXPLORATION_STATUSES,
  CHECKPOINTABLE_EXPLORATION_STATUSES,
} from '../domain/task-status';

/**
 * In-memory adapter with the same guard semantics as the Postgres one: a
 * transition applies only when the stored status is in `from`, and lease
 * reclamation additionally requires the exact lease token and expiry.
 *
 * Methods perform their check-and-write without an intervening `await`, which
 * is what makes them atomic on Node's single thread. Used by unit tests only.
 */
export class InMemoryTaskRepository implements ExplorationTaskRepository {
  private readonly tasks = new Map<string, ExplorationTaskEntity>();
  private readonly idempotency = new Map<string, string>();
  private readonly events = new Map<string, ExplorationTaskEvent[]>();
  private readonly checkpoints = new Map<string, ExplorationTaskCheckpoint[]>();
  private readonly pages = new Map<string, StoredPage[]>();
  private readonly reports = new Map<string, ExplorationTaskReport>();
  private readonly openApiSpecs = new Map<string, StoredTaskOpenApi>();

  public async create(
    input: CreateTaskInput,
  ): Promise<{ task: ExplorationTaskEntity; replayed: boolean }> {
    const task = input.task;

    if (task.idempotencyKey !== null) {
      const indexKey = this.indexKey(task.workspaceId, task.idempotencyKey);
      const existingId = this.idempotency.get(indexKey);
      if (existingId) {
        const existing = this.tasks.get(existingId);
        if (existing) return { task: existing, replayed: true };
      }
    }

    this.tasks.set(task.id, task);
    if (task.idempotencyKey !== null) {
      this.idempotency.set(this.indexKey(task.workspaceId, task.idempotencyKey), task.id);
    }
    this.appendEvent(task.id, input.event);
    return { task, replayed: false };
  }

  public async findById(workspaceId: string, id: string): Promise<ExplorationTaskEntity | null> {
    const task = this.tasks.get(id);
    return task && task.workspaceId === workspaceId ? task : null;
  }

  public async findByIdempotencyKey(
    workspaceId: string,
    key: string,
  ): Promise<ExplorationTaskEntity | null> {
    const id = this.idempotency.get(this.indexKey(workspaceId, key));
    if (!id) return null;
    const task = this.tasks.get(id);
    return task && task.workspaceId === workspaceId ? task : null;
  }

  public async list(query: TaskListQuery): Promise<TaskPage> {
    const matching = [...this.tasks.values()]
      .filter((task) => task.workspaceId === query.workspaceId)
      .filter((task) => !query.status || task.explorationStatus === query.status)
      .filter((task) => !query.agentId || task.assignedAgentId === query.agentId)
      .filter((task) => {
        if (!query.cursor) return true;
        return (
          task.createdAt < query.cursor.createdAt ||
          (task.createdAt === query.cursor.createdAt && task.id < query.cursor.id)
        );
      })
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));

    const rows = matching.slice(0, query.limit);
    const last = rows[rows.length - 1];
    return {
      tasks: rows,
      nextCursor:
        matching.length > query.limit && last
          ? { createdAt: last.createdAt, id: last.id }
          : null,
    };
  }

  public async transition(
    workspaceId: string,
    id: string,
    input: TaskTransitionInput,
  ): Promise<ExplorationTaskEntity | null> {
    const task = this.tasks.get(id);
    if (!task || task.workspaceId !== workspaceId) return null;
    if (!input.from.includes(task.explorationStatus)) return null;

    if (input.expectLease) {
      if (
        task.leaseId !== input.expectLease.leaseId ||
        task.leaseExpiresAt !== input.expectLease.expiresAt
      ) {
        return null;
      }
    }

    if (input.expectAttempt !== undefined && task.attempts !== input.expectAttempt) {
      return null;
    }

    // Mirrors the SQL transaction: the guarded transition and the report either
    // both apply or neither does. A conflicting report throws before any state
    // is mutated, so the caller can still answer with a conflict.
    if (input.report) {
      this.insertReport(task, input.report);
    }

    if (input.openApi) {
      this.insertOpenApi(task, input.openApi);
    }

    task.explorationStatus = input.to;
    task.updatedAt = input.at;
    this.applyPatch(task, input.patch, input.at);
    this.appendEvent(task.id, input.event);
    return task;
  }

  public async transitionProcessing(
    workspaceId: string,
    id: string,
    input: ProcessingTransitionInput,
  ): Promise<ExplorationTaskEntity | null> {
    const task = this.tasks.get(id);
    if (!task || task.workspaceId !== workspaceId) return null;
    if (!input.from.includes(task.processingStatus)) return null;

    task.processingStatus = input.to;
    task.updatedAt = input.at;
    this.appendEvent(task.id, input.event);
    return task;
  }

  public async renewLease(
    workspaceId: string,
    id: string,
    leaseId: string,
    expiresAt: number,
    event: NewTaskEvent,
  ): Promise<ExplorationTaskEntity | null> {
    const task = this.tasks.get(id);
    if (!task || task.workspaceId !== workspaceId) return null;
    if (task.leaseId !== leaseId) return null;
    if (!ACTIVE_EXPLORATION_STATUSES.includes(task.explorationStatus)) {
      return null;
    }

    task.leaseExpiresAt = expiresAt;
    task.updatedAt = event.createdAt;
    this.appendEvent(task.id, event);
    return task;
  }

  public async acknowledgeLease(
    workspaceId: string,
    id: string,
    leaseId: string,
    at: number,
    event: NewTaskEvent,
  ): Promise<ExplorationTaskEntity | null> {
    const task = this.tasks.get(id);
    if (!task || task.workspaceId !== workspaceId) return null;
    if (task.leaseId !== leaseId) return null;
    if (task.acknowledgedAt !== null) return null;
    if (!ACTIVE_EXPLORATION_STATUSES.includes(task.explorationStatus)) return null;

    task.acknowledgedAt = at;
    task.explorationStatus = 'RUNNING';
    task.updatedAt = at;
    this.appendEvent(task.id, event);
    return task;
  }

  public async updateProgress(
    workspaceId: string,
    id: string,
    leaseId: string,
    progress: ExplorationTaskProgress,
    leaseExpiresAt: number,
    event: NewTaskEvent,
  ): Promise<ExplorationTaskEntity | null> {
    const task = this.tasks.get(id);
    if (!task || task.workspaceId !== workspaceId) return null;
    if (task.leaseId !== leaseId) return null;
    if (!ACTIVE_EXPLORATION_STATUSES.includes(task.explorationStatus)) return null;

    task.progress = progress;
    task.leaseExpiresAt = leaseExpiresAt;
    task.updatedAt = event.createdAt;
    this.appendEvent(task.id, event);
    return task;
  }

  public async findPendingAssignments(
    agentId: string,
    now: number,
    limit: number,
  ): Promise<readonly ExplorationTaskEntity[]> {
    return [...this.tasks.values()]
      .filter(
        (task) =>
          task.assignedAgentId === agentId &&
          task.leaseId !== null &&
          task.acknowledgedAt === null &&
          task.leaseExpiresAt !== null &&
          task.leaseExpiresAt > now &&
          ACTIVE_EXPLORATION_STATUSES.includes(task.explorationStatus),
      )
      .sort((a, b) => (a.leaseExpiresAt ?? 0) - (b.leaseExpiresAt ?? 0))
      .slice(0, limit);
  }

  public async appendCheckpoint(
    input: AppendCheckpointInput,
  ): Promise<AppendCheckpointResult | null> {
    const task = this.tasks.get(input.taskId);
    if (!task || task.workspaceId !== input.workspaceId) return null;
    if (!CHECKPOINTABLE_EXPLORATION_STATUSES.includes(task.explorationStatus)) return null;
    if (task.leaseId !== null && task.leaseId !== (input.leaseId ?? null)) return null;

    const list = this.checkpoints.get(input.taskId) ?? [];
    const sequence = list.reduce((max, item) => Math.max(max, item.sequence), 0) + 1;

    const checkpoint: ExplorationTaskCheckpoint = {
      id: input.id,
      taskId: input.taskId,
      sequence,
      label: input.label,
      state: input.state,
      createdAt: input.at,
    };
    list.push(checkpoint);
    this.checkpoints.set(input.taskId, list);

    task.lastCheckpointAt = input.at;
    task.updatedAt = input.at;
    this.appendEvent(input.taskId, {
      type: 'CHECKPOINT_RECORDED',
      fromStatus: null,
      toStatus: null,
      actorUserId: input.actorUserId ?? null,
      actorAgentId: input.actorAgentId ?? null,
      metadata: { label: input.label, sequence },
      createdAt: input.at,
    });

    return { task, checkpoint };
  }

  public async listEvents(
    workspaceId: string,
    taskId: string,
    limit: number,
  ): Promise<readonly ExplorationTaskEvent[]> {
    const task = this.tasks.get(taskId);
    if (!task || task.workspaceId !== workspaceId) return [];
    // Insertion order is the sequence; newest first for history display.
    return [...(this.events.get(taskId) ?? [])].reverse().slice(0, limit);
  }

  public async listCheckpoints(
    workspaceId: string,
    taskId: string,
    limit: number,
  ): Promise<readonly ExplorationTaskCheckpoint[]> {
    const task = this.tasks.get(taskId);
    if (!task || task.workspaceId !== workspaceId) return [];
    return [...(this.checkpoints.get(taskId) ?? [])]
      .sort((a, b) => b.sequence - a.sequence)
      .slice(0, limit);
  }

  public async findExpiredLeases(
    now: number,
    limit: number,
  ): Promise<readonly ExplorationTaskEntity[]> {
    return [...this.tasks.values()]
      .filter(
        (task) =>
          task.leaseExpiresAt !== null &&
          task.leaseExpiresAt <= now &&
          ACTIVE_EXPLORATION_STATUSES.includes(task.explorationStatus),
      )
      .sort((a, b) => (a.leaseExpiresAt ?? 0) - (b.leaseExpiresAt ?? 0))
      .slice(0, limit);
  }

  public async listPages(
    workspaceId: string,
    taskId: string,
    limit: number,
  ): Promise<readonly ExplorationTaskPage[]> {
    const task = this.tasks.get(taskId);
    if (!task || task.workspaceId !== workspaceId) return [];
    return [...(this.pages.get(taskId) ?? [])]
      .sort((a, b) => a.sequence - b.sequence)
      .slice(0, limit)
      // The fingerprint is internal bookkeeping; the SQL adapter does not select
      // it either, so the two adapters return the same shape.
      .map(({ fingerprint: _fingerprint, ...page }) => page);
  }

  public async appendPages(input: AppendPagesInput): Promise<number> {
    const { workspaceId, taskId, agentId, pages } = input;
    if (pages.length === 0) return 0;

    const task = this.tasks.get(taskId);
    if (!task || task.workspaceId !== workspaceId || task.assignedAgentId !== agentId) {
      return 0;
    }
    if (!ACTIVE_EXPLORATION_STATUSES.includes(task.explorationStatus)) return 0;

    const stored = this.pages.get(taskId) ?? [];
    // The URL is the idempotency key, matching the Postgres primary key. A page
    // from a superseded attempt is rejected above; a page from the current
    // attempt overwrites its earlier observation, matching the SQL upsert.
    const byUrl = new Map(stored.map((page) => [page.url, page]));
    let written = 0;
    for (const page of pages) {
      if (page.attempt !== task.attempts) continue;
      const previous = byUrl.get(page.url);
      // A redelivered record writing identical values is a no-op, matching the
      // SQL upsert's DISTINCT guard.
      if (previous && sameObservation(previous, page)) continue;
      byUrl.set(page.url, {
        taskId,
        sequence: page.sequence,
        url: page.url,
        depth: page.depth,
        httpStatus: page.httpStatus,
        title: page.title,
        fingerprint: page.fingerprint,
        duplicateOf: page.duplicateOf,
        linksFound: page.linksFound,
        transactions: page.transactions,
        durationMs: page.durationMs,
        authRequired: page.authRequired,
        error: page.error,
        observedAt: page.observedAt,
      });
      written += 1;
    }
    this.pages.set(taskId, [...byUrl.values()]);
    return written;
  }

  public async findReport(
    workspaceId: string,
    taskId: string,
    attempt?: number,
  ): Promise<ExplorationTaskReport | null> {
    const task = this.tasks.get(taskId);
    if (!task || task.workspaceId !== workspaceId) return null;

    if (attempt !== undefined) {
      return this.reports.get(this.reportKey(taskId, attempt)) ?? null;
    }

    let latest: ExplorationTaskReport | null = null;
    for (const report of this.reports.values()) {
      if (report.taskId !== taskId) continue;
      if (latest === null || report.attempt > latest.attempt) latest = report;
    }
    return latest;
  }

  public async findOpenApi(
    workspaceId: string,
    taskId: string,
    attempt?: number,
  ): Promise<StoredTaskOpenApi | null> {
    const task = this.tasks.get(taskId);
    if (!task || task.workspaceId !== workspaceId) return null;

    if (attempt !== undefined) {
      return this.openApiSpecs.get(this.reportKey(taskId, attempt)) ?? null;
    }

    let latest: StoredTaskOpenApi | null = null;
    for (const spec of this.openApiSpecs.values()) {
      if (spec.taskId !== taskId) continue;
      if (latest === null || spec.attempt > latest.attempt) latest = spec;
    }
    return latest;
  }

  public async clear(): Promise<void> {
    this.tasks.clear();
    this.idempotency.clear();
    this.events.clear();
    this.checkpoints.clear();
    this.pages.clear();
    this.reports.clear();
    this.openApiSpecs.clear();
  }

  private reportKey(taskId: string, attempt: number): string {
    return `${taskId}:${attempt}`;
  }

  private insertReport(task: ExplorationTaskEntity, report: TransitionReportInput): void {
    const key = this.reportKey(task.id, report.attempt);
    const existing = this.reports.get(key);
    if (existing) {
      if (
        existing.pageDigest !== report.pageDigest ||
        existing.pageCount !== report.pageCount
      ) {
        throw new TaskReportConflictError(
          `A different exploration report is already stored for attempt ${report.attempt}.`,
        );
      }
      return;
    }

    this.reports.set(key, {
      taskId: task.id,
      attempt: report.attempt,
      agentId: report.agentId,
      receivedAt: report.receivedAt,
      pageCount: report.pageCount,
      pageDigest: report.pageDigest,
      report: report.report,
    });
  }

  private insertOpenApi(task: ExplorationTaskEntity, spec: TransitionOpenApiInput): void {
    const key = this.reportKey(task.id, spec.attempt);
    const existing = this.openApiSpecs.get(key);
    if (existing) {
      if (!sameOpenApi(existing, spec)) {
        throw new TaskOpenApiConflictError(
          `A different OpenAPI specification is already stored for attempt ${spec.attempt}.`,
        );
      }
      return;
    }

    this.openApiSpecs.set(key, {
      taskId: task.id,
      attempt: spec.attempt,
      agentId: spec.agentId,
      receivedAt: spec.receivedAt,
      summary: spec.summary,
      json: spec.json === null ? null : toDocument('json', 'application/json', spec.json),
      yaml: spec.yaml === null ? null : toDocument('yaml', 'application/yaml', spec.yaml),
    });
  }

  private indexKey(workspaceId: string, key: string): string {
    return `${workspaceId}:${key}`;
  }

  private appendEvent(taskId: string, event: NewTaskEvent): void {
    const list = this.events.get(taskId) ?? [];
    list.push({
      id: `evt_${crypto.randomUUID()}`,
      taskId,
      sequence: list.length + 1,
      type: event.type as ExplorationTaskEventType,
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      actorUserId: event.actorUserId ?? null,
      actorAgentId: event.actorAgentId ?? null,
      metadata: event.metadata,
      createdAt: event.createdAt,
    });
    this.events.set(taskId, list);
  }

  private applyPatch(
    task: ExplorationTaskEntity,
    patch: TaskTransitionInput['patch'],
    at: number,
  ): void {
    if (!patch) return;
    if (patch.assignedAgentId !== undefined) task.assignedAgentId = patch.assignedAgentId;
    if (patch.leaseId !== undefined) task.leaseId = patch.leaseId;
    if (patch.leaseExpiresAt !== undefined) task.leaseExpiresAt = patch.leaseExpiresAt;
    if (patch.acknowledgedAt !== undefined) task.acknowledgedAt = patch.acknowledgedAt;
    if (patch.progress !== undefined) task.progress = patch.progress;
    if (patch.lastError !== undefined) task.lastError = patch.lastError;
    if (patch.startedAt !== undefined) task.startedAt = patch.startedAt;
    if (patch.completedAt !== undefined) task.completedAt = patch.completedAt;
    if (patch.pausedAt !== undefined) task.pausedAt = patch.pausedAt;
    if (patch.cancelledAt !== undefined) task.cancelledAt = patch.cancelledAt;
    if (patch.incrementAttempts) task.attempts += 1;
    task.updatedAt = at;
  }
}

/**
 * Internal page shape: the public row plus the fingerprint only the database
 * keeps. The fingerprint is compared on redelivery, exactly as the SQL upsert
 * does, but never leaves the repository.
 */
type StoredPage = ExplorationTaskPage & { readonly fingerprint: string };

function toDocument(
  format: ExplorationOpenApiDocument['format'],
  contentType: ExplorationOpenApiDocument['contentType'],
  document: TransitionOpenApiDocumentInput,
): ExplorationOpenApiDocument {
  return {
    format,
    contentType,
    byteLength: document.byteLength,
    content: document.content,
  };
}

/**
 * Replay identity, mirroring the SQL adapter. Timestamps are bookkeeping and
 * are not compared; the serialized bytes and the counts are the identity.
 */
function sameOpenApi(stored: StoredTaskOpenApi, incoming: TransitionOpenApiInput): boolean {
  const omission = incoming.summary.omission;
  const omissionMatches =
    omission === null
      ? stored.summary.omission === null
      : stored.summary.omission !== null &&
        stored.summary.omission.reason === omission.reason &&
        stored.summary.omission.limitBytes === omission.limitBytes &&
        stored.summary.omission.byteLength === omission.byteLength;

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

/**
 * Compares the observable fields of a stored page with an incoming one.
 * `received_at` is server bookkeeping and is deliberately not compared, so a
 * redelivery of the same Kafka record is recognised as a no-op.
 */
function sameObservation(stored: StoredPage, page: CrawlPageResult): boolean {
  return (
    stored.sequence === page.sequence &&
    stored.depth === page.depth &&
    stored.httpStatus === page.httpStatus &&
    stored.title === page.title &&
    stored.fingerprint === page.fingerprint &&
    stored.duplicateOf === page.duplicateOf &&
    stored.linksFound === page.linksFound &&
    stored.transactions === page.transactions &&
    stored.durationMs === page.durationMs &&
    stored.authRequired === page.authRequired &&
    stored.error === page.error &&
    stored.observedAt === page.observedAt
  );
}
