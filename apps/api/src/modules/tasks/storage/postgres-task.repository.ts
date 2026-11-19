import { Injectable } from '@nestjs/common';
import * as crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import type {
  ExplorationOpenApiDocument,
  ExplorationTaskCheckpoint,
  ExplorationTaskEvent,
  ExplorationTaskEventType,
  ExplorationJobType,
  ExplorationTaskPage,
  ExplorationTaskProgress,
  ExplorationTaskReport,
  ExplorationTaskScope,
  ExplorationTaskStatus,
  TaskProcessingStatus,
} from '@luxray/shared';
import { DatabaseService } from '../../../database/database.service';
import type {
  ExplorationTaskCheckpointRow,
  ExplorationTaskEventRow,
  ExplorationTaskOpenApiRow,
  ExplorationTaskPageRow,
  ExplorationTaskReportRow,
  ExplorationTaskRow,
} from '../../../database/migrations';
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
  TransitionOpenApiInput,
} from '../domain/task.repository';
import {
  TaskOpenApiConflictError,
  TaskReportConflictError,
} from '../domain/task.repository';
import { ACTIVE_EXPLORATION_STATUSES, CHECKPOINTABLE_EXPLORATION_STATUSES } from '../domain/task-status';

const TASK_COLUMNS = `
  id, workspace_id, created_by_user_id, created_by_agent_id, name, start_url, job_type, scope,
  exploration_status, processing_status, assigned_agent_id, lease_id, lease_expires_at,
  acknowledged_at, progress, attempts, max_attempts, last_error, idempotency_key,
  request_fingerprint, created_at, updated_at, started_at, completed_at, paused_at,
  cancelled_at, last_checkpoint_at
`;

const EVENT_COLUMNS = `
  id, task_id, sequence, type, from_status, to_status, actor_user_id, actor_agent_id,
  metadata, created_at
`;

const CHECKPOINT_COLUMNS = `
  id, task_id, sequence, label, state, created_at
`;

const REPORT_COLUMNS = `
  task_id, attempt, workspace_id, agent_id, report, page_count, page_digest, received_at
`;

const OPENAPI_COLUMNS = `
  task_id, attempt, workspace_id, agent_id, spec_version, endpoint_count, schema_count,
  relationship_count, source_transactions, json_content, yaml_content, json_digest,
  yaml_digest, json_bytes, yaml_bytes, omission_reason, omission_limit_bytes,
  omission_bytes, generated_at, received_at
`;

function toEntity(row: ExplorationTaskRow): ExplorationTaskEntity {
  return new ExplorationTaskEntity({
    id: row.id,
    workspaceId: row.workspace_id,
    createdByUserId: row.created_by_user_id,
    createdByAgentId: row.created_by_agent_id,
    name: row.name,
    startUrl: row.start_url,
    jobType: row.job_type as ExplorationJobType,
    scope: (row.scope ?? {}) as ExplorationTaskScope,
    explorationStatus: row.exploration_status as ExplorationTaskStatus,
    processingStatus: row.processing_status as TaskProcessingStatus,
    assignedAgentId: row.assigned_agent_id,
    leaseId: row.lease_id,
    leaseExpiresAt: row.lease_expires_at === null ? null : Number(row.lease_expires_at),
    acknowledgedAt: row.acknowledged_at === null ? null : Number(row.acknowledged_at),
    progress: (row.progress ?? null) as ExplorationTaskProgress | null,
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    lastError: row.last_error,
    idempotencyKey: row.idempotency_key,
    requestFingerprint: row.request_fingerprint,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    startedAt: row.started_at === null ? null : Number(row.started_at),
    completedAt: row.completed_at === null ? null : Number(row.completed_at),
    pausedAt: row.paused_at === null ? null : Number(row.paused_at),
    cancelledAt: row.cancelled_at === null ? null : Number(row.cancelled_at),
    lastCheckpointAt:
      row.last_checkpoint_at === null ? null : Number(row.last_checkpoint_at),
  });
}

function toEvent(row: ExplorationTaskEventRow): ExplorationTaskEvent {
  return {
    id: row.id,
    taskId: row.task_id,
    sequence: Number(row.sequence),
    type: row.type as ExplorationTaskEventType,
    fromStatus: row.from_status as ExplorationTaskStatus | null,
    toStatus: row.to_status as ExplorationTaskStatus | null,
    actorUserId: row.actor_user_id,
    actorAgentId: row.actor_agent_id,
    metadata: row.metadata ?? undefined,
    createdAt: Number(row.created_at),
  };
}

function toCheckpoint(row: ExplorationTaskCheckpointRow): ExplorationTaskCheckpoint {
  return {
    id: row.id,
    taskId: row.task_id,
    sequence: Number(row.sequence),
    label: row.label,
    state: row.state,
    createdAt: Number(row.created_at),
  };
}

function toPage(row: ExplorationTaskPageRow): ExplorationTaskPage {
  return {
    taskId: row.task_id,
    sequence: Number(row.sequence),
    url: row.url,
    depth: Number(row.depth),
    httpStatus: row.http_status === null ? null : Number(row.http_status),
    title: row.title,
    duplicateOf: row.duplicate_of,
    linksFound: Number(row.links_found),
    transactions: Number(row.transactions),
    durationMs: Number(row.duration_ms),
    authRequired: row.auth_required,
    error: row.error,
    observedAt: Number(row.observed_at),
  };
}

function toStoredReport(row: ExplorationTaskReportRow): ExplorationTaskReport {
  return {
    taskId: row.task_id,
    attempt: Number(row.attempt),
    agentId: row.agent_id,
    receivedAt: Number(row.received_at),
    pageCount: Number(row.page_count),
    pageDigest: row.page_digest,
    report: row.report,
  };
}

function toStoredOpenApi(row: ExplorationTaskOpenApiRow): StoredTaskOpenApi {
  const json: ExplorationOpenApiDocument | null =
    row.json_content === null
      ? null
      : {
          format: 'json',
          contentType: 'application/json',
          byteLength: Number(row.json_bytes),
          content: row.json_content,
        };
  const yaml: ExplorationOpenApiDocument | null =
    row.yaml_content === null
      ? null
      : {
          format: 'yaml',
          contentType: 'application/yaml',
          byteLength: Number(row.yaml_bytes),
          content: row.yaml_content,
        };

  return {
    taskId: row.task_id,
    attempt: Number(row.attempt),
    agentId: row.agent_id,
    receivedAt: Number(row.received_at),
    summary: {
      version: '3.1.0',
      endpointCount: Number(row.endpoint_count),
      schemaCount: Number(row.schema_count),
      relationshipCount: Number(row.relationship_count),
      sourceTransactions: Number(row.source_transactions),
      generatedAt: Number(row.generated_at),
      jsonBytes: Number(row.json_bytes),
      yamlBytes: Number(row.yaml_bytes),
      omission:
        row.omission_reason === null
          ? null
          : {
              reason: 'too-large',
              limitBytes: Number(row.omission_limit_bytes),
              byteLength: Number(row.omission_bytes),
            },
    },
    json,
    yaml,
  };
}

/**
 * Identity of a stored specification for replay handling.
 *
 * `generatedAt` and `receivedAt` are deliberately excluded: a redelivery or a
 * deterministic regeneration of the same traffic describes the same API even
 * when it was produced a moment later. Content digests carry the real identity.
 */
function sameOpenApi(row: ExplorationTaskOpenApiRow, incoming: TransitionOpenApiInput): boolean {
  const omission = incoming.summary.omission;
  const omissionMatches =
    omission === null
      ? row.omission_reason === null &&
        row.omission_limit_bytes === null &&
        row.omission_bytes === null
      : row.omission_reason === omission.reason &&
        Number(row.omission_limit_bytes) === omission.limitBytes &&
        Number(row.omission_bytes) === omission.byteLength;

  return (
    row.json_digest === (incoming.json?.digest ?? null) &&
    row.yaml_digest === (incoming.yaml?.digest ?? null) &&
    Number(row.endpoint_count) === incoming.summary.endpointCount &&
    Number(row.schema_count) === incoming.summary.schemaCount &&
    Number(row.relationship_count) === incoming.summary.relationshipCount &&
    Number(row.source_transactions) === incoming.summary.sourceTransactions &&
    Number(row.json_bytes) === incoming.summary.jsonBytes &&
    Number(row.yaml_bytes) === incoming.summary.yamlBytes &&
    omissionMatches
  );
}

async function insertEvent(
  client: PoolClient,
  taskId: string,
  event: NewTaskEvent,
): Promise<void> {
  // Callers hold the task row lock (UPDATE or SELECT ... FOR UPDATE), so
  // MAX(sequence) + 1 cannot race within a task.
  const next = await client.query<{ next: string }>(
    `SELECT COALESCE(MAX(sequence), 0) + 1 AS next
       FROM exploration_task_events
      WHERE task_id = $1`,
    [taskId],
  );
  const sequence = Number(next.rows[0]?.next ?? '1');

  await client.query(
    `INSERT INTO exploration_task_events
       (id, task_id, sequence, type, from_status, to_status, actor_user_id, actor_agent_id, metadata, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      `evt_${crypto.randomUUID()}`,
      taskId,
      sequence,
      event.type,
      event.fromStatus,
      event.toStatus,
      event.actorUserId ?? null,
      event.actorAgentId ?? null,
      event.metadata === undefined ? null : JSON.stringify(event.metadata),
      event.createdAt,
    ],
  );
}

@Injectable()
export class PostgresTaskRepository implements ExplorationTaskRepository {
  constructor(private readonly db: DatabaseService) {}

  public async create(
    input: CreateTaskInput,
  ): Promise<{ task: ExplorationTaskEntity; replayed: boolean }> {
    const task = input.task;

    return this.db.withTransaction(async (client) => {
      const inserted = await client.query<ExplorationTaskRow>(
        `INSERT INTO exploration_tasks (${TASK_COLUMNS})
         VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
           $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26,
           $27
         )
         ON CONFLICT (workspace_id, idempotency_key)
           WHERE idempotency_key IS NOT NULL
           DO NOTHING
         RETURNING ${TASK_COLUMNS}`,
        [
          task.id,
          task.workspaceId,
          task.createdByUserId,
          task.createdByAgentId,
          task.name,
          task.startUrl,
          task.jobType,
          JSON.stringify(task.scope),
          task.explorationStatus,
          task.processingStatus,
          task.assignedAgentId,
          task.leaseId,
          task.leaseExpiresAt,
          task.acknowledgedAt,
          task.progress === null ? null : JSON.stringify(task.progress),
          task.attempts,
          task.maxAttempts,
          task.lastError,
          task.idempotencyKey,
          task.requestFingerprint,
          task.createdAt,
          task.updatedAt,
          task.startedAt,
          task.completedAt,
          task.pausedAt,
          task.cancelledAt,
          task.lastCheckpointAt,
        ],
      );

      const row = inserted.rows[0];
      if (row) {
        await insertEvent(client, task.id, input.event);
        return { task: toEntity(row), replayed: false };
      }

      // A partial unique index rejected the insert: the key already exists.
      if (task.idempotencyKey === null) {
        throw new Error('Task insert was ignored without an idempotency key.');
      }

      const existing = await client.query<ExplorationTaskRow>(
        `SELECT ${TASK_COLUMNS}
           FROM exploration_tasks
          WHERE workspace_id = $1 AND idempotency_key = $2`,
        [task.workspaceId, task.idempotencyKey],
      );

      const existingRow = existing.rows[0];
      if (!existingRow) {
        throw new Error('Idempotent insert conflicted but no stored task was found.');
      }

      return { task: toEntity(existingRow), replayed: true };
    });
  }

  public async findById(workspaceId: string, id: string): Promise<ExplorationTaskEntity | null> {
    const result = await this.db.query<ExplorationTaskRow>(
      `SELECT ${TASK_COLUMNS} FROM exploration_tasks WHERE workspace_id = $1 AND id = $2`,
      [workspaceId, id],
    );
    const row = result.rows[0];
    return row ? toEntity(row) : null;
  }

  public async findByIdempotencyKey(
    workspaceId: string,
    key: string,
  ): Promise<ExplorationTaskEntity | null> {
    const result = await this.db.query<ExplorationTaskRow>(
      `SELECT ${TASK_COLUMNS}
         FROM exploration_tasks
        WHERE workspace_id = $1 AND idempotency_key = $2`,
      [workspaceId, key],
    );
    const row = result.rows[0];
    return row ? toEntity(row) : null;
  }

  public async list(query: TaskListQuery): Promise<TaskPage> {
    const params: unknown[] = [query.workspaceId];
    const push = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    const conditions = ['workspace_id = $1'];
    if (query.status) {
      conditions.push(`exploration_status = ${push(query.status)}`);
    }
    if (query.agentId) {
      conditions.push(`assigned_agent_id = ${push(query.agentId)}`);
    }
    if (query.cursor) {
      const created = push(query.cursor.createdAt);
      const id = push(query.cursor.id);
      conditions.push(`(created_at, id) < (${created}, ${id})`);
    }
    const limit = push(query.limit + 1);

    const result = await this.db.query<ExplorationTaskRow>(
      `SELECT ${TASK_COLUMNS}
         FROM exploration_tasks
        WHERE ${conditions.join(' AND ')}
        ORDER BY created_at DESC, id DESC
        LIMIT ${limit}`,
      params,
    );

    const hasMore = result.rows.length > query.limit;
    const rows = hasMore ? result.rows.slice(0, query.limit) : result.rows;
    const tasks = rows.map(toEntity);
    const last = tasks[tasks.length - 1];
    return {
      tasks,
      nextCursor: hasMore && last ? { createdAt: last.createdAt, id: last.id } : null,
    };
  }

  public async transition(
    workspaceId: string,
    id: string,
    input: TaskTransitionInput,
  ): Promise<ExplorationTaskEntity | null> {
    return this.db.withTransaction(async (client) => {
      const params: unknown[] = [workspaceId, id, input.to, input.at];
      const push = (value: unknown): string => {
        params.push(value);
        return `$${params.length}`;
      };

      const sets = ['exploration_status = $3', 'updated_at = $4'];
      const patch = input.patch ?? {};
      if (patch.assignedAgentId !== undefined) {
        sets.push(`assigned_agent_id = ${push(patch.assignedAgentId)}`);
      }
      if (patch.leaseId !== undefined) {
        sets.push(`lease_id = ${push(patch.leaseId)}`);
      }
      if (patch.leaseExpiresAt !== undefined) {
        sets.push(`lease_expires_at = ${push(patch.leaseExpiresAt)}`);
      }
      if (patch.acknowledgedAt !== undefined) {
        sets.push(`acknowledged_at = ${push(patch.acknowledgedAt)}`);
      }
      if (patch.progress !== undefined) {
        sets.push(
          `progress = ${push(patch.progress === null ? null : JSON.stringify(patch.progress))}`,
        );
      }
      if (patch.lastError !== undefined) {
        sets.push(`last_error = ${push(patch.lastError)}`);
      }
      if (patch.startedAt !== undefined) {
        sets.push(`started_at = ${push(patch.startedAt)}`);
      }
      if (patch.completedAt !== undefined) {
        sets.push(`completed_at = ${push(patch.completedAt)}`);
      }
      if (patch.pausedAt !== undefined) {
        sets.push(`paused_at = ${push(patch.pausedAt)}`);
      }
      if (patch.cancelledAt !== undefined) {
        sets.push(`cancelled_at = ${push(patch.cancelledAt)}`);
      }
      if (patch.incrementAttempts) {
        sets.push('attempts = attempts + 1');
      }

      let where = `workspace_id = $1 AND id = $2 AND exploration_status = ANY(${push(
        [...input.from],
      )}::text[])`;

      if (input.expectLease) {
        where += ` AND lease_id = ${push(input.expectLease.leaseId)}`;
        where += ` AND lease_expires_at = ${push(input.expectLease.expiresAt)}`;
      }
      if (input.expectAttempt !== undefined) {
        where += ` AND attempts = ${push(input.expectAttempt)}`;
      }

      const result = await client.query<ExplorationTaskRow>(
        `UPDATE exploration_tasks
            SET ${sets.join(', ')}
          WHERE ${where}
          RETURNING ${TASK_COLUMNS}`,
        params,
      );

      const row = result.rows[0];
      if (!row) return null;

      // The report commits with the transition or not at all. A conflicting
      // report for the same attempt aborts the whole transaction, including the
      // status change, so the task cannot be completed while carrying a second,
      // contradictory account of the run.
      if (input.report) {
        await this.insertReport(client, workspaceId, id, input.report);
      }

      if (input.openApi) {
        await this.insertOpenApi(client, workspaceId, id, input.openApi);
      }

      await insertEvent(client, id, input.event);
      return toEntity(row);
    });
  }

  private async insertReport(
    client: PoolClient,
    workspaceId: string,
    taskId: string,
    report: NonNullable<TaskTransitionInput['report']>,
  ): Promise<void> {
    const existing = await client.query<ExplorationTaskReportRow>(
      `SELECT ${REPORT_COLUMNS}
         FROM exploration_task_reports
        WHERE task_id = $1 AND attempt = $2`,
      [taskId, report.attempt],
    );

    const stored = existing.rows[0];
    if (stored) {
      if (
        stored.page_digest !== report.pageDigest ||
        Number(stored.page_count) !== report.pageCount
      ) {
        throw new TaskReportConflictError(
          `A different exploration report is already stored for attempt ${report.attempt}.`,
        );
      }
      return;
    }

    await client.query(
      `INSERT INTO exploration_task_reports
         (task_id, attempt, workspace_id, agent_id, report, page_count, page_digest, received_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        taskId,
        report.attempt,
        workspaceId,
        report.agentId,
        JSON.stringify(report.report),
        report.pageCount,
        report.pageDigest,
        report.receivedAt,
      ],
    );
  }

  private async insertOpenApi(
    client: PoolClient,
    workspaceId: string,
    taskId: string,
    spec: TransitionOpenApiInput,
  ): Promise<void> {
    const existing = await client.query<ExplorationTaskOpenApiRow>(
      `SELECT ${OPENAPI_COLUMNS}
         FROM exploration_task_openapi_specs
        WHERE task_id = $1 AND attempt = $2`,
      [taskId, spec.attempt],
    );

    const stored = existing.rows[0];
    if (stored) {
      if (!sameOpenApi(stored, spec)) {
        throw new TaskOpenApiConflictError(
          `A different OpenAPI specification is already stored for attempt ${spec.attempt}.`,
        );
      }
      return;
    }

    const omission = spec.summary.omission;
    await client.query(
      `INSERT INTO exploration_task_openapi_specs
         (task_id, attempt, workspace_id, agent_id, spec_version, endpoint_count,
          schema_count, relationship_count, source_transactions, json_content,
          yaml_content, json_digest, yaml_digest, json_bytes, yaml_bytes,
          omission_reason, omission_limit_bytes, omission_bytes, generated_at, received_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
               $16, $17, $18, $19, $20)`,
      [
        taskId,
        spec.attempt,
        workspaceId,
        spec.agentId,
        spec.summary.version,
        spec.summary.endpointCount,
        spec.summary.schemaCount,
        spec.summary.relationshipCount,
        spec.summary.sourceTransactions,
        spec.json?.content ?? null,
        spec.yaml?.content ?? null,
        spec.json?.digest ?? null,
        spec.yaml?.digest ?? null,
        spec.summary.jsonBytes,
        spec.summary.yamlBytes,
        omission?.reason ?? null,
        omission?.limitBytes ?? null,
        omission?.byteLength ?? null,
        spec.summary.generatedAt,
        spec.receivedAt,
      ],
    );
  }

  public async transitionProcessing(
    workspaceId: string,
    id: string,
    input: ProcessingTransitionInput,
  ): Promise<ExplorationTaskEntity | null> {
    return this.db.withTransaction(async (client) => {
      const result = await client.query<ExplorationTaskRow>(
        `UPDATE exploration_tasks
            SET processing_status = $3, updated_at = $4
          WHERE workspace_id = $1
            AND id = $2
            AND processing_status = ANY($5::text[])
          RETURNING ${TASK_COLUMNS}`,
        [workspaceId, id, input.to, input.at, [...input.from]],
      );

      const row = result.rows[0];
      if (!row) return null;

      await insertEvent(client, id, input.event);
      return toEntity(row);
    });
  }

  public async renewLease(
    workspaceId: string,
    id: string,
    leaseId: string,
    expiresAt: number,
    event: NewTaskEvent,
  ): Promise<ExplorationTaskEntity | null> {
    return this.db.withTransaction(async (client) => {
      const result = await client.query<ExplorationTaskRow>(
        `UPDATE exploration_tasks
            SET lease_expires_at = $4, updated_at = $5
          WHERE workspace_id = $1
            AND id = $2
            AND lease_id = $3
            AND exploration_status = ANY($6::text[])
          RETURNING ${TASK_COLUMNS}`,
        [workspaceId, id, leaseId, expiresAt, event.createdAt, [...ACTIVE_EXPLORATION_STATUSES]],
      );

      const row = result.rows[0];
      if (!row) return null;

      await insertEvent(client, id, event);
      return toEntity(row);
    });
  }

  public async acknowledgeLease(
    workspaceId: string,
    id: string,
    leaseId: string,
    at: number,
    event: NewTaskEvent,
  ): Promise<ExplorationTaskEntity | null> {
    return this.db.withTransaction(async (client) => {
      const result = await client.query<ExplorationTaskRow>(
        `UPDATE exploration_tasks
            SET acknowledged_at = $4, exploration_status = 'RUNNING', updated_at = $4
          WHERE workspace_id = $1
            AND id = $2
            AND lease_id = $3
            AND acknowledged_at IS NULL
            AND exploration_status = ANY($5::text[])
          RETURNING ${TASK_COLUMNS}`,
        [workspaceId, id, leaseId, at, ['INITIALIZING', 'RUNNING']],
      );

      const row = result.rows[0];
      if (!row) return null;

      await insertEvent(client, id, event);
      return toEntity(row);
    });
  }

  public async updateProgress(
    workspaceId: string,
    id: string,
    leaseId: string,
    progress: ExplorationTaskProgress,
    leaseExpiresAt: number,
    event: NewTaskEvent,
  ): Promise<ExplorationTaskEntity | null> {
    return this.db.withTransaction(async (client) => {
      const result = await client.query<ExplorationTaskRow>(
        `UPDATE exploration_tasks
            SET progress = $4, lease_expires_at = $5, updated_at = $6
          WHERE workspace_id = $1
            AND id = $2
            AND lease_id = $3
            AND exploration_status = ANY($7::text[])
          RETURNING ${TASK_COLUMNS}`,
        [
          workspaceId,
          id,
          leaseId,
          JSON.stringify(progress),
          leaseExpiresAt,
          event.createdAt,
          [...ACTIVE_EXPLORATION_STATUSES],
        ],
      );

      const row = result.rows[0];
      if (!row) return null;

      await insertEvent(client, id, event);
      return toEntity(row);
    });
  }

  public async findPendingAssignments(
    agentId: string,
    now: number,
    limit: number,
  ): Promise<readonly ExplorationTaskEntity[]> {
    const result = await this.db.query<ExplorationTaskRow>(
      `SELECT ${TASK_COLUMNS}
         FROM exploration_tasks
        WHERE assigned_agent_id = $1
          AND lease_id IS NOT NULL
          AND acknowledged_at IS NULL
          AND lease_expires_at > $2
          AND exploration_status = ANY($3::text[])
        ORDER BY lease_expires_at ASC
        LIMIT $4`,
      [agentId, now, [...ACTIVE_EXPLORATION_STATUSES], limit],
    );
    return result.rows.map(toEntity);
  }

  public async appendCheckpoint(
    input: AppendCheckpointInput,
  ): Promise<AppendCheckpointResult | null> {
    return this.db.withTransaction(async (client) => {
      // Lock the task row so concurrent checkpoint writers get distinct
      // sequence numbers instead of colliding on the unique constraint.
      const current = await client.query<ExplorationTaskRow>(
        `SELECT ${TASK_COLUMNS}
           FROM exploration_tasks
          WHERE workspace_id = $1 AND id = $2
          FOR UPDATE`,
        [input.workspaceId, input.taskId],
      );

      const currentRow = current.rows[0];
      if (!currentRow) return null;

      const task = toEntity(currentRow);
      if (!CHECKPOINTABLE_EXPLORATION_STATUSES.includes(task.explorationStatus)) return null;
      if (task.leaseId !== null && task.leaseId !== (input.leaseId ?? null)) return null;

      const sequenceResult = await client.query<{ next: string }>(
        `SELECT COALESCE(MAX(sequence), 0) + 1 AS next
           FROM exploration_task_checkpoints
          WHERE task_id = $1`,
        [input.taskId],
      );
      const sequence = Number(sequenceResult.rows[0]?.next ?? '1');

      const inserted = await client.query<ExplorationTaskCheckpointRow>(
        `INSERT INTO exploration_task_checkpoints
           (id, task_id, sequence, label, state, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING ${CHECKPOINT_COLUMNS}`,
        [
          input.id,
          input.taskId,
          sequence,
          input.label,
          JSON.stringify(input.state),
          input.at,
        ],
      );

      const updated = await client.query<ExplorationTaskRow>(
        `UPDATE exploration_tasks
            SET last_checkpoint_at = $3, updated_at = $3
          WHERE workspace_id = $1 AND id = $2
          RETURNING ${TASK_COLUMNS}`,
        [input.workspaceId, input.taskId, input.at],
      );

      await insertEvent(client, input.taskId, {
        type: 'CHECKPOINT_RECORDED',
        fromStatus: null,
        toStatus: null,
        actorUserId: input.actorUserId ?? null,
        actorAgentId: input.actorAgentId ?? null,
        metadata: { label: input.label, sequence },
        createdAt: input.at,
      });

      const checkpointRow = inserted.rows[0];
      const updatedRow = updated.rows[0];
      if (!checkpointRow || !updatedRow) {
        throw new Error('Checkpoint insert returned no row.');
      }

      return { task: toEntity(updatedRow), checkpoint: toCheckpoint(checkpointRow) };
    });
  }

  public async listEvents(
    workspaceId: string,
    taskId: string,
    limit: number,
  ): Promise<readonly ExplorationTaskEvent[]> {
    const result = await this.db.query<ExplorationTaskEventRow>(
      `SELECT ${EVENT_COLUMNS.split(',')
        .map((column) => `e.${column.trim()}`)
        .join(', ')}
         FROM exploration_task_events e
         JOIN exploration_tasks t ON t.id = e.task_id
        WHERE t.workspace_id = $1 AND e.task_id = $2
        ORDER BY e.sequence DESC
        LIMIT $3`,
      [workspaceId, taskId, limit],
    );
    return result.rows.map(toEvent);
  }

  public async listCheckpoints(
    workspaceId: string,
    taskId: string,
    limit: number,
  ): Promise<readonly ExplorationTaskCheckpoint[]> {
    const result = await this.db.query<ExplorationTaskCheckpointRow>(
      `SELECT ${CHECKPOINT_COLUMNS.split(',')
        .map((column) => `c.${column.trim()}`)
        .join(', ')}
         FROM exploration_task_checkpoints c
         JOIN exploration_tasks t ON t.id = c.task_id
        WHERE t.workspace_id = $1 AND c.task_id = $2
        ORDER BY c.sequence DESC
        LIMIT $3`,
      [workspaceId, taskId, limit],
    );
    return result.rows.map(toCheckpoint);
  }

  public async appendPages(input: AppendPagesInput): Promise<number> {
    const { workspaceId, taskId, agentId, pages } = input;
    if (pages.length === 0) return 0;

    // One statement per page: results arrive one at a time from the crawl. The
    // EXISTS clause makes the task row the authority for the workspace, the
    // current agent, the current attempt and an active status, so a record from
    // a superseded execution stores nothing even when Kafka delivers it late.
    // The upsert lets a retried run supersede a page it observed before.
    let written = 0;
    for (const page of pages) {
      const result = await this.db.query(
        `INSERT INTO exploration_task_pages
           (task_id, workspace_id, sequence, url, depth, http_status, title, fingerprint,
            duplicate_of, links_found, transactions, duration_ms, auth_required, error,
            observed_at)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15
          WHERE EXISTS (
            SELECT 1 FROM exploration_tasks t
             WHERE t.id = $1
               AND t.workspace_id = $2
               AND t.assigned_agent_id = $16
               AND t.attempts = $17
               AND t.exploration_status = ANY($18::text[])
          )
         ON CONFLICT (task_id, url) DO UPDATE
            SET sequence     = EXCLUDED.sequence,
                depth        = EXCLUDED.depth,
                http_status  = EXCLUDED.http_status,
                title        = EXCLUDED.title,
                fingerprint  = EXCLUDED.fingerprint,
                duplicate_of = EXCLUDED.duplicate_of,
                links_found  = EXCLUDED.links_found,
                transactions = EXCLUDED.transactions,
                duration_ms  = EXCLUDED.duration_ms,
                auth_required = EXCLUDED.auth_required,
                error        = EXCLUDED.error,
                observed_at  = EXCLUDED.observed_at,
                received_at  = (extract(epoch FROM now()) * 1000)::bigint
          -- A redelivered record writing identical values is a no-op, so the
          -- caller can tell a duplicate from a genuinely updated observation.
          WHERE ROW(
                  exploration_task_pages.sequence,
                  exploration_task_pages.depth,
                  exploration_task_pages.http_status,
                  exploration_task_pages.title,
                  exploration_task_pages.fingerprint,
                  exploration_task_pages.duplicate_of,
                  exploration_task_pages.links_found,
                  exploration_task_pages.transactions,
                  exploration_task_pages.duration_ms,
                  exploration_task_pages.auth_required,
                  exploration_task_pages.error,
                  exploration_task_pages.observed_at
                ) IS DISTINCT FROM ROW(
                  EXCLUDED.sequence,
                  EXCLUDED.depth,
                  EXCLUDED.http_status,
                  EXCLUDED.title,
                  EXCLUDED.fingerprint,
                  EXCLUDED.duplicate_of,
                  EXCLUDED.links_found,
                  EXCLUDED.transactions,
                  EXCLUDED.duration_ms,
                  EXCLUDED.auth_required,
                  EXCLUDED.error,
                  EXCLUDED.observed_at
                )`,
        [
          taskId,
          workspaceId,
          page.sequence,
          page.url,
          page.depth,
          page.httpStatus,
          page.title,
          page.fingerprint,
          page.duplicateOf,
          page.linksFound,
          page.transactions,
          page.durationMs,
          page.authRequired,
          page.error,
          page.observedAt,
          agentId,
          page.attempt,
          [...ACTIVE_EXPLORATION_STATUSES],
        ],
      );
      written += result.rowCount ?? 0;
    }
    return written;
  }

  public async listPages(
    workspaceId: string,
    taskId: string,
    limit: number,
  ): Promise<readonly ExplorationTaskPage[]> {
    const result = await this.db.query<ExplorationTaskPageRow>(
      `SELECT task_id, workspace_id, sequence, url, depth, http_status, title, fingerprint,
              duplicate_of, links_found, transactions, duration_ms, auth_required, error,
              observed_at, received_at
         FROM exploration_task_pages
        WHERE workspace_id = $1 AND task_id = $2
        ORDER BY sequence ASC
        LIMIT $3`,
      [workspaceId, taskId, limit],
    );
    return result.rows.map(toPage);
  }

  public async findReport(
    workspaceId: string,
    taskId: string,
    attempt?: number,
  ): Promise<ExplorationTaskReport | null> {
    // The workspace predicate lives on the report row itself (denormalized at
    // insert time), so a caller from one workspace cannot read another's report
    // even if it guesses the task id.
    const result =
      attempt === undefined
        ? await this.db.query<ExplorationTaskReportRow>(
            `SELECT ${REPORT_COLUMNS}
               FROM exploration_task_reports
              WHERE workspace_id = $1 AND task_id = $2
              ORDER BY attempt DESC
              LIMIT 1`,
            [workspaceId, taskId],
          )
        : await this.db.query<ExplorationTaskReportRow>(
            `SELECT ${REPORT_COLUMNS}
               FROM exploration_task_reports
              WHERE workspace_id = $1 AND task_id = $2 AND attempt = $3`,
            [workspaceId, taskId, attempt],
          );

    const row = result.rows[0];
    return row ? toStoredReport(row) : null;
  }

  public async findOpenApi(
    workspaceId: string,
    taskId: string,
    attempt?: number,
  ): Promise<StoredTaskOpenApi | null> {
    const result =
      attempt === undefined
        ? await this.db.query<ExplorationTaskOpenApiRow>(
            `SELECT ${OPENAPI_COLUMNS}
               FROM exploration_task_openapi_specs
              WHERE workspace_id = $1 AND task_id = $2
              ORDER BY attempt DESC
              LIMIT 1`,
            [workspaceId, taskId],
          )
        : await this.db.query<ExplorationTaskOpenApiRow>(
            `SELECT ${OPENAPI_COLUMNS}
               FROM exploration_task_openapi_specs
              WHERE workspace_id = $1 AND task_id = $2 AND attempt = $3`,
            [workspaceId, taskId, attempt],
          );

    const row = result.rows[0];
    return row ? toStoredOpenApi(row) : null;
  }

  public async findExpiredLeases(
    now: number,
    limit: number,
  ): Promise<readonly ExplorationTaskEntity[]> {
    const result = await this.db.query<ExplorationTaskRow>(
      `SELECT ${TASK_COLUMNS}
         FROM exploration_tasks
        WHERE lease_expires_at IS NOT NULL
          AND lease_expires_at <= $1
          AND exploration_status = ANY($2::text[])
        ORDER BY lease_expires_at ASC
        LIMIT $3`,
      [now, [...ACTIVE_EXPLORATION_STATUSES], limit],
    );
    return result.rows.map(toEntity);
  }

  public async clear(): Promise<void> {
    // Events and checkpoints cascade.
    await this.db.query('DELETE FROM exploration_tasks');
  }
}
