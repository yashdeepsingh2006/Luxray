import { ConfigurationError, loadConfig } from '../app-config';

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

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

describe('Kafka TLS configuration', () => {
  const pem = '-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----';
  let cwd: string;

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'luxray-config-'));
  });

  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  const remoteEnv = {
    ...baseEnv,
    KAFKA_BROKERS: 'broker.example.com:9092',
  } as NodeJS.ProcessEnv;

  it('trusts a CA supplied as a PEM string', () => {
    const config = loadConfig({ ...remoteEnv, KAFKA_SSL_CA: pem }, cwd);

    expect(config.stream.ssl).toMatchObject({ rejectUnauthorized: true });
    expect((config.stream.ssl as { ca: string[] }).ca).toContain(pem);
  });

  it('trusts a CA supplied as a file path', () => {
    const caPath = path.join(cwd, 'aiven-ca.pem');
    fs.writeFileSync(caPath, pem);

    const config = loadConfig({ ...remoteEnv, KAFKA_SSL_CA: caPath }, cwd);

    expect((config.stream.ssl as { ca: string[] }).ca).toContain(pem);
  });

  it('auto-detects ca.pem in the working directory', () => {
    fs.writeFileSync(path.join(cwd, 'ca.pem'), pem);

    const config = loadConfig(remoteEnv, cwd);

    expect((config.stream.ssl as { ca: string[] }).ca).toContain(pem);
  });

  it('fails when an explicit CA path cannot be read', () => {
    expect(() =>
      loadConfig({ ...remoteEnv, KAFKA_SSL_CA: 'missing-ca.pem' }, cwd),
    ).toThrow(/KAFKA_SSL_CA/);
  });

  it('keeps TLS off for a local broker even when a CA file exists', () => {
    fs.writeFileSync(path.join(cwd, 'ca.pem'), pem);

    const config = loadConfig({ ...baseEnv, KAFKA_BROKERS: '127.0.0.1:9092' }, cwd);

    expect(config.stream.ssl).toBe(false);
  });

  it('reads topic partitions and replication factor', () => {
    const config = loadConfig(
      {
        ...remoteEnv,
        KAFKA_TOPIC_PARTITIONS: '6',
        KAFKA_REPLICATION_FACTOR: '3',
      },
      cwd,
    );

    expect(config.stream.topicPartitions).toBe(6);
    expect(config.stream.replicationFactor).toBe(3);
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

  it('rejects a non-positive replication factor', () => {
    expect(() =>
      loadConfig({ ...remoteEnv, KAFKA_REPLICATION_FACTOR: '0' }, cwd),
    ).toThrow(/KAFKA_REPLICATION_FACTOR/);
  });
});
