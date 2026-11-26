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

import * as fs from 'node:fs';
import * as path from 'node:path';
import { rootCertificates } from 'node:tls';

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
   * Kafka transport. Required, not optional: task commands, agent reports and
   * crawl results travel over it, so a control plane without a broker can
   * accept work that no agent will ever see.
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
    errors.push(`${name} must be an integer between 1 and 65535 (received "${value}").`);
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
  errors.push(`${name} must be one of true/false/1/0/yes/no (received "${value}").`);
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

function parseOrigins(value: string | undefined, isProduction: boolean, errors: string[]): string[] {
  if (!value || value.trim() === '') {
    if (isProduction) {
      errors.push('CORS_ORIGINS is required in production. Wildcard origins are not permitted.');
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
export function loadConfig(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): AppConfig {
  const errors: string[] = [];
  const isProduction = env.NODE_ENV === 'production';

  const httpPort = parsePositiveInt(env.HTTP_PORT ?? env.PORT, 4000, 'HTTP_PORT', errors);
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

  const jwtTtlSeconds = parsePositiveInt(env.JWT_TTL_SECONDS, 3600, 'JWT_TTL_SECONDS', errors);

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

  const stream = loadStreamConfig(env, errors, cwd);

  if (errors.length > 0) {
    throw new ConfigurationError(`Invalid configuration:\n  - ${errors.join('\n  - ')}`);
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
  cwd: string,
): StreamConfig {
  const rawBrokers = env.KAFKA_BROKERS ?? env.KAFKA_HOST ?? '127.0.0.1:9092';
  const brokers = rawBrokers
    .split(',')
    .map((broker) => broker.trim())
    .filter((broker) => broker.length > 0);

  if (brokers.length === 0) {
    errors.push('KAFKA_BROKERS is set but lists no broker address.');
  }

  const saslUser = env.KAFKA_SASL_USERNAME ?? env.KAFKA_USER ?? env.KAFKA_USERNAME;
  const saslPassword = env.KAFKA_SASL_PASSWORD ?? env.KAFKA_PASS ?? env.KAFKA_PASSWORD;
  let sasl: StreamConfig['sasl'] = null;
  if (saslUser && saslPassword) {
    const mechanism = (env.KAFKA_SASL_MECHANISM ?? 'scram-sha-512').toLowerCase();
    if (mechanism !== 'plain' && mechanism !== 'scram-sha-256' && mechanism !== 'scram-sha-512') {
      errors.push(
        `KAFKA_SASL_MECHANISM must be plain, scram-sha-256 or scram-sha-512 (received "${mechanism}").`,
      );
    } else {
      sasl = { mechanism: mechanism as any, username: saslUser, password: saslPassword };
    }
  }

  // Resolve SSL: explicit setting, or auto-detect based on SASL/remote host.
  let ssl: StreamConfig['ssl'] = false;
  let sslEnabled = false;
  if (env.KAFKA_SSL?.toLowerCase() === 'false') {
    sslEnabled = false;
  } else if (env.KAFKA_SSL?.toLowerCase() === 'true') {
    sslEnabled = true;
  } else {
    const isRemote = brokers.some((b) => !b.startsWith('127.0.0.1') && !b.startsWith('localhost'));
    sslEnabled = sasl !== null || isRemote;
  }

  if (sslEnabled) {
    const ca = resolveKafkaCa(env, cwd, errors);
    // Brokers such as Aiven present a certificate signed by their own CA. The
    // system roots stay in the bundle so switching to a public-CA broker does
    // not require another change.
    ssl = ca === null ? true : { ca: [...rootCertificates, ca], rejectUnauthorized: true };
  }

  return Object.freeze({
    brokers: Object.freeze(
      brokers.length > 0 ? brokers : ['127.0.0.1:9092'],
    ) as readonly string[],
    clientId: env.KAFKA_CLIENT_ID?.trim() || 'luxray-api',
    ssl,
    sasl: sasl === null ? null : Object.freeze(sasl),
    connectionTimeoutMs: 5_000,
    retryCount: 2,
    topicPartitions: parsePositiveInt(
      env.KAFKA_TOPIC_PARTITIONS,
      3,
      'KAFKA_TOPIC_PARTITIONS',
      errors,
    ),
    replicationFactor: parsePositiveInt(
      env.KAFKA_REPLICATION_FACTOR,
      1,
      'KAFKA_REPLICATION_FACTOR',
      errors,
    ),
  });
}

/** CA file names auto-detected next to the process or at the repository root. */
const KAFKA_CA_FILE_NAMES = [
  'ca.pem',
  'ca.crt',
  'cl.pem',
  'cl.crt',
  'certificate.pem',
  'certificate.crt',
] as const;

function readCaFile(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Resolves the broker CA bundle.
 *
 * `KAFKA_SSL_CA` may contain the PEM itself or point at a file. When it is
 * unset, common CA file names are picked up from the working directory and the
 * repository root, matching the agent's behaviour. Returning null means "use
 * the system roots only", which is correct for public-CA brokers.
 */
function resolveKafkaCa(
  env: NodeJS.ProcessEnv,
  cwd: string,
  errors: string[],
): string | null {
  const explicit = env.KAFKA_SSL_CA?.trim();
  if (explicit) {
    if (explicit.includes('BEGIN CERTIFICATE')) return explicit;

    const filePath = path.resolve(cwd, explicit);
    const contents = readCaFile(filePath);
    if (contents === null) {
      errors.push(
        `KAFKA_SSL_CA points to "${explicit}", but that file could not be read.`,
      );
      return null;
    }
    return contents;
  }

  for (const directory of [cwd, path.resolve(cwd, '..', '..')]) {
    for (const name of KAFKA_CA_FILE_NAMES) {
      const contents = readCaFile(path.join(directory, name));
      if (contents !== null) return contents;
    }
  }

  return null;
}
