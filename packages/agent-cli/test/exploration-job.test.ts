import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ExplorationTask } from '@luxray/shared';
import type {
  ExplorationOutcome,
  ExplorationRequest,
  ExplorationWorker,
  PageObservation,
} from '@luxray/exploration-worker';
import { createExplorationRunner, digestPages } from '../dist/execution/exploration-job.js';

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
    processingStatus: 'NOT_STARTED',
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
        transactions: [],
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
    assert.equal(requests[0]?.auth?.credentials?.username, 'ada');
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

    assert.equal(requests[0]?.auth?.credentials?.username, 'ada');
  });

  it('stays an anonymous crawl when no sign-in was collected', async () => {
    const { worker, requests } = fakeWorker();
    const runner = createExplorationRunner(worker, { artifactRoot: 'C:/runs' });

    await runner(execution(), task('task_mine'));

    assert.equal(requests[0]?.auth, undefined);
    assert.equal(requests[0]?.storageStatePath, undefined);
  });

  it('forwards auth keys and never invents a form sign-in', async () => {
    const { worker, requests } = fakeWorker();
    const runner = createExplorationRunner(worker, {
      artifactRoot: 'C:/runs',
      auth: {
        headers: { Authorization: 'Bearer token-value' },
        cookies: [{ name: 'session', value: 'cookie-value' }],
      },
    });

    await runner(execution(), task('task_mine'));

    assert.equal(requests[0]?.auth?.credentials, undefined);
    assert.deepEqual(requests[0]?.auth, {
      headers: { Authorization: 'Bearer token-value' },
      cookies: [{ name: 'session', value: 'cookie-value' }],
      loginUrl: undefined,
      submitTimeoutMs: undefined,
      manualAssist: undefined,
    });
  });

  it('does not hand auth keys to a task the predicate rejects', async () => {
    const { worker, requests } = fakeWorker();
    const runner = createExplorationRunner(worker, {
      artifactRoot: 'C:/runs',
      auth: {
        headers: { Authorization: 'Bearer token-value' },
        appliesTo: (taskId) => taskId === 'task_mine',
      },
    });

    await runner(execution(), task('task_stale'));

    assert.equal(requests[0]?.auth, undefined);
  });

  it('maps each observation to the task stream record, including the wall flag', async () => {
    const { worker } = fakeWorker();
    const observed: Array<{ taskId: string; sequence: number; url: string; authRequired: boolean }> =
      [];
    const runner = createExplorationRunner(worker, {
      artifactRoot: 'C:/runs',
      onPage: (page) =>
        observed.push({
          taskId: page.taskId,
          sequence: page.sequence,
          url: page.url,
          authRequired: page.authRequired,
        }),
    });

    const original = worker.explore;
    worker.explore = async (request: ExplorationRequest): Promise<ExplorationOutcome> => {
      const page: PageObservation = {
        url: 'https://site.invalid/private',
        requestedUrl: 'https://site.invalid/private',
        depth: 1,
        httpStatus: 200,
        title: 'Sign in',
        fingerprint: 'sha256:abc',
        duplicateOf: null,
        linksFound: 2,
        linksQueued: 0,
        transactions: 3,
        durationMs: 40,
        observedAt: 5,
        error: null,
        authRequired: true,
      };
      request.onPage?.(page, 1);
      return original(request);
    };

    const result = await runner(execution(), task('task_mine'));

    assert.deepEqual(observed, [
      {
        taskId: 'task_mine',
        sequence: 1,
        url: 'https://site.invalid/private',
        authRequired: true,
      },
    ]);

    // The report is metadata only: the page itself stays on the stream.
    assert.equal(result.report.taskId, 'task_mine');
    assert.equal(result.report.attempt, 1);
    assert.equal(result.report.startUrl, 'https://site.invalid/');
    assert.equal(result.report.pageCount, 1);
    assert.equal(result.report.totals.authRequiredPages, 1);
    assert.equal(result.report.totals.pagesVisited, 1);
    assert.equal(result.report.pageDigest, digestPages([{ sequence: 1, url: 'https://site.invalid/private' }]));
    assert.match(result.report.artifactDir ?? '', /task_mine$/);
  });

  it('digests the deduplicated page set the control plane actually stores', async () => {
    const { worker } = fakeWorker();
    const runner = createExplorationRunner(worker, { artifactRoot: 'C:/runs' });

    const original = worker.explore;
    worker.explore = async (request: ExplorationRequest): Promise<ExplorationOutcome> => {
      const base: PageObservation = {
        url: 'https://site.invalid/a',
        requestedUrl: 'https://site.invalid/a',
        depth: 0,
        httpStatus: 200,
        title: 'A',
        fingerprint: 'sha256:a',
        duplicateOf: null,
        linksFound: 1,
        linksQueued: 0,
        transactions: 0,
        durationMs: 5,
        observedAt: 1,
        error: null,
        authRequired: false,
      };
      request.onPage?.(base, 1);
      request.onPage?.({ ...base, observedAt: 2, title: 'A (revisited)' }, 2);
      request.onPage?.({ ...base, url: 'https://site.invalid/b' }, 3);
      return original(request);
    };

    const { report } = await runner(execution(), task('task_mine'));

    // One row per URL: the later observation of `/a` supersedes the first,
    // matching the server's `(task_id, url)` upsert.
    assert.equal(report.pageCount, 2);
    assert.equal(
      report.pageDigest,
      digestPages([
        { sequence: 2, url: 'https://site.invalid/a' },
        { sequence: 3, url: 'https://site.invalid/b' },
      ]),
    );
  });

  it('builds the report even when no caller subscribed to page events', async () => {
    const { worker } = fakeWorker();
    const runner = createExplorationRunner(worker, { artifactRoot: 'C:/runs' });

    const original = worker.explore;
    worker.explore = async (request: ExplorationRequest): Promise<ExplorationOutcome> => {
      request.onPage?.(
        {
          url: 'https://site.invalid/only',
          requestedUrl: 'https://site.invalid/only',
          depth: 0,
          httpStatus: 200,
          title: 'Only',
          fingerprint: 'sha256:only',
          duplicateOf: null,
          linksFound: 0,
          linksQueued: 0,
          transactions: 0,
          durationMs: 1,
          observedAt: 1,
          error: null,
          authRequired: false,
        },
        1,
      );
      return original(request);
    };

    const { report } = await runner(execution(), task('task_mine'));

    assert.equal(report.pageCount, 1);
    assert.equal(report.pageDigest, digestPages([{ sequence: 1, url: 'https://site.invalid/only' }]));
  });
});
