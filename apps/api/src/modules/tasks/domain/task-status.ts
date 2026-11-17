import type { ExplorationTaskStatus, TaskProcessingStatus } from '@luxray/shared';

/**
 * Explicit lifecycle graph. Everything else in the module — the service, the
 * SQL adapters, the tests — derives its rules from these tables so a state can
 * only reach a state that was deliberately declared reachable.
 *
 * Terminal states have no outgoing edge, with one deliberate exception:
 * FAILED → QUEUED models retries. Attempt limits are enforced by the service
 * because they depend on the task's retry budget, not on the graph.
 */
export const EXPLORATION_STATUSES: readonly ExplorationTaskStatus[] = [
  'QUEUED',
  'INITIALIZING',
  'RUNNING',
  'WAITING_FOR_AUTHENTICATION',
  'PAUSED',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
];

export const EXPLORATION_TRANSITIONS: Readonly<
  Record<ExplorationTaskStatus, readonly ExplorationTaskStatus[]>
> = Object.freeze({
  QUEUED: ['INITIALIZING', 'PAUSED', 'CANCELLED'],
  INITIALIZING: ['RUNNING', 'WAITING_FOR_AUTHENTICATION', 'PAUSED', 'FAILED', 'CANCELLED'],
  RUNNING: ['WAITING_FOR_AUTHENTICATION', 'PAUSED', 'COMPLETED', 'FAILED', 'CANCELLED'],
  WAITING_FOR_AUTHENTICATION: ['RUNNING', 'PAUSED', 'FAILED', 'CANCELLED'],
  PAUSED: ['QUEUED', 'CANCELLED'],
  COMPLETED: [],
  FAILED: ['QUEUED'],
  CANCELLED: [],
});

export const TERMINAL_EXPLORATION_STATUSES: readonly ExplorationTaskStatus[] = [
  'COMPLETED',
  'CANCELLED',
];

/** States in which a task holds an execution lease and an agent is working. */
export const ACTIVE_EXPLORATION_STATUSES: readonly ExplorationTaskStatus[] = [
  'INITIALIZING',
  'RUNNING',
  'WAITING_FOR_AUTHENTICATION',
];

/**
 * Statuses an execution agent may report. Control-plane targets (QUEUED,
 * PAUSED, CANCELLED) have dedicated actions, so they are not accepted here.
 */
export const REPORTABLE_EXPLORATION_STATUSES = [
  'RUNNING',
  'WAITING_FOR_AUTHENTICATION',
  'COMPLETED',
  'FAILED',
] as const;

/**
 * States in which a checkpoint may still be written. PAUSED is included so an
 * operator can snapshot the last known frontier before the task is resumed.
 */
export const CHECKPOINTABLE_EXPLORATION_STATUSES: readonly ExplorationTaskStatus[] = [
  'INITIALIZING',
  'RUNNING',
  'WAITING_FOR_AUTHENTICATION',
  'PAUSED',
];

export const PROCESSING_STATUSES: readonly TaskProcessingStatus[] = [
  'NOT_STARTED',
  'QUEUED',
  'PROCESSING',
  'COMPLETED',
  'FAILED',
];

export const PROCESSING_TRANSITIONS: Readonly<
  Record<TaskProcessingStatus, readonly TaskProcessingStatus[]>
> = Object.freeze({
  NOT_STARTED: ['QUEUED'],
  QUEUED: ['PROCESSING', 'FAILED'],
  PROCESSING: ['COMPLETED', 'FAILED'],
  COMPLETED: [],
  FAILED: ['QUEUED'],
});

export function isExplorationTaskStatus(value: unknown): value is ExplorationTaskStatus {
  return (
    typeof value === 'string' &&
    (EXPLORATION_STATUSES as readonly string[]).includes(value)
  );
}

export function isTaskProcessingStatus(value: unknown): value is TaskProcessingStatus {
  return (
    typeof value === 'string' && (PROCESSING_STATUSES as readonly string[]).includes(value)
  );
}

export function canTransitionExploration(
  from: ExplorationTaskStatus,
  to: ExplorationTaskStatus,
): boolean {
  return EXPLORATION_TRANSITIONS[from].includes(to);
}

export function canTransitionProcessing(
  from: TaskProcessingStatus,
  to: TaskProcessingStatus,
): boolean {
  return PROCESSING_TRANSITIONS[from].includes(to);
}

/** States whose records may still change. Used to reject terminal mutations. */
export function isTerminalExplorationStatus(status: ExplorationTaskStatus): boolean {
  return TERMINAL_EXPLORATION_STATUSES.includes(status);
}
