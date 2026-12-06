import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type {
  AgentTaskClientMessage,
  AgentTaskOfferMessage,
  CrawlPageResult,
  StreamEnvelope,
} from '@luxray/shared';
import {
  STREAM_TOPICS,
  StreamUnavailableError,
  type StreamConfig,
  type StreamMessage,
  type StreamPublisher,
  type StreamSubscriber,
} from '@luxray/streaming';
import { TaskStream } from '../dist/client/task-stream.js';

/**
 * The stream is the executor's only way out of the process.
 *
 * These tests replace the broker with two recorders, which is exactly the seam
 * the class exposes: what matters is the topic, the key, the envelope and which
 * handler a command reaches, not the broker's poll loop.
 */

const AGENT_ID = 'agent_1';
const WORKSPACE_ID = 'ws_1';

const CONFIG: StreamConfig = {
  url: 'http://127.0.0.1:8080',
  apiKey: 'eb_live_test',
  clientId: 'luxray-agent-test',
  connectionTimeoutMs: 1_000,
  retryCount: 1,
  pollIntervalMs: 250,
  pollBatchSize: 100,
  ackTimeoutMs: 60_000,
};

class RecordingPublisher implements StreamPublisher {
  public connected = false;
  public readonly records: Array<{ topic: string; key: string; value: string }> = [];
  public flushed = 0;
  public disconnected = false;
  public publishedCount = 0;
  public failedCount = 0;

  public async connect(): Promise<void> {
    this.connected = true;
  }

  public async publish(topic: string, key: string, value: string): Promise<void> {
    if (!this.connected) throw new Error('Publisher is not connected.');
    this.records.push({ topic, key, value });
    this.publishedCount += 1;
  }

  public async flush(): Promise<void> {
    this.flushed += 1;
  }

  public async disconnect(): Promise<void> {
    this.connected = false;
    this.disconnected = true;
  }
}

class RecordingSubscriber implements StreamSubscriber {
  public connected = false;
  public disconnected = false;
  public topics: readonly string[] = [];
  public handler: ((message: StreamMessage) => Promise<void>) | null = null;
  public handledCount = 0;
  public skippedCount = 0;

  public async connect(): Promise<void> {
    this.connected = true;
  }

  public async subscribe(
    topics: readonly string[],
    handler: (message: StreamMessage) => Promise<void>,
  ): Promise<void> {
    this.topics = topics;
    this.handler = handler;
  }

  public async disconnect(): Promise<void> {
    this.connected = false;
    this.disconnected = true;
  }

  public async deliver(value: string, key: string | null = null): Promise<void> {
    assert.ok(this.handler, 'The stream never subscribed.');
    await this.handler({ key, value });
  }
}

function offer(taskId: string): AgentTaskOfferMessage {
  return {
    type: 'task.offer',
    version: '1.0',
    agentId: AGENT_ID,
    task: {
      id: taskId,
      workspaceId: WORKSPACE_ID,
      createdByUserId: null,
      createdByAgentId: AGENT_ID,
      name: 'Explore',
      startUrl: 'https://site.invalid/',
      jobType: 'EXPLORATION',
      scope: {},
      explorationStatus: 'INITIALIZING',
      processingStatus: 'NOT_STARTED',
      assignedAgentId: AGENT_ID,
      leaseId: 'lease_1',
      leaseExpiresAt: Date.now() + 60_000,
      acknowledgedAt: null,
      progress: null,
      attempts: 1,
      maxAttempts: 3,
      lastError: null,
      idempotencyKey: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedAt: null,
      completedAt: null,
      pausedAt: null,
      cancelledAt: null,
      lastCheckpointAt: null,
    },
    leaseId: 'lease_1',
    leaseExpiresAt: Date.now() + 60_000,
    attempt: 1,
    timestamp: Date.now(),
  };
}

function envelope<T>(kind: StreamEnvelope<T>['kind'], payload: T, agentId = AGENT_ID): string {
  const record: StreamEnvelope<T> = {
    envelope: 1,
    kind,
    agentId,
    workspaceId: WORKSPACE_ID,
    sentAt: Date.now(),
    payload,
  };
  return JSON.stringify(record);
}

function buildStream() {
  const publisher = new RecordingPublisher();
  const subscriber = new RecordingSubscriber();
  const received: string[] = [];
  const stream = new TaskStream({
    config: CONFIG,
    agentId: AGENT_ID,
    workspaceId: WORKSPACE_ID,
    publisher,
    subscriber,
    // The broker is replaced by recorders here; creating topics is the only
    // step that would still need it.
    ensureTopics: async () => {},
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    handlers: {
      onOffer: (message) => received.push(`offer:${message.task.id}`),
      onCancel: (message) => received.push(`cancel:${message.taskId}`),
      onPause: (message) => received.push(`pause:${message.taskId}`),
      onRenewed: (message) => received.push(`renewed:${message.taskId}`),
      onNack: (message) => received.push(`nack:${message.taskId}:${message.code}`),
    },
  });
  return { stream, publisher, subscriber, received };
}

describe('TaskStream', () => {
  it('does not accept reports before it is connected', () => {
    const { stream, publisher } = buildStream();
    const report: AgentTaskClientMessage = {
      type: 'task.ack',
      version: '1.0',
      agentId: AGENT_ID,
      taskId: 'task_1',
      leaseId: 'lease_1',
      timestamp: Date.now(),
    };

    assert.equal(stream.report(report), false);
    assert.equal(publisher.records.length, 0);
  });

  it('fails fast and disconnects both sides when the broker cannot be prepared', async () => {
    const publisher = new RecordingPublisher();
    const subscriber = new RecordingSubscriber();
    const stream = new TaskStream({
      config: CONFIG,
      agentId: AGENT_ID,
      workspaceId: WORKSPACE_ID,
      publisher,
      subscriber,
      ensureTopics: async () => {
        throw new StreamUnavailableError('No broker at 127.0.0.1:8080.', [
          CONFIG.url,
        ]);
      },
      logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
      handlers: {
        onOffer: () => {},
        onCancel: () => {},
        onPause: () => {},
        onRenewed: () => {},
        onNack: () => {},
      },
    });

    await assert.rejects(() => stream.connect(), StreamUnavailableError);
    assert.equal(stream.isConnected, false);
    assert.equal(publisher.disconnected, true);
    assert.equal(subscriber.disconnected, true);
    // Nothing was subscribed, so no command can arrive on a stream that
    // cannot publish a report.
    assert.deepEqual(subscriber.topics, []);
  });

  it('subscribes to the command topic and routes only this agent commands', async () => {
    const { stream, subscriber, received } = buildStream();
    await stream.connect();

    assert.deepEqual(subscriber.topics, [STREAM_TOPICS.commands]);

    await subscriber.deliver(envelope('task', offer('task_1'), 'agent_other'));
    assert.deepEqual(received, [], 'a command for another agent must not execute here');

    await subscriber.deliver(envelope('task', offer('task_2')));
    assert.deepEqual(received, ['offer:task_2']);
  });

  it('publishes reports keyed by task under the report topic', async () => {
    const { stream, publisher } = buildStream();
    await stream.connect();

    assert.equal(
      stream.report({
        type: 'task.complete',
        version: '1.0',
        agentId: AGENT_ID,
        taskId: 'task_9',
        leaseId: 'lease_9',
        summary: { pagesVisited: 3 },
        timestamp: Date.now(),
      }),
      true,
    );
    // The publish is queued; flush is the point where it is acknowledged.
    await stream.flush();

    const record = publisher.records.at(-1);
    assert.equal(record?.topic, STREAM_TOPICS.reports);
    assert.equal(record?.key, 'task_9');

    const decoded = JSON.parse(record?.value ?? '{}') as StreamEnvelope<AgentTaskClientMessage>;
    assert.equal(decoded.kind, 'report');
    assert.equal(decoded.agentId, AGENT_ID);
    assert.equal(decoded.workspaceId, WORKSPACE_ID);
    assert.equal(decoded.payload.type, 'task.complete');
  });

  it('publishes page results as they are observed', async () => {
    const { stream, publisher } = buildStream();
    await stream.connect();

    const page: CrawlPageResult = {
      taskId: 'task_5',
      attempt: 1,
      sequence: 2,
      url: 'https://site.invalid/pricing',
      depth: 1,
      httpStatus: 200,
      title: 'Pricing',
      fingerprint: 'fp_2',
      duplicateOf: null,
      linksFound: 4,
      transactions: 6,
      durationMs: 120,
      observedAt: Date.now(),
      error: null,
      authRequired: false,
    };

    assert.equal(stream.publishPage(page), true);
    await stream.flush();

    const record = publisher.records.at(-1);
    assert.equal(record?.topic, STREAM_TOPICS.reports);
    assert.equal(record?.key, 'task_5');
    const decoded = JSON.parse(record?.value ?? '{}') as StreamEnvelope<CrawlPageResult>;
    assert.equal(decoded.kind, 'result');
    assert.equal(decoded.payload.sequence, 2);
  });

  it('rejects a malformed command so the subscriber can skip the poison record', async () => {
    const { stream, subscriber } = buildStream();
    await stream.connect();

    await assert.rejects(
      () => subscriber.deliver('{"envelope":1,"kind":"task"}'),
      (error: unknown) => {
        // The bundle carries its own copy of the streaming package, so the
        // class identity differs from the one imported here. Name and message
        // are the contract the subscriber actually sees.
        assert.equal((error as Error).name, 'StreamProtocolError');
        assert.match((error as Error).message, /agentId/);
        return true;
      },
    );
  });

  it('flushes before disconnecting, so a terminal report is not lost', async () => {
    const { stream, publisher, subscriber } = buildStream();
    await stream.connect();
    await stream.close();

    assert.equal(publisher.flushed, 1);
    assert.equal(publisher.disconnected, true);
    assert.equal(subscriber.disconnected, true);
    assert.equal(stream.isConnected, false);
  });
});
