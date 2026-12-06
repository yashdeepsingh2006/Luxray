import type { AppConfig, JwtConfig } from '../config/app-config';

export const TEST_JWT_SECRET = 'test-secret-that-is-at-least-32-bytes-long!';

export function testJwtConfig(overrides: Partial<JwtConfig> = {}): JwtConfig {
  return {
    secret: TEST_JWT_SECRET,
    ttlSeconds: 3600,
    issuer: 'luxray-api',
    audience: 'luxray-dashboard',
    ...overrides,
  };
}

/**
 * Stream settings for tests. Nothing connects to a broker unless a test
 * deliberately starts an integration run, so the address is irrelevant here.
 */
export function testStreamConfig(): AppConfig['stream'] {
  return {
    url: 'http://127.0.0.1:8080',
    apiKey: 'eb_live_test',
    clientId: 'luxray-api-test',
    connectionTimeoutMs: 1_000,
    retryCount: 1,
    pollIntervalMs: 250,
    pollBatchSize: 100,
    ackTimeoutMs: 60_000,
  };
}

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    httpPort: 4000,
    wsHost: '127.0.0.1',
    wsPort: 4001,
    wsPath: '/v1/agent/socket',
    corsOrigins: ['http://localhost:3000'],
    databaseUrl: 'postgres://test',
    jwt: testJwtConfig(),
    maxAgentsPerWorkspace: 100,
    heartbeatTimeoutMs: 30_000,
    allowRegistration: true,
    registrationLimitPerHour: 10,
    adminEmails: [],
    taskLeaseTtlSeconds: 300,
    stream: testStreamConfig(),
    isProduction: false,
    ...overrides,
  };
}
