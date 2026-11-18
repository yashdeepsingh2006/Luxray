import { StreamUnavailableError } from './errors.js';

export interface StreamSaslConfig {
  readonly mechanism: 'plain' | 'scram-sha-256' | 'scram-sha-512';
  readonly username: string;
  readonly password: string;
}

export interface StreamConfig {
  readonly brokers: readonly string[];
  readonly clientId: string;
  readonly ssl: boolean;
  readonly sasl: StreamSaslConfig | null;
  /** How long a broker connection may take before it counts as unavailable. */
  readonly connectionTimeoutMs: number;
  /** Retries per connect attempt; kept small so a missing broker fails fast. */
  readonly retryCount: number;
  /** Partitions used when a stream topic has to be created. Default 3. */
  readonly topicPartitions?: number;
  /** Replication factor used when a stream topic has to be created. Default 1. */
  readonly replicationFactor?: number;
}

const DEFAULT_BROKERS = '127.0.0.1:9092';

export function streamConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<StreamConfig> = {},
): StreamConfig {
  const brokers = (env['KAFKA_BROKERS'] ?? DEFAULT_BROKERS)
    .split(',')
    .map((broker) => broker.trim())
    .filter((broker) => broker.length > 0);

  if (brokers.length === 0) {
    throw new Error('KAFKA_BROKERS is set but lists no broker address.');
  }

  const merged: StreamConfig = {
    brokers,
    clientId: env['KAFKA_CLIENT_ID'] ?? 'luxray',
    ssl: (env['KAFKA_SSL'] ?? '').toLowerCase() === 'true',
    sasl: saslFromEnv(env),
    connectionTimeoutMs: 5_000,
    retryCount: 2,
    topicPartitions: positiveInt(env['KAFKA_TOPIC_PARTITIONS'], 3, 'KAFKA_TOPIC_PARTITIONS'),
    replicationFactor: positiveInt(
      env['KAFKA_REPLICATION_FACTOR'],
      1,
      'KAFKA_REPLICATION_FACTOR',
    ),
    ...overrides,
  };

  // A retry count of zero is rejected by kafkajs whenever the producer is
  // idempotent, which it always is here.
  return { ...merged, retryCount: Math.max(1, merged.retryCount) };
}

function saslFromEnv(env: NodeJS.ProcessEnv): StreamSaslConfig | null {
  const username = env['KAFKA_SASL_USERNAME'];
  const password = env['KAFKA_SASL_PASSWORD'];
  if (!username || !password) return null;

  const raw = (env['KAFKA_SASL_MECHANISM'] ?? 'plain').toLowerCase();
  if (raw !== 'plain' && raw !== 'scram-sha-256' && raw !== 'scram-sha-512') {
    throw new Error(
      `KAFKA_SASL_MECHANISM must be plain, scram-sha-256 or scram-sha-512 (got ${raw}).`,
    );
  }
  return { mechanism: raw, username, password };
}

/** Parses a positive integer setting, naming the variable in the error. */
function positiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer (got "${raw}").`);
  }
  return value;
}

/** One error message for both processes, naming the thing to fix. */
export function unavailableError(config: StreamConfig, cause: unknown): StreamUnavailableError {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new StreamUnavailableError(
    `Kafka is not reachable at ${config.brokers.join(', ')} (${detail}). ` +
      'Start it with `docker compose up -d kafka`, or point KAFKA_BROKERS at a broker.',
    config.brokers,
    cause,
  );
}
