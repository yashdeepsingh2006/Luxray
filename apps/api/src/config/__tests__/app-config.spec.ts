import { ConfigurationError, loadConfig } from '../app-config';

const baseEnv = {
  DATABASE_URL: 'postgres://user:pass@localhost:5433/luxray',
  JWT_SECRET: 'a'.repeat(48),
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
    expect(() => loadConfig({ ...baseEnv, DATABASE_URL: '' })).toThrow(ConfigurationError);
  });

  it('requires a JWT secret with at least 32 bytes', () => {
    expect(() => loadConfig({ ...baseEnv, JWT_SECRET: 'too-short' })).toThrow(/JWT_SECRET/);
  });

  it('rejects identical HTTP and WS ports', () => {
    expect(() => loadConfig({ ...baseEnv, PORT: '4001' })).toThrow(/must differ/);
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
    expect(config.corsOrigins).toEqual(['https://app.luxray.dev', 'https://staging.luxray.dev']);
  });

  it('enables registration outside production by default', () => {
    const config = loadConfig({ ...baseEnv });
    expect(config.allowRegistration).toBe(true);
    expect(config.registrationLimitPerHour).toBe(10);
  });

  it('disables registration in production unless explicitly enabled', () => {
    expect(
      loadConfig({ ...baseEnv, NODE_ENV: 'production', CORS_ORIGINS: 'https://app.luxray.dev' })
        .allowRegistration,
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
    expect(() => loadConfig({ ...baseEnv, ALLOW_REGISTRATION: 'sometimes' })).toThrow(
      /ALLOW_REGISTRATION/,
    );
  });

  it('defaults the task lease TTL to five minutes', () => {
    expect(loadConfig({ ...baseEnv }).taskLeaseTtlSeconds).toBe(300);
    expect(
      loadConfig({ ...baseEnv, TASK_LEASE_TTL_SECONDS: '45' }).taskLeaseTtlSeconds,
    ).toBe(45);
  });

  it('rejects a non-positive task lease TTL', () => {
    expect(() => loadConfig({ ...baseEnv, TASK_LEASE_TTL_SECONDS: '0' })).toThrow(
      /TASK_LEASE_TTL_SECONDS/,
    );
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
      loadConfig({} as NodeJS.ProcessEnv);
      throw new Error('expected failure');
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain('DATABASE_URL');
      expect(message).toContain('JWT_SECRET');
    }
  });
});
