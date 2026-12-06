/**
 * Centralized, validated application configuration.
 *
 * Every value the API needs at runtime is resolved here once, at startup, and
 * injected as a frozen object. Configuration errors fail fast and loudly rather
 * than surfacing as confusing runtime behaviour (the previous default sprawl
 * between the API and gateway ports is exactly the class of bug this prevents).
 *
 * The defaults keep the API off ports 3000/3001: the Next.js dashboard owns
 * 3000, so an API that also claimed it could never run alongside the web app.
 */

// Type-only: the API must not pull an ESM package into the Jest runtime. The
// values come from the same env keys the shared parser reads, and both are
// covered by their own tests.
import type { StreamConfig } from '@luxray/streaming';

export interface JwtConfig {
  readonly secret: string;
  readonly ttlSeconds: number;
  readonly issuer: string;
  readonly audience: string;
}

export interface AppConfig {
  readonly httpPort: number;
  readonly wsHost: string;
  readonly wsPort: number;
  readonly wsPath: string;
  readonly corsOrigins: readonly string[];
  readonly databaseUrl: string;
  readonly jwt: JwtConfig;
  readonly maxAgentsPerWorkspace: number;
  readonly heartbeatTimeoutMs: number;
  /** Self-service account creation. Off in production unless explicitly enabled. */
  readonly allowRegistration: boolean;
  /** Maximum registration attempts accepted per client IP per hour. */
  readonly registrationLimitPerHour: number;
  /**
   * Emails that may use the platform administration surface. Normalized to
   * lowercase. Configuration is the authority: no database role grants admin.
   */
  readonly adminEmails: readonly string[];
  /** How long an execution agent may hold a task lease without renewing it. */
  readonly taskLeaseTtlSeconds: number;
  /**
   * Event-broker transport. Required, not optional: task commands, agent
   * reports and crawl results travel over it, so a control plane without a
   * broker can accept work that no agent will ever see.
   */
  readonly stream: StreamConfig;
  readonly isProduction: boolean;
}

export const CONFIG = Symbol('APP_CONFIG');

const MIN_JWT_SECRET_BYTES = 32;

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigurationError';
  }
}

function parsePositiveInt(
  value: string | undefined,
  fallback: number,
  name: string,
  errors: string[],
): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
    errors.push(
      `${name} must be an integer between 1 and 65535 (received "${value}").`,
    );
    return fallback;
  }
  return parsed;
}

/** Timing/count settings are not ports, so they have no 16-bit ceiling. */
function parsePositiveSetting(
  value: string | undefined,
  fallback: number,
  name: string,
  errors: string[],
): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    errors.push(`${name} must be a positive integer (received "${value}").`);
    return fallback;
  }
  return parsed;
}

function parseNonNegativeSetting(
  value: string | undefined,
  fallback: number,
  name: string,
  errors: string[],
): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    errors.push(
      `${name} must be a non-negative integer (received "${value}").`,
    );
    return fallback;
  }
  return parsed;
}

function parseBoolean(
  value: string | undefined,
  fallback: boolean,
  name: string,
  errors: string[],
): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  errors.push(
    `${name} must be one of true/false/1/0/yes/no (received "${value}").`,
  );
  return fallback;
}

/**
 * Parses the comma-separated admin allow-list. Emails are case-insensitive and
 * deduplicated; malformed entries fail startup rather than silently granting
 * nobody access.
 */
export function parseAdminEmails(
  value: string | undefined,
  errors: string[],
): string[] {
  if (!value || value.trim() === '') return [];

  const entries = value
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);

  const invalid = entries.filter(
    (entry) => entry.length > 320 || !/^[^\s@]+@[^\s@]+$/.test(entry),
  );

  if (invalid.length > 0) {
    errors.push(
      `ADMIN_EMAILS contains invalid email addresses: ${invalid.join(', ')}.`,
    );
  }

  return [...new Set(entries.filter((entry) => !invalid.includes(entry)))];
}

/**
 * True when the address is a configured platform administrator. Configuration
 * is the authority: changing ADMIN_EMAILS changes access on the next request
 * without touching stored rows.
 */
export function isAdminEmail(
  config: Pick<AppConfig, 'adminEmails'>,
  email: string,
): boolean {
  const normalized = email.trim().toLowerCase();
  return normalized.length > 0 && config.adminEmails.includes(normalized);
}

function parseOrigins(
  value: string | undefined,
  isProduction: boolean,
  errors: string[],
): string[] {
  if (!value || value.trim() === '') {
    if (isProduction) {
      errors.push(
        'CORS_ORIGINS is required in production. Wildcard origins are not permitted.',
      );
      return [];
    }
    return ['http://localhost:3000'];
  }

  const origins = value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  if (origins.includes('*')) {
    if (isProduction) {
      errors.push('CORS_ORIGINS must not contain "*" in production.');
    }
    return ['*'];
  }

  return origins;
}

/**
 * Loads and validates configuration from an environment bag.
 * Throws {@link ConfigurationError} listing every problem found.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const errors: string[] = [];
  const isProduction = env.NODE_ENV === 'production';

  const httpPort = parsePositiveInt(
    env.HTTP_PORT ?? env.PORT,
    4000,
    'HTTP_PORT',
    errors,
  );
  const wsPort = parsePositiveInt(env.WS_PORT, 4001, 'WS_PORT', errors);

  if (httpPort === wsPort) {
    errors.push(
      `HTTP_PORT and WS_PORT must differ (both resolved to ${httpPort}); the gateway and API are separate listeners.`,
    );
  }

  const databaseUrl = env.DATABASE_URL?.trim() ?? '';
  if (!databaseUrl) {
    errors.push('DATABASE_URL is required.');
  }

  const jwtSecret = env.JWT_SECRET ?? '';
  if (Buffer.byteLength(jwtSecret, 'utf8') < MIN_JWT_SECRET_BYTES) {
    errors.push(
      `JWT_SECRET must be at least ${MIN_JWT_SECRET_BYTES} bytes of entropy (received ${Buffer.byteLength(
        jwtSecret,
        'utf8',
      )} bytes). Generate one with: openssl rand -base64 48`,
    );
  }

  const corsOrigins = parseOrigins(env.CORS_ORIGINS, isProduction, errors);

  const maxAgentsPerWorkspace = parsePositiveInt(
    env.MAX_AGENTS_PER_WORKSPACE,
    100,
    'MAX_AGENTS_PER_WORKSPACE',
    errors,
  );

  const heartbeatTimeoutMs = parsePositiveInt(
    env.HEARTBEAT_TIMEOUT_MS,
    30000,
    'HEARTBEAT_TIMEOUT_MS',
    errors,
  );

  const jwtTtlSeconds = parsePositiveInt(
    env.JWT_TTL_SECONDS,
    3600,
    'JWT_TTL_SECONDS',
    errors,
  );

  // Closed by default in production: a self-hosted instance must opt in
  // explicitly rather than discovering that anyone can create an account.
  const allowRegistration = parseBoolean(
    env.ALLOW_REGISTRATION,
    !isProduction,
    'ALLOW_REGISTRATION',
    errors,
  );

  const registrationLimitPerHour = parsePositiveInt(
    env.REGISTRATION_LIMIT_PER_HOUR,
    10,
    'REGISTRATION_LIMIT_PER_HOUR',
    errors,
  );

  const adminEmails = parseAdminEmails(env.ADMIN_EMAILS, errors);

  const taskLeaseTtlSeconds = parsePositiveInt(
    env.TASK_LEASE_TTL_SECONDS,
    300,
    'TASK_LEASE_TTL_SECONDS',
    errors,
  );

  const stream = loadStreamConfig(env, errors);

  if (errors.length > 0) {
    throw new ConfigurationError(
      `Invalid configuration:\n  - ${errors.join('\n  - ')}`,
    );
  }

  return Object.freeze({
    httpPort,
    wsHost: env.WS_HOST?.trim() || (isProduction ? '0.0.0.0' : '127.0.0.1'),
    wsPort,
    wsPath: env.WS_PATH?.trim() || '/v1/agent/socket',
    corsOrigins: Object.freeze(corsOrigins),
    databaseUrl,
    jwt: Object.freeze({
      secret: jwtSecret,
      ttlSeconds: jwtTtlSeconds,
      issuer: env.JWT_ISSUER?.trim() || 'luxray-api',
      audience: env.JWT_AUDIENCE?.trim() || 'luxray-dashboard',
    }),
    maxAgentsPerWorkspace,
    heartbeatTimeoutMs,
    allowRegistration,
    registrationLimitPerHour,
    adminEmails: Object.freeze(adminEmails),
    taskLeaseTtlSeconds,
    stream,
    isProduction,
  });
}

/**
 * Stream settings.
 *
 * Same env keys and the same rules as `streamConfigFromEnv` in
 * `@luxray/streaming` (used by the agent), kept local because the API compiles
 * under a CommonJS test runtime that cannot load that ESM package. Both sides
 * have tests for the same table of cases.
 */
function loadStreamConfig(
  env: NodeJS.ProcessEnv,
  errors: string[],
): StreamConfig {
  const rawUrl = (
    env.EVENT_BROKER_URL ??
    env.KAFKA_BROKER_URL ??
    'http://127.0.0.1:8080'
  ).trim();

  let url = 'http://127.0.0.1:8080';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      errors.push(
        `EVENT_BROKER_URL must use http or https (received "${parsed.protocol}").`,
      );
    } else {
      url = parsed.toString().replace(/\/+$/, '');
    }
  } catch {
    errors.push(
      `EVENT_BROKER_URL must be an absolute http(s) URL (received "${rawUrl}").`,
    );
  }

  const apiKey = (env.EVENT_BROKER_API_KEY ?? env.KAFKA_API_KEY ?? '').trim();
  if (apiKey.length === 0) {
    errors.push(
      'EVENT_BROKER_API_KEY is required for the event-broker transport. ' +
        'Ask the operator for a client key and set it in the environment.',
    );
  }

  return Object.freeze({
    url,
    apiKey,
    clientId:
      env.EVENT_BROKER_CLIENT_ID?.trim() ||
      env.KAFKA_CLIENT_ID?.trim() ||
      'luxray-api',
    connectionTimeoutMs: parsePositiveSetting(
      env.EVENT_BROKER_TIMEOUT_MS,
      5_000,
      'EVENT_BROKER_TIMEOUT_MS',
      errors,
    ),
    retryCount: parseNonNegativeSetting(
      env.EVENT_BROKER_RETRIES,
      2,
      'EVENT_BROKER_RETRIES',
      errors,
    ),
    pollIntervalMs: parsePositiveSetting(
      env.EVENT_BROKER_POLL_INTERVAL_MS,
      250,
      'EVENT_BROKER_POLL_INTERVAL_MS',
      errors,
    ),
    pollBatchSize: parsePositiveSetting(
      env.EVENT_BROKER_POLL_BATCH,
      100,
      'EVENT_BROKER_POLL_BATCH',
      errors,
    ),
    ackTimeoutMs: parsePositiveSetting(
      env.EVENT_BROKER_ACK_TIMEOUT_MS,
      60_000,
      'EVENT_BROKER_ACK_TIMEOUT_MS',
      errors,
    ),
  });
}
