import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ConnectionOptions } from 'node:tls';
import { StreamUnavailableError } from './errors.js';

export interface StreamSaslConfig {
  readonly mechanism: 'plain' | 'scram-sha-256' | 'scram-sha-512';
  readonly username: string;
  readonly password: string;
}

export interface StreamConfig {
  readonly brokers: readonly string[];
  readonly clientId: string;
  readonly ssl: boolean | ConnectionOptions;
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

function findRootCert(): string | undefined {
  try {
    const cwd = process.cwd();
    const commonNames = [
      'cl.pem',
      'cl.cert',
      'cl.crt',
      'ca.pem',
      'ca.cert',
      'ca.crt',
      'certificate.pem',
      'certificate.crt',
    ];
    for (const name of commonNames) {
      const fullPath = join(cwd, name);
      if (existsSync(fullPath)) {
        return readFileSync(fullPath, 'utf-8');
      }
    }
    const files = readdirSync(cwd);
    for (const file of files) {
      const lower = file.toLowerCase();
      if (
        (lower.includes('cl') || lower.includes('ca') || lower.includes('cert')) &&
        (lower.endsWith('.pem') || lower.endsWith('.crt') || lower.endsWith('.cert'))
      ) {
        return readFileSync(join(cwd, file), 'utf-8');
      }
    }
  } catch {
    // Ignore filesystem read errors
  }
  return undefined;
}

function resolveSsl(
  env: NodeJS.ProcessEnv,
  brokers: readonly string[],
  hasSasl: boolean,
): boolean | ConnectionOptions {
  if (env['KAFKA_SSL']?.toLowerCase() === 'false') {
    return false;
  }

  const cert = findRootCert();
  const explicitSsl = env['KAFKA_SSL']?.toLowerCase() === 'true';
  const isRemote = brokers.some(
    (b) => !b.startsWith('127.0.0.1') && !b.startsWith('localhost'),
  );

  const shouldEnable = explicitSsl || hasSasl || !!cert || isRemote;
  if (!shouldEnable) {
    return false;
  }

  if (cert) {
    return {
      ca: [cert],
      rejectUnauthorized: true,
    };
  }

  return true;
}

export function streamConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<StreamConfig> = {},
): StreamConfig {
  const rawBrokers = env['KAFKA_BROKERS'] ?? env['KAFKA_HOST'] ?? DEFAULT_BROKERS;
  const brokers = rawBrokers
    .split(',')
    .map((broker) => broker.trim())
    .filter((broker) => broker.length > 0);

  if (brokers.length === 0) {
    throw new Error('KAFKA_BROKERS is set but lists no broker address.');
  }

  const sasl = saslFromEnv(env);
  const ssl = overrides.ssl !== undefined ? overrides.ssl : resolveSsl(env, brokers, sasl !== null);

  const merged: StreamConfig = {
    brokers,
    clientId: env['KAFKA_CLIENT_ID'] ?? 'luxray',
    ssl,
    sasl,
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
  const username = env['KAFKA_SASL_USERNAME'] ?? env['KAFKA_USER'] ?? env['KAFKA_USERNAME'];
  const password = env['KAFKA_SASL_PASSWORD'] ?? env['KAFKA_PASS'] ?? env['KAFKA_PASSWORD'];
  if (!username || !password) return null;

  const raw = (env['KAFKA_SASL_MECHANISM'] ?? 'scram-sha-512').toLowerCase();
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
