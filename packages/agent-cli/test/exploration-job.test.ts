import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ExplorationTask } from '@luxray/shared';
import type {
  ExplorationOutcome,
  ExplorationRequest,
  ExplorationWorker,
} from '@luxray/exploration-worker';
import { createExplorationRunner } from '../dist/execution/exploration-job.js';

/**
 * The runner is the boundary where the operator's site credentials meet the
 * task stream. It has to apply them to the task this terminal created and to
 * nothing else: the same agent also receives unrelated queued tasks, and those
 * must never inherit a password.
 */

const NOW = Date.now();

function task(id: string): ExplorationTask {
  return {
    id,
    workspaceId: 'ws_1',
    createdByUserId: null,
    createdByAgentId: 'agent_1',
    name: 'Explore',
    startUrl: 'https://site.invalid/',
    jobType: 'EXPLORATION',
    scope: { allowedDomains: ['site.invalid'], maxPages: 3, maxDepth: 1 },
    explorationStatus: 'RUNNING',
    processingStatus: 'IN_PROGRESS',
    assignedAgentId: 'agent_1',
    leaseId: 'lease_1',
    leaseExpiresAt: NOW + 60_000,
    acknowledgedAt: NOW,
    progress: null,
    attempts: 1,
    maxAttempts: 3,
    lastError: null,
    idempotencyKey: null,
    createdAt: NOW,
    updatedAt: NOW,
    startedAt: NOW,
    completedAt: null,
    pausedAt: null,
    cancelledAt: null,
    lastCheckpointAt: null,
  };
}

function execution(): {
  signal: AbortSignal;
  reportProgress: () => void;
  checkpoint: () => void;
  sleep: () => Promise<void>;
} {
  return {
    signal: new AbortController().signal,
    reportProgress: () => {},
    checkpoint: () => {},
    sleep: async () => {},
  };
}

function fakeWorker(): { worker: ExplorationWorker; requests: ExplorationRequest[] } {
  const requests: ExplorationRequest[] = [];
  const worker = {
    explore: async (request: ExplorationRequest): Promise<ExplorationOutcome> => {
      requests.push(request);
      return {
        run: {
          summary: {
            startUrl: request.startUrl,
            startedAt: 1,
            finishedAt: 2,
            durationMs: 1,
            pagesVisited: 1,
            pagesFailed: 0,
            duplicatePages: 0,
            transactionsCaptured: 0,
            linksDiscovered: 0,
            frontierRemaining: 0,
            limits: {
              maxPages: 1,
              maxDepth: 1,
              pageTimeoutMs: 1_000,
              settleTimeoutMs: 0,
              maxDurationMs: 1_000,
              checkpointEveryPages: 1,
            },
            artifactDir: request.artifactDir,
            truncatedByLimit: false,
            authentication: null,
          },
          pages: [],
          scope: request.scope,
        },
        paths: {
          dir: request.artifactDir,
          runFile: `${request.artifactDir}/run.json`,
          pagesFile: `${request.artifactDir}/pages.json`,
          transactionsFile: `${request.artifactDir}/transactions.json`,
        },
        transactionsCaptured: 0,
      };
    },
  } as unknown as ExplorationWorker;
  return { worker, requests };
}

describe('exploration runner sign-in binding', () => {
  it('gives the credentials only to the task the predicate accepts', async () => {
    const { worker, requests } = fakeWorker();
    const runner = createExplorationRunner(worker, {
      artifactRoot: 'C:/runs',
      auth: {
        credentials: { username: 'ada', password: 'secret-value' },
        loginUrl: 'https://site.invalid/login',
        appliesTo: (taskId) => taskId === 'task_mine',
      },
    });

    await runner(execution(), task('task_mine'));
    await runner(execution(), task('task_stale'));

    assert.equal(requests.length, 2);
    assert.equal(requests[0]?.auth?.credentials.username, 'ada');
    assert.equal(requests[0]?.auth?.loginUrl, 'https://site.invalid/login');
    assert.equal(requests[1]?.auth, undefined);
  });

  it('does not hand a saved session to an unrelated task either', async () => {
    const { worker, requests } = fakeWorker();
    const runner = createExplorationRunner(worker, {
      artifactRoot: 'C:/runs',
      auth: {
        storageStatePath: 'C:/sessions/site.json',
        saveStorageStatePath: 'C:/sessions/site.json',
        appliesTo: (taskId) => taskId === 'task_mine',
      },
    });

    await runner(execution(), task('task_mine'));
    await runner(execution(), task('task_stale'));

    assert.equal(requests[0]?.storageStatePath, 'C:/sessions/site.json');
    assert.equal(requests[0]?.saveStorageStatePath, 'C:/sessions/site.json');
    assert.equal(requests[1]?.storageStatePath, undefined);
    assert.equal(requests[1]?.saveStorageStatePath, undefined);
  });

  it('waits for the task id when the offer beats the task-creation response', async () => {
    const { worker, requests } = fakeWorker();
    let settle: (taskId: string) => void = () => {};
    const target = new Promise<string>((resolve) => {
      settle = resolve;
    });
    const runner = createExplorationRunner(worker, {
      artifactRoot: 'C:/runs',
      auth: {
        credentials: { username: 'ada', password: 'secret-value' },
        loginUrl: 'https://site.invalid/login',
        appliesTo: async (taskId) => taskId === (await target),
      },
    });

    const run = runner(execution(), task('task_mine'));
    // The regression: the job is already running while the CLI is still
    // waiting for the create-task response that carries the id.
    setTimeout(() => settle('task_mine'), 10);
    await run;

    assert.equal(requests[0]?.auth?.credentials.username, 'ada');
  });

  it('stays an anonymous crawl when no sign-in was collected', async () => {
    const { worker, requests } = fakeWorker();
    const runner = createExplorationRunner(worker, { artifactRoot: 'C:/runs' });

    await runner(execution(), task('task_mine'));

    assert.equal(requests[0]?.auth, undefined);
    assert.equal(requests[0]?.storageStatePath, undefined);
  });
});
