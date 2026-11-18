import * as crypto from 'node:crypto';
import type {
  CrawlPageResult,
  ExplorationTaskCheckpoint,
  ExplorationTaskEvent,
  ExplorationTaskEventType,
  ExplorationTaskPage,
  ExplorationTaskProgress,
} from '@luxray/shared';
import { ExplorationTaskEntity } from '../domain/exploration-task.entity';
import type {
  AppendCheckpointInput,
  AppendCheckpointResult,
  CreateTaskInput,
  ExplorationTaskRepository,
  NewTaskEvent,
  ProcessingTransitionInput,
  TaskListQuery,
  TaskPage,
  TaskTransitionInput,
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
  private readonly pages = new Map<string, ExplorationTaskPage[]>();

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
      .slice(0, limit);
  }

  public async appendPages(
    workspaceId: string,
    taskId: string,
    incoming: readonly CrawlPageResult[],
  ): Promise<number> {
    if (incoming.length === 0) return 0;
    const task = this.tasks.get(taskId);
    if (!task || task.workspaceId !== workspaceId) return 0;

    const stored = this.pages.get(taskId) ?? [];
    // The URL is the idempotency key, matching the Postgres primary key: a
    // URL is observed at most once per task, while the sequence restarts when a
    // crashed browser retries and re-observes pages that already exist.
    const seen = new Set(stored.map((page) => page.url));
    let inserted = 0;
    for (const page of incoming) {
      if (seen.has(page.url)) continue;
      seen.add(page.url);
      stored.push({
        taskId,
        sequence: page.sequence,
        url: page.url,
        depth: page.depth,
        httpStatus: page.httpStatus,
        title: page.title,
        duplicateOf: page.duplicateOf,
        linksFound: page.linksFound,
        transactions: page.transactions,
        durationMs: page.durationMs,
        authRequired: page.authRequired,
        error: page.error,
        observedAt: page.observedAt,
      });
      inserted += 1;
    }
    this.pages.set(taskId, stored);
    return inserted;
  }

  public async clear(): Promise<void> {
    this.tasks.clear();
    this.idempotency.clear();
    this.events.clear();
    this.checkpoints.clear();
    this.pages.clear();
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
