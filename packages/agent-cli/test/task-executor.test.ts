import { test, describe } from 'node:test';
import * as assert from 'node:assert/strict';
import type {
  AgentTaskCancelMessage,
  AgentTaskClientMessage,
  AgentTaskNackMessage,
  AgentTaskOfferMessage,
  ExplorationOpenApiSpec,
  ExplorationReport,
  ExplorationTask,
} from '@luxray/shared';
import {
  TaskExecutor,
  type JobFinishedInfo,
  type TaskExecutorOptions,
} from '../dist/execution/task-executor.js';

const AGENT_ID = 'agent_1';
const NOW = Date.now();

function makeTask(overrides: Partial<ExplorationTask> = {}): ExplorationTask {
  return {
    id: 'task_1',
    workspaceId: 'ws_1',
    createdByUserId: 'usr_1',
    createdByAgentId: null,
    name: 'Test task',
    startUrl: 'https://test-job.luxray.invalid/',
    jobType: 'TEST',
    scope: {},
    explorationStatus: 'INITIALIZING',
    processingStatus: 'NOT_STARTED',
    assignedAgentId: AGENT_ID,
    leaseId: 'lease_1',
    leaseExpiresAt: NOW + 60_000,
    acknowledgedAt: null,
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
    ...overrides,
  };
}

function makeOffer(overrides: Partial<AgentTaskOfferMessage> = {}): AgentTaskOfferMessage {
  const task = overrides.task ?? makeTask();
  return {
    type: 'task.offer',
    version: '1.0',
    agentId: AGENT_ID,
    task,
    leaseId: task.leaseId ?? 'lease_1',
    leaseExpiresAt: task.leaseExpiresAt ?? NOW + 60_000,
    attempt: task.attempts,
    timestamp: NOW,
    ...overrides,
  };
}

function buildExecutor(overrides: Partial<TaskExecutorOptions> = {}) {
  const sent: AgentTaskClientMessage[] = [];
  const executor = new TaskExecutor({
    agentId: AGENT_ID,
    send: (message) => {
      sent.push(message);
      return true;
    },
    progressIntervalMs: 0,
    testSteps: 3,
    testStepDelayMs: 1,
    maxJobDurationMs: 2_000,
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    ...overrides,
  });
  return { executor, sent };
}

function count(sent: AgentTaskClientMessage[], type: AgentTaskClientMessage['type']): number {
  return sent.filter((message) => message.type === type).length;
}

function messagesOfType<T extends AgentTaskClientMessage['type']>(
  sent: AgentTaskClientMessage[],
  type: T,
): Extract<AgentTaskClientMessage, { type: T }>[] {
  return sent.filter(
    (message): message is Extract<AgentTaskClientMessage, { type: T }> => message.type === type,
  );
}

function makeReport(task: ExplorationTask): ExplorationReport {
  return {
    version: 1,
    taskId: task.id,
    attempt: task.attempts,
    outcome: 'completed',
    startUrl: task.startUrl,
    startedAt: NOW,
    finishedAt: NOW + 1_000,
    durationMs: 1_000,
    truncatedByLimit: false,
    limits: {
      maxPages: 25,
      maxDepth: 2,
      pageTimeoutMs: 20_000,
      settleTimeoutMs: 3_000,
      maxDurationMs: 480_000,
      checkpointEveryPages: 5,
    },
    totals: {
      pagesVisited: 5,
      pagesFailed: 0,
      duplicatePages: 0,
      authRequiredPages: 0,
      transactionsCaptured: 17,
      linksDiscovered: 4,
      frontierRemaining: 0,
    },
    authentication: null,
    pageCount: 5,
    pageDigest: `sha256:${'a'.repeat(64)}`,
    artifactDir: '/tmp/run',
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for condition.');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('TaskExecutor', () => {
  test('acknowledges, reports progress, writes a checkpoint, and completes', async () => {
    const { executor, sent } = buildExecutor();

    executor.handleOffer(makeOffer());
    await waitFor(() => count(sent, 'task.complete') === 1);

    assert.equal(count(sent, 'task.ack'), 1);
    assert.ok(count(sent, 'task.progress') >= 2);
    assert.equal(count(sent, 'task.checkpoint'), 1);

    const checkpoint = messagesOfType(sent, 'task.checkpoint')[0];
    assert.ok(checkpoint);
    assert.equal(checkpoint.label, 'test-job-halfway');
    assert.equal(checkpoint.state.totalSteps, 3);

    const complete = messagesOfType(sent, 'task.complete')[0];
    assert.ok(complete);
    assert.equal(complete.summary?.steps, 3);
    assert.equal(complete.summary?.completedSteps, 3);
    // A TEST job has no exploration report to attach.
    assert.equal(complete.report, undefined);

    const percents = messagesOfType(sent, 'task.progress').map((message) => message.percent);
    assert.deepEqual(
      percents,
      [...percents].sort((a, b) => a - b),
      'progress must not regress',
    );

    assert.equal(executor.getRunningJobCount(), 0);
    await executor.shutdown();
  });

  test('throttled progress never regresses', async () => {
    const { executor, sent } = buildExecutor({
      testSteps: 20,
      testStepDelayMs: 15,
      progressIntervalMs: 60,
    });

    executor.handleOffer(makeOffer());
    await waitFor(() => count(sent, 'task.complete') === 1);
    await executor.shutdown();

    const percents = messagesOfType(sent, 'task.progress').map((message) => message.percent);
    assert.ok(percents.length >= 2, 'expected several throttled progress frames');
    for (let index = 1; index < percents.length; index++) {
      assert.ok(
        percents[index]! >= percents[index - 1]!,
        `progress regressed: ${percents.join(', ')}`,
      );
    }
  });

  test('acknowledges a duplicate offer but never runs the same lease twice', async () => {
    const { executor, sent } = buildExecutor({ testSteps: 6, testStepDelayMs: 5 });
    const offer = makeOffer();

    executor.handleOffer(offer);
    executor.handleOffer(offer);
    await waitFor(() => count(sent, 'task.complete') === 1);
    await executor.shutdown();

    assert.equal(count(sent, 'task.ack'), 2);
    assert.equal(count(sent, 'task.complete'), 1);
  });

  test('stops on cancel without reporting completion or failure', async () => {
    const { executor, sent } = buildExecutor({ testSteps: 200, testStepDelayMs: 5 });
    const offer = makeOffer();
    executor.handleOffer(offer);
    await waitFor(() => count(sent, 'task.ack') === 1);

    const cancel: AgentTaskCancelMessage = {
      type: 'task.cancel',
      version: '1.0',
      taskId: offer.task.id,
      leaseId: offer.leaseId,
      reason: 'cancelled',
      timestamp: NOW,
    };
    executor.handleCancel(cancel);

    await waitFor(() => executor.getRunningJobCount() === 0);
    await executor.shutdown();

    assert.equal(count(sent, 'task.complete'), 0);
    assert.equal(count(sent, 'task.fail'), 0);
  });

  test('aborts when the server fences the lease', async () => {
    const { executor, sent } = buildExecutor({ testSteps: 200, testStepDelayMs: 5 });
    const offer = makeOffer();
    executor.handleOffer(offer);
    await waitFor(() => count(sent, 'task.ack') === 1);

    const nack: AgentTaskNackMessage = {
      type: 'task.nack',
      version: '1.0',
      taskId: offer.task.id,
      leaseId: offer.leaseId,
      code: 'LEASE_CONFLICT',
      message: 'lease superseded',
      retryable: false,
      timestamp: NOW,
    };
    executor.handleNack(nack);

    await waitFor(() => executor.getRunningJobCount() === 0);
    await executor.shutdown();

    assert.equal(count(sent, 'task.complete'), 0);
    assert.equal(count(sent, 'task.fail'), 0);
  });

  test('fails a job that exceeds the local execution limit', async () => {
    const { executor, sent } = buildExecutor({
      testSteps: 200,
      testStepDelayMs: 5,
      maxJobDurationMs: 20,
    });

    executor.handleOffer(makeOffer());
    await waitFor(() => count(sent, 'task.fail') === 1);
    await executor.shutdown();

    const failure = messagesOfType(sent, 'task.fail')[0];
    assert.ok(failure);
    assert.match(failure.error, /execution limit/);
  });

  test('refuses EXPLORATION jobs when no runner is installed', async () => {
    const { executor, sent } = buildExecutor();
    executor.handleOffer(makeOffer({ task: makeTask({ jobType: 'EXPLORATION' }) }));

    await waitFor(() => count(sent, 'task.fail') === 1);
    await executor.shutdown();

    const failure = messagesOfType(sent, 'task.fail')[0];
    assert.ok(failure);
    assert.match(failure.error, /no exploration runner/);
  });

  test('runs EXPLORATION through the injected runner and reports its summary', async () => {
    const seen: { taskId: string; startUrl: string }[] = [];
    const { executor, sent } = buildExecutor({
      explorationRunner: async (execution, task) => {
        seen.push({ taskId: task.id, startUrl: task.startUrl });
        execution.reportProgress(42, 'page 1/5');
        execution.checkpoint('pages:5', { pagesVisited: 5 });
        const openApi: ExplorationOpenApiSpec = {
          version: 1,
          taskId: task.id,
          attempt: task.attempts,
          summary: {
            version: '3.1.0',
            endpointCount: 2,
            schemaCount: 1,
            relationshipCount: 0,
            sourceTransactions: 3,
            generatedAt: NOW,
            jsonBytes: 18,
            yamlBytes: 12,
            omission: null,
          },
          json: {
            format: 'json',
            contentType: 'application/json',
            byteLength: 18,
            content: '{"openapi":"3.1.0"}',
          },
          yaml: {
            format: 'yaml',
            contentType: 'application/yaml',
            byteLength: 12,
            content: 'openapi: 3.1.0',
          },
        };
        return {
          summary: { pagesVisited: 5, transactionsCaptured: 17, artifactDir: '/tmp/run' },
          report: makeReport(task),
          openApi,
        };
      },
    });

    executor.handleOffer(
      makeOffer({
        task: makeTask({ jobType: 'EXPLORATION', startUrl: 'https://example.com/' }),
      }),
    );
    await waitFor(() => count(sent, 'task.complete') === 1);
    await executor.shutdown();

    assert.deepEqual(seen, [{ taskId: 'task_1', startUrl: 'https://example.com/' }]);

    const complete = messagesOfType(sent, 'task.complete')[0];
    assert.ok(complete);
    assert.equal(complete.summary?.['jobType'], 'EXPLORATION');
    assert.equal(complete.summary?.['pagesVisited'], 5);
    assert.equal(complete.summary?.['transactionsCaptured'], 17);
    // The report travels inside the completion, not as a separate frame.
    assert.equal(complete.report?.taskId, 'task_1');
    assert.equal(complete.report?.attempt, 1);
    assert.equal(complete.report?.outcome, 'completed');
    // The generated specification rides in the same frame, so the control
    // plane can store it in the same transaction as the report.
    assert.equal(complete.openApi?.taskId, 'task_1');
    assert.equal(complete.openApi?.summary.endpointCount, 2);
    assert.equal(complete.openApi?.json?.content, '{"openapi":"3.1.0"}');

    const progress = messagesOfType(sent, 'task.progress');
    assert.ok(progress.some((message) => message.percent === 42));

    const checkpoint = messagesOfType(sent, 'task.checkpoint')[0];
    assert.ok(checkpoint);
    assert.equal(checkpoint.label, 'pages:5');
    assert.equal(count(sent, 'task.fail'), 0);
  });

  test('gives EXPLORATION jobs the longer execution limit', async () => {
    const { executor, sent } = buildExecutor({
      maxJobDurationMs: 1_000,
      explorationMaxDurationMs: 30,
      explorationRunner: (execution) =>
        new Promise((_resolve, reject) => {
          execution.signal.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          });
        }),
    });

    executor.handleOffer(makeOffer({ task: makeTask({ jobType: 'EXPLORATION' }) }));
    await waitFor(() => count(sent, 'task.fail') === 1);
    await executor.shutdown();

    const failure = messagesOfType(sent, 'task.fail')[0];
    assert.ok(failure);
    assert.match(failure.error, /30ms execution limit/);
  });

  test('fails in-flight work on operator interrupt', async () => {    const { executor, sent } = buildExecutor({ testSteps: 200, testStepDelayMs: 5 });
    executor.handleOffer(makeOffer());
    await waitFor(() => count(sent, 'task.ack') === 1);

    executor.failActiveJobs('Stopped by the operator (Ctrl+C).');
    await executor.shutdown();

    const failures = messagesOfType(sent, 'task.fail');
    assert.equal(failures.length, 1);
    assert.equal(failures[0]?.error, 'Stopped by the operator (Ctrl+C).');
    assert.equal(count(sent, 'task.complete'), 0);
  });

  test('waitForJobStarted resolves immediately when the lease was already accepted', async () => {
    const { executor } = buildExecutor({ testSteps: 1, testStepDelayMs: 1 });
    executor.handleOffer(makeOffer());

    assert.equal(await executor.waitForJobStarted('task_1', 10_000), 'started');
    await executor.shutdown();
  });

  test('waitForJobStarted wakes when the offer arrives later', async () => {
    const { executor } = buildExecutor({ testSteps: 1, testStepDelayMs: 1 });
    const waiting = executor.waitForJobStarted('task_1', 5_000);
    setTimeout(() => executor.handleOffer(makeOffer()), 20);

    assert.equal(await waiting, 'started');
    await executor.shutdown();
  });

  test('waitForJobStarted times out when no offer arrives', async () => {
    const { executor } = buildExecutor();

    assert.equal(await executor.waitForJobStarted('task_1', 20), 'timeout');
    await executor.shutdown();
  });

  test('a slow job is reported as started and keeps running past the start window', async () => {
    // Regression: the CLI raced a fixed 90s timer against completion, so any
    // crawl longer than 90s was aborted as "no offer arrived".
    const { executor, sent } = buildExecutor({
      testSteps: 40,
      testStepDelayMs: 5,
      maxJobDurationMs: 10_000,
    });

    const waiting = executor.waitForJobStarted('task_1', 40);
    executor.handleOffer(makeOffer());
    assert.equal(await waiting, 'started');

    // Still running well after the start window elapsed.
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(executor.getRunningJobCount(), 1);
    assert.equal(count(sent, 'task.complete'), 0);

    await waitFor(() => count(sent, 'task.complete') === 1);
    await executor.shutdown();
  });

  test('serializes jobs when the concurrency limit is one', async () => {
    const { executor, sent } = buildExecutor({ maxConcurrentJobs: 1 });
    const first = makeOffer({ task: makeTask({ id: 'task_1', leaseId: 'lease_1' }) });
    const second = makeOffer({ task: makeTask({ id: 'task_2', leaseId: 'lease_2' }) });

    executor.handleOffer(first);
    executor.handleOffer(second);

    await waitFor(() => count(sent, 'task.complete') === 2);
    await executor.shutdown();

    const completedTasks = messagesOfType(sent, 'task.complete').map((message) => message.taskId);
    assert.deepEqual(completedTasks, ['task_1', 'task_2']);
  });

  test('ignores an offer whose lease has already expired', async () => {
    const { executor, sent } = buildExecutor();
    executor.handleOffer({
      ...makeOffer(),
      leaseExpiresAt: Date.now() - 1,
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    await executor.shutdown();

    assert.equal(sent.length, 0);
  });

  test('shutdown aborts in-flight work without reporting a terminal state', async () => {
    const { executor, sent } = buildExecutor({ testSteps: 200, testStepDelayMs: 5 });
    executor.handleOffer(makeOffer());
    await waitFor(() => count(sent, 'task.ack') === 1);

    await executor.shutdown();

    assert.equal(executor.getRunningJobCount(), 0);
    assert.equal(count(sent, 'task.complete'), 0);
    assert.equal(count(sent, 'task.fail'), 0);
  });

  test('reports failure when the completion frame cannot be sent', async () => {
    const finishedState: { info: JobFinishedInfo | null } = { info: null };
    const getFinished = (): JobFinishedInfo | null => finishedState.info;
    const { executor, sent } = buildExecutor({
      send: (message) => {
        sent.push(message);
        // Everything else succeeds; only the terminal frame finds a closed
        // transport, which is the failure mode that used to exit zero.
        return message.type !== 'task.complete';
      },
      testSteps: 1,
      testStepDelayMs: 1,
      onJobFinished: (info) => {
        finishedState.info = info;
      },
    });

    executor.handleOffer(makeOffer());
    await waitFor(() => getFinished() !== null);
    await executor.shutdown();

    assert.ok(messagesOfType(sent, 'task.complete')[0], 'the frame was attempted');
    const finished = getFinished();
    assert.equal(finished?.outcome, 'failed');
    assert.match(finished?.error ?? '', /could not be sent/);
  });
});
