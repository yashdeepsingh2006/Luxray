import type { ExplorationTaskStatus, TaskProcessingStatus } from '@luxray/shared';
import {
  ACTIVE_EXPLORATION_STATUSES,
  canTransitionExploration,
  canTransitionProcessing,
  EXPLORATION_STATUSES,
  EXPLORATION_TRANSITIONS,
  PROCESSING_STATUSES,
  PROCESSING_TRANSITIONS,
  REPORTABLE_EXPLORATION_STATUSES,
  TERMINAL_EXPLORATION_STATUSES,
} from '../domain/task-status';

describe('exploration task state machine', () => {
  it('defines an entry for every status and only known targets', () => {
    const statuses = Object.keys(EXPLORATION_TRANSITIONS) as ExplorationTaskStatus[];
    expect(statuses.sort()).toEqual([...EXPLORATION_STATUSES].sort());

    for (const from of statuses) {
      for (const to of EXPLORATION_TRANSITIONS[from]) {
        expect(EXPLORATION_STATUSES).toContain(to);
      }
    }
  });

  it('never permits a self-transition', () => {
    for (const status of EXPLORATION_STATUSES) {
      expect(canTransitionExploration(status, status)).toBe(false);
    }
  });

  it('holds terminal states except for the explicit retry edge', () => {
    expect(canTransitionExploration('COMPLETED', 'QUEUED')).toBe(false);
    expect(canTransitionExploration('CANCELLED', 'QUEUED')).toBe(false);
    expect(canTransitionExploration('FAILED', 'QUEUED')).toBe(true);
    expect(EXPLORATION_TRANSITIONS.FAILED).toEqual(['QUEUED']);

    for (const status of TERMINAL_EXPLORATION_STATUSES) {
      expect(EXPLORATION_TRANSITIONS[status]).toEqual([]);
    }
  });

  it('routes every active status back to the queue or a terminal state', () => {
    for (const status of ACTIVE_EXPLORATION_STATUSES) {
      expect(canTransitionExploration(status, 'FAILED')).toBe(true);
      expect(canTransitionExploration(status, 'CANCELLED')).toBe(true);
    }
    expect(canTransitionExploration('RUNNING', 'COMPLETED')).toBe(true);
    expect(canTransitionExploration('INITIALIZING', 'COMPLETED')).toBe(false);
  });

  it('only lets paused tasks resume through the queue', () => {
    expect(EXPLORATION_TRANSITIONS.PAUSED).toEqual(['QUEUED', 'CANCELLED']);
  });

  it('accepts only execution-progress statuses from an agent', () => {
    expect([...REPORTABLE_EXPLORATION_STATUSES]).toEqual([
      'RUNNING',
      'WAITING_FOR_AUTHENTICATION',
      'COMPLETED',
      'FAILED',
    ]);
    for (const control of ['QUEUED', 'PAUSED', 'CANCELLED'] as const) {
      expect(REPORTABLE_EXPLORATION_STATUSES as readonly string[]).not.toContain(control);
    }
  });
});

describe('processing state machine', () => {
  it('defines an entry for every status and only known targets', () => {
    const statuses = Object.keys(PROCESSING_TRANSITIONS) as TaskProcessingStatus[];
    expect(statuses.sort()).toEqual([...PROCESSING_STATUSES].sort());

    for (const from of statuses) {
      for (const to of PROCESSING_TRANSITIONS[from]) {
        expect(PROCESSING_STATUSES).toContain(to);
      }
    }
  });

  it('keeps processing independent of exploration status', () => {
    // The whole point of the split: a failed pipeline run can be retried
    // without touching the (already completed) exploration.
    expect(canTransitionProcessing('FAILED', 'QUEUED')).toBe(true);
    expect(canTransitionProcessing('COMPLETED', 'QUEUED')).toBe(false);

    for (const status of PROCESSING_STATUSES) {
      expect(canTransitionProcessing(status, status)).toBe(false);
    }
  });
});
