import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { streamConfigFromEnv, unavailableError } from '../dist/config.js';

describe('stream config', () => {
  it('defaults to a local broker so development needs no env', () => {
    const config = streamConfigFromEnv({});
    assert.deepEqual(config.brokers, ['127.0.0.1:9092']);
    assert.equal(config.clientId, 'luxray');
    assert.equal(config.ssl, false);
    assert.equal(config.sasl, null);
  });

  it('splits a broker list and drops blank entries', () => {
    const config = streamConfigFromEnv({ KAFKA_BROKERS: ' kafka-1:9092, kafka-2:9092 , ' });
    assert.deepEqual(config.brokers, ['kafka-1:9092', 'kafka-2:9092']);
  });

  it('refuses a broker list that is present but empty', () => {
    assert.throws(() => streamConfigFromEnv({ KAFKA_BROKERS: ' , ' }), /lists no broker/);
  });

  it('reads SASL only when both halves are present, and rejects unknown mechanisms', () => {
    assert.equal(
      streamConfigFromEnv({ KAFKA_SASL_USERNAME: 'only-user' }).sasl,
      null,
      'a half-configured SASL is ignored rather than guessed at',
    );

    const config = streamConfigFromEnv({
      KAFKA_SASL_USERNAME: 'luxray',
      KAFKA_SASL_PASSWORD: 'secret',
      KAFKA_SASL_MECHANISM: 'SCRAM-SHA-512',
      KAFKA_SSL: 'true',
    });
    assert.equal(config.ssl, true);
    assert.deepEqual(config.sasl, {
      mechanism: 'scram-sha-512',
      username: 'luxray',
      password: 'secret',
    });

    assert.throws(
      () =>
        streamConfigFromEnv({
          KAFKA_SASL_USERNAME: 'luxray',
          KAFKA_SASL_PASSWORD: 'secret',
          KAFKA_SASL_MECHANISM: 'gssapi',
        }),
      /KAFKA_SASL_MECHANISM/,
    );
  });

  it('names the broker and the fix when it is unreachable', () => {
    const config = streamConfigFromEnv({ KAFKA_BROKERS: 'broker.internal:9092' });
    const error = unavailableError(config, new Error('ECONNREFUSED'));
    assert.equal(error.name, 'StreamUnavailableError');
    assert.match(error.message, /broker\.internal:9092/);
    assert.match(error.message, /docker compose up -d kafka/);
    assert.match(error.message, /KAFKA_BROKERS/);
  });

  it('defaults topic creation to three partitions and one replica', () => {
    const config = streamConfigFromEnv({});
    assert.equal(config.topicPartitions, 3);
    assert.equal(config.replicationFactor, 1);

    const custom = streamConfigFromEnv({
      KAFKA_TOPIC_PARTITIONS: '6',
      KAFKA_REPLICATION_FACTOR: '2',
    });
    assert.equal(custom.topicPartitions, 6);
    assert.equal(custom.replicationFactor, 2);
  });

  it('rejects a topic setting that is not a positive integer', () => {
    assert.throws(
      () => streamConfigFromEnv({ KAFKA_TOPIC_PARTITIONS: '0' }),
      /KAFKA_TOPIC_PARTITIONS/,
    );
    assert.throws(
      () => streamConfigFromEnv({ KAFKA_REPLICATION_FACTOR: 'two' }),
      /KAFKA_REPLICATION_FACTOR/,
    );
  });
});
