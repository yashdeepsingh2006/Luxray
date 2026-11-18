import type {
  ExplorationJobType,
  ExplorationTask,
  ExplorationTaskProgress,
  ExplorationTaskScope,
  ExplorationTaskStatus,
  TaskProcessingStatus,
} from '@luxray/shared';

export interface ExplorationTaskEntityProps {
  readonly id: string;
  readonly workspaceId: string;
  readonly createdByUserId: string | null;
  readonly createdByAgentId?: string | null;
  readonly name: string;
  readonly startUrl: string;
  readonly jobType?: ExplorationJobType;
  readonly scope: ExplorationTaskScope;
  readonly explorationStatus: ExplorationTaskStatus;
  readonly processingStatus: TaskProcessingStatus;
  readonly assignedAgentId?: string | null;
  readonly leaseId?: string | null;
  readonly leaseExpiresAt?: number | null;
  readonly acknowledgedAt?: number | null;
  readonly progress?: ExplorationTaskProgress | null;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly lastError?: string | null;
  readonly idempotencyKey?: string | null;
  /** Internal: detects an idempotency key reused with a different payload. */
  readonly requestFingerprint?: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly startedAt?: number | null;
  readonly completedAt?: number | null;
  readonly pausedAt?: number | null;
  readonly cancelledAt?: number | null;
  readonly lastCheckpointAt?: number | null;
}

/**
 * Durable exploration task. The class is intentionally a thin record: the
 * invariants that matter for concurrency live in SQL conditions and in the
 * lifecycle tables, not in mutable object behaviour that a second replica
 * cannot observe.
 */
export class ExplorationTaskEntity {
  public readonly id: string;
  public readonly workspaceId: string;
  public readonly createdByUserId: string | null;
  public readonly createdByAgentId: string | null;
  public readonly name: string;
  public readonly startUrl: string;
  public readonly jobType: ExplorationJobType;
  public readonly scope: ExplorationTaskScope;
  public explorationStatus: ExplorationTaskStatus;
  public processingStatus: TaskProcessingStatus;
  public assignedAgentId: string | null;
  public leaseId: string | null;
  public leaseExpiresAt: number | null;
  public acknowledgedAt: number | null;
  public progress: ExplorationTaskProgress | null;
  public attempts: number;
  public readonly maxAttempts: number;
  public lastError: string | null;
  public readonly idempotencyKey: string | null;
  public readonly requestFingerprint: string | null;
  public readonly createdAt: number;
  public updatedAt: number;
  public startedAt: number | null;
  public completedAt: number | null;
  public pausedAt: number | null;
  public cancelledAt: number | null;
  public lastCheckpointAt: number | null;

  constructor(props: ExplorationTaskEntityProps) {
    this.id = props.id;
    this.workspaceId = props.workspaceId;
    this.createdByUserId = props.createdByUserId;
    this.createdByAgentId = props.createdByAgentId ?? null;
    this.name = props.name;
    this.startUrl = props.startUrl;
    this.jobType = props.jobType ?? 'EXPLORATION';
    this.scope = props.scope;
    this.explorationStatus = props.explorationStatus;
    this.processingStatus = props.processingStatus;
    this.assignedAgentId = props.assignedAgentId ?? null;
    this.leaseId = props.leaseId ?? null;
    this.leaseExpiresAt = props.leaseExpiresAt ?? null;
    this.acknowledgedAt = props.acknowledgedAt ?? null;
    this.progress = props.progress ?? null;
    this.attempts = props.attempts;
    this.maxAttempts = props.maxAttempts;
    this.lastError = props.lastError ?? null;
    this.idempotencyKey = props.idempotencyKey ?? null;
    this.requestFingerprint = props.requestFingerprint ?? null;
    this.createdAt = props.createdAt;
    this.updatedAt = props.updatedAt;
    this.startedAt = props.startedAt ?? null;
    this.completedAt = props.completedAt ?? null;
    this.pausedAt = props.pausedAt ?? null;
    this.cancelledAt = props.cancelledAt ?? null;
    this.lastCheckpointAt = props.lastCheckpointAt ?? null;
  }

  public isLeaseExpired(now: number): boolean {
    return this.leaseExpiresAt !== null && this.leaseExpiresAt <= now;
  }

  public toDto(): ExplorationTask {
    return {
      id: this.id,
      workspaceId: this.workspaceId,
      createdByUserId: this.createdByUserId,
      createdByAgentId: this.createdByAgentId,
      name: this.name,
      startUrl: this.startUrl,
      jobType: this.jobType,
      scope: this.scope,
      explorationStatus: this.explorationStatus,
      processingStatus: this.processingStatus,
      assignedAgentId: this.assignedAgentId,
      leaseId: this.leaseId,
      leaseExpiresAt: this.leaseExpiresAt,
      acknowledgedAt: this.acknowledgedAt,
      progress: this.progress,
      attempts: this.attempts,
      maxAttempts: this.maxAttempts,
      lastError: this.lastError,
      idempotencyKey: this.idempotencyKey,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      startedAt: this.startedAt,
      completedAt: this.completedAt,
      pausedAt: this.pausedAt,
      cancelledAt: this.cancelledAt,
      lastCheckpointAt: this.lastCheckpointAt,
    };
  }
}
