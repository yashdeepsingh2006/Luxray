import { StreamUnavailableError } from './errors.js';

/**
 * Connection settings for the Luxray event broker.
 *
 * The broker speaks HTTP: events are published with `POST /v1/topics/{topic}/events`
 * and consumed through pull-based consumer groups. The API key is sent as a
 * bearer header on every request and is never placed in a URL.
 */
export interface StreamConfig {
  /** Broker base URL, normalized without a trailing slash. */
  readonly url: string;
  /** Client API key (`eb_live_...`). */
  readonly apiKey: string;
  /** Identifies this process in published metadata and consumer IDs. */
  readonly clientId: string;
  /** How long one HTTP request may take before it counts as unavailable. */
  readonly connectionTimeoutMs: number;
  /** Retries for transient broker failures (network errors and 5xx). */
  readonly retryCount: number;
  /** Delay between empty consumer-group polls. */
  readonly pollIntervalMs: number;
  /** Maximum events requested from one poll. The broker may cap it lower. */
  readonly pollBatchSize: number;
  /** Lease duration for events handed to a consumer group member. */
  readonly ackTimeoutMs: number;
}

const DEFAULT_URL = 'http://127.0.0.1:8080';

/** Parses and normalizes the broker base URL, naming the variable on failure. */
export function normalizeBrokerUrl(raw: string, name = 'EVENT_BROKER_URL'): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${name} must be an absolute http(s) URL (got "${raw}").`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${name} must use http or https (got "${parsed.protocol}").`);
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function streamConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<StreamConfig> = {},
): StreamConfig {
  const rawUrl = (env['EVENT_BROKER_URL'] ?? env['KAFKA_BROKER_URL'] ?? DEFAULT_URL).trim();
  const url = normalizeBrokerUrl(rawUrl);

  const apiKey = (
    env['EVENT_BROKER_API_KEY'] ??
    env['KAFKA_API_KEY'] ??
    ''
  ).trim();
  if (apiKey.length === 0) {
    throw new Error(
      'EVENT_BROKER_API_KEY is required for the event-broker transport. ' +
        'Ask the operator for a client key and set it in the environment.',
    );
  }

  const merged: StreamConfig = {
    url,
    apiKey,
    clientId:
      env['EVENT_BROKER_CLIENT_ID']?.trim() ||
      env['KAFKA_CLIENT_ID']?.trim() ||
      'luxray',
    connectionTimeoutMs: positiveInt(
      env['EVENT_BROKER_TIMEOUT_MS'],
      5_000,
      'EVENT_BROKER_TIMEOUT_MS',
    ),
    retryCount: nonNegativeInt(env['EVENT_BROKER_RETRIES'], 2, 'EVENT_BROKER_RETRIES'),
    pollIntervalMs: positiveInt(
      env['EVENT_BROKER_POLL_INTERVAL_MS'],
      250,
      'EVENT_BROKER_POLL_INTERVAL_MS',
    ),
    pollBatchSize: positiveInt(
      env['EVENT_BROKER_POLL_BATCH'],
      100,
      'EVENT_BROKER_POLL_BATCH',
    ),
    ackTimeoutMs: positiveInt(
      env['EVENT_BROKER_ACK_TIMEOUT_MS'],
      60_000,
      'EVENT_BROKER_ACK_TIMEOUT_MS',
    ),
    ...overrides,
  };

  return merged;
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

/** Retries may be zero: tests use that to prove startup fails fast. */
function nonNegativeInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer (got "${raw}").`);
  }
  return value;
}

/** One error message for both processes, naming the thing to fix. */
export function unavailableError(config: StreamConfig, cause: unknown): StreamUnavailableError {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new StreamUnavailableError(
    `The event broker is not reachable at ${config.url} (${detail}). ` +
      'Check EVENT_BROKER_URL and EVENT_BROKER_API_KEY, or ask the operator ' +
      'whether the broker is running.',
    [config.url],
    cause,
  );
}
