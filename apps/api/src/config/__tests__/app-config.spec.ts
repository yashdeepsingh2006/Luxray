import { ConfigurationError, loadConfig } from '../app-config';

const baseEnv = {
  DATABASE_URL: 'postgres://user:pass@localhost:5433/luxray',
  JWT_SECRET: 'a'.repeat(48),
  EVENT_BROKER_API_KEY: 'eb_live_test',
} as NodeJS.ProcessEnv;

describe('loadConfig', () => {
  it('applies documented defaults', () => {
    const config = loadConfig({ ...baseEnv });
    expect(config.httpPort).toBe(4000);
    expect(config.wsPort).toBe(4001);
    expect(config.wsPath).toBe('/v1/agent/socket');
    expect(config.jwt.ttlSeconds).toBe(3600);
  });

  it('requires DATABASE_URL', () => {
    expect(() => loadConfig({ ...baseEnv, DATABASE_URL: '' })).toThrow(
      ConfigurationError,
    );
  });

  it('requires a JWT secret with at least 32 bytes', () => {
    expect(() => loadConfig({ ...baseEnv, JWT_SECRET: 'too-short' })).toThrow(
      /JWT_SECRET/,
    );
  });

  it('rejects identical HTTP and WS ports', () => {
    expect(() => loadConfig({ ...baseEnv, PORT: '4001' })).toThrow(
      /must differ/,
    );
  });

  it('rejects wildcard CORS in production', () => {
    expect(() =>
      loadConfig({ ...baseEnv, NODE_ENV: 'production', CORS_ORIGINS: '*' }),
    ).toThrow(/CORS_ORIGINS/);
  });

  it('parses an explicit origin allow-list', () => {
    const config = loadConfig({
      ...baseEnv,
      CORS_ORIGINS: 'https://app.luxray.dev, https://staging.luxray.dev',
    });
    expect(config.corsOrigins).toEqual([
      'https://app.luxray.dev',
      'https://staging.luxray.dev',
    ]);
  });

  it('enables registration outside production by default', () => {
    const config = loadConfig({ ...baseEnv });
    expect(config.allowRegistration).toBe(true);
    expect(config.registrationLimitPerHour).toBe(10);
  });

  it('disables registration in production unless explicitly enabled', () => {
    expect(
      loadConfig({
        ...baseEnv,
        NODE_ENV: 'production',
        CORS_ORIGINS: 'https://app.luxray.dev',
      }).allowRegistration,
    ).toBe(false);

    expect(
      loadConfig({
        ...baseEnv,
        NODE_ENV: 'production',
        CORS_ORIGINS: 'https://app.luxray.dev',
        ALLOW_REGISTRATION: 'true',
      }).allowRegistration,
    ).toBe(true);
  });

  it('rejects a non-boolean ALLOW_REGISTRATION', () => {
    expect(() =>
      loadConfig({ ...baseEnv, ALLOW_REGISTRATION: 'sometimes' }),
    ).toThrow(/ALLOW_REGISTRATION/);
  });

  it('defaults the task lease TTL to five minutes', () => {
    expect(loadConfig({ ...baseEnv }).taskLeaseTtlSeconds).toBe(300);
    expect(
      loadConfig({ ...baseEnv, TASK_LEASE_TTL_SECONDS: '45' })
        .taskLeaseTtlSeconds,
    ).toBe(45);
  });

  it('rejects a non-positive task lease TTL', () => {
    expect(() =>
      loadConfig({ ...baseEnv, TASK_LEASE_TTL_SECONDS: '0' }),
    ).toThrow(/TASK_LEASE_TTL_SECONDS/);
  });

  it('normalizes the admin allow-list', () => {
    const config = loadConfig({
      ...baseEnv,
      ADMIN_EMAILS: ' Ada@Example.com , ops@luxray.dev,ada@example.com ',
    });

    expect(config.adminEmails).toEqual(['ada@example.com', 'ops@luxray.dev']);
  });

  it('defaults the admin allow-list to empty', () => {
    expect(loadConfig({ ...baseEnv }).adminEmails).toEqual([]);
  });

  it('rejects malformed admin emails', () => {
    expect(() =>
      loadConfig({ ...baseEnv, ADMIN_EMAILS: 'ok@example.com,not-an-email' }),
    ).toThrow(/ADMIN_EMAILS/);
  });

  it('reports every problem at once', () => {
    try {
      loadConfig({});
      throw new Error('expected failure');
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain('DATABASE_URL');
      expect(message).toContain('JWT_SECRET');
    }
  });
});

describe('Event broker configuration', () => {
  const remoteEnv = {
    ...baseEnv,
    EVENT_BROKER_URL: 'https://rust-event-broker.bot-keep.xyz',
  } as NodeJS.ProcessEnv;

  it('defaults to a local broker and the API client id', () => {
    const config = loadConfig({ ...baseEnv });

    expect(config.stream.url).toBe('http://127.0.0.1:8080');
    expect(config.stream.clientId).toBe('luxray-api');
    expect(config.stream.pollIntervalMs).toBe(250);
    expect(config.stream.pollBatchSize).toBe(100);
    expect(config.stream.ackTimeoutMs).toBe(60_000);
  });

  it('requires an API key', () => {
    expect(() => loadConfig({ ...baseEnv, EVENT_BROKER_API_KEY: '' })).toThrow(
      /EVENT_BROKER_API_KEY/,
    );
  });

  it('normalizes a trailing slash off the broker URL', () => {
    const config = loadConfig({
      ...remoteEnv,
      EVENT_BROKER_URL: 'https://broker.example.com///',
    });

    expect(config.stream.url).toBe('https://broker.example.com');
  });

  it('rejects a broker URL that is not http(s)', () => {
    expect(() =>
      loadConfig({
        ...remoteEnv,
        EVENT_BROKER_URL: 'ftp://broker.example.com',
      }),
    ).toThrow(/EVENT_BROKER_URL/);
  });

  it('reads polling, retry and client settings', () => {
    const config = loadConfig({
      ...remoteEnv,
      EVENT_BROKER_CLIENT_ID: 'luxray-api-prod',
      EVENT_BROKER_TIMEOUT_MS: '2000',
      EVENT_BROKER_RETRIES: '0',
      EVENT_BROKER_POLL_INTERVAL_MS: '100',
      EVENT_BROKER_POLL_BATCH: '25',
      EVENT_BROKER_ACK_TIMEOUT_MS: '90000',
    });

    expect(config.stream.clientId).toBe('luxray-api-prod');
    expect(config.stream.connectionTimeoutMs).toBe(2_000);
    expect(config.stream.retryCount).toBe(0);
    expect(config.stream.pollIntervalMs).toBe(100);
    expect(config.stream.pollBatchSize).toBe(25);
    expect(config.stream.ackTimeoutMs).toBe(90_000);
  });

  it('binds the gateway to all interfaces by default in production', () => {
    const config = loadConfig({
      ...baseEnv,
      NODE_ENV: 'production',
      CORS_ORIGINS: 'https://app.luxray.dev',
    });

    expect(config.wsHost).toBe('0.0.0.0');
  });

  it('keeps the gateway on loopback by default outside production', () => {
    expect(loadConfig({ ...baseEnv }).wsHost).toBe('127.0.0.1');
  });

  it('rejects a non-positive polling setting', () => {
    expect(() =>
      loadConfig({ ...remoteEnv, EVENT_BROKER_POLL_INTERVAL_MS: '0' }),
    ).toThrow(/EVENT_BROKER_POLL_INTERVAL_MS/);
  });
});
