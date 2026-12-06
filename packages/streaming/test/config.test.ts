import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { streamConfigFromEnv, unavailableError } from '../dist/config.js';

const KEY = 'eb_live_test';

describe('stream config', () => {
  it('defaults to a local broker and requires only the API key', () => {
    const config = streamConfigFromEnv({ EVENT_BROKER_API_KEY: KEY });
    assert.equal(config.url, 'http://127.0.0.1:8080');
    assert.equal(config.apiKey, KEY);
    assert.equal(config.clientId, 'luxray');
    assert.equal(config.pollIntervalMs, 250);
    assert.equal(config.pollBatchSize, 100);
    assert.equal(config.ackTimeoutMs, 60_000);
  });

  it('normalizes the broker URL and drops trailing slashes', () => {
    const config = streamConfigFromEnv({
      EVENT_BROKER_URL: 'https://broker.example.com///',
      EVENT_BROKER_API_KEY: KEY,
    });
    assert.equal(config.url, 'https://broker.example.com');
  });

  it('refuses a missing API key', () => {
    assert.throws(() => streamConfigFromEnv({}), /EVENT_BROKER_API_KEY/);
  });

  it('refuses a broker URL that is not http(s)', () => {
    assert.throws(
      () =>
        streamConfigFromEnv({
          EVENT_BROKER_URL: 'ftp://broker.example.com',
          EVENT_BROKER_API_KEY: KEY,
        }),
      /http or https/,
    );
    assert.throws(
      () =>
        streamConfigFromEnv({
          EVENT_BROKER_URL: 'not-a-url',
          EVENT_BROKER_API_KEY: KEY,
        }),
      /absolute http/,
    );
  });

  it('reads client id and consumer polling settings', () => {
    const config = streamConfigFromEnv({
      EVENT_BROKER_URL: 'https://broker.example.com',
      EVENT_BROKER_API_KEY: KEY,
      EVENT_BROKER_CLIENT_ID: 'luxray-api',
      EVENT_BROKER_TIMEOUT_MS: '2000',
      EVENT_BROKER_RETRIES: '0',
      EVENT_BROKER_POLL_INTERVAL_MS: '100',
      EVENT_BROKER_POLL_BATCH: '25',
      EVENT_BROKER_ACK_TIMEOUT_MS: '90000',
    });

    assert.equal(config.clientId, 'luxray-api');
    assert.equal(config.connectionTimeoutMs, 2_000);
    assert.equal(config.retryCount, 0);
    assert.equal(config.pollIntervalMs, 100);
    assert.equal(config.pollBatchSize, 25);
    assert.equal(config.ackTimeoutMs, 90_000);
  });

  it('keeps the old KAFKA_* names as aliases during migration', () => {
    const config = streamConfigFromEnv({
      KAFKA_BROKER_URL: 'https://broker.example.com',
      KAFKA_API_KEY: KEY,
      KAFKA_CLIENT_ID: 'luxray-legacy',
    });

    assert.equal(config.url, 'https://broker.example.com');
    assert.equal(config.apiKey, KEY);
    assert.equal(config.clientId, 'luxray-legacy');
  });

  it('rejects a setting that is not a positive integer', () => {
    assert.throws(
      () =>
        streamConfigFromEnv({
          EVENT_BROKER_API_KEY: KEY,
          EVENT_BROKER_POLL_INTERVAL_MS: '0',
        }),
      /EVENT_BROKER_POLL_INTERVAL_MS/,
    );
    assert.throws(
      () =>
        streamConfigFromEnv({
          EVENT_BROKER_API_KEY: KEY,
          EVENT_BROKER_RETRIES: '-1',
        }),
      /EVENT_BROKER_RETRIES/,
    );
  });

  it('names the broker and the fix when it is unreachable', () => {
    const config = streamConfigFromEnv({
      EVENT_BROKER_URL: 'https://broker.internal',
      EVENT_BROKER_API_KEY: KEY,
    });
    const error = unavailableError(config, new Error('ECONNREFUSED'));
    assert.equal(error.name, 'StreamUnavailableError');
    assert.match(error.message, /broker\.internal/);
    assert.match(error.message, /EVENT_BROKER_URL/);
    assert.match(error.message, /EVENT_BROKER_API_KEY/);
  });
});
