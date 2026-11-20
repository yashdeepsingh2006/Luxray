import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { StreamUnavailableError } from '../dist/errors.js';
import { KafkaPublisher, KafkaSubscriber, ensureTopics } from '../dist/kafka.js';
import { streamConfigFromEnv } from '../dist/config.js';
import { decodeEnvelope, encodeEnvelope } from '../dist/envelope.js';

/**
 * These tests need a broker. They are opt-in so the default suite stays a
 * seconds-long unit run:
 *
 *   docker compose up -d kafka
 *   LUXRAY_KAFKA_INTEGRATION=1 pnpm --filter @luxray/streaming test
 */
const enabled = process.env['LUXRAY_KAFKA_INTEGRATION'] === '1';

describe('kafka round trip', { skip: !enabled }, () => {
  it('publishes a record and hands it to a consumer group', async () => {
    const config = streamConfigFromEnv({});
    const topic = `luxray.test.roundtrip`;
    const groupId = `luxray-test-${randomUUID()}`;

    const publisher = new KafkaPublisher(config);
    const subscriber = new KafkaSubscriber(config, groupId, { fromBeginning: true });

    try {
      // The real control plane creates topics before subscribing; this test
      // exercises the same helper twice to prove it is idempotent.
      await ensureTopics(config, [topic]);
      await ensureTopics(config, [topic]);
      await publisher.connect();
      await subscriber.connect();

      const received: string[] = [];
      let resolveFirst: () => void = () => {};
      const first = new Promise<void>((resolve) => {
        resolveFirst = resolve;
      });

      await subscriber.subscribe([topic], async (message) => {
        received.push(message.value);
        resolveFirst();
      });

      const envelope = {
        envelope: 1 as const,
        kind: 'event' as const,
        agentId: 'agent_test',
        workspaceId: 'ws_test',
        sentAt: Date.now(),
        payload: { taskId: 'task_test', type: 'CREATED' },
      };
      await publisher.publish(topic, 'task_test', encodeEnvelope(envelope));

      await Promise.race([
        first,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('no record delivered within 20s')), 20_000),
        ),
      ]);

      const decoded = decodeEnvelope<{ taskId: string }>(received[0] ?? '');
      assert.equal(decoded.payload.taskId, 'task_test');
      assert.equal(publisher.failedCount, 0);
      assert.equal(subscriber.handledCount, 1);
      await publisher.flush();
    } finally {
      await subscriber.disconnect();
      await publisher.disconnect();
    }
  });

  it('creates a missing topic once and stays quiet when it already exists', async () => {
    const config = streamConfigFromEnv({});
    const topic = `luxray.test.ensure.${randomUUID()}`;
    const lines: string[] = [];
    const logger = {
      info: (...args: unknown[]) => {
        lines.push(args.map(String).join(' '));
      },
      warn: () => {},
      error: () => {},
      debug: () => {},
    };

    await ensureTopics(config, [topic], logger);
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', new RegExp(topic.replace(/\./g, '\\.')));

    // Second run: the topic exists, so nothing is created and nothing is
    // logged. Creating it again would make the broker answer with an error
    // that kafkajs prints at ERROR level on every restart.
    await ensureTopics(config, [topic], logger);
    assert.equal(lines.length, 1);
    // The topic is left behind empty; it is named per run so it cannot collide
    // with a later run or with the topics the control plane uses.
  });

  it('fails fast, by name, when no broker answers', async () => {
    const config = streamConfigFromEnv(
      { KAFKA_BROKERS: '127.0.0.1:65534' },
      { connectionTimeoutMs: 1_000, retryCount: 0 },
    );
    const publisher = new KafkaPublisher(config);
    const startedAt = Date.now();

    await assert.rejects(publisher.connect(), (error: Error) => {
      assert.ok(error instanceof StreamUnavailableError);
      assert.match(error.message, /127\.0\.0\.1:65534/);
      return true;
    });

    // The point of the requirement: a missing broker is an immediate, named
    // failure, not a process that hangs until the lease expires.
    assert.ok(Date.now() - startedAt < 30_000, 'connect failed within the budget');
  });
});
