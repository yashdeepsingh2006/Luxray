import { JwtService, JwtValidationError } from '../jwt.service';
import { testJwtConfig } from '../../../test-support/test-config';

function decodeSegment(segment: string): unknown {
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
}

function forge(header: object, payload: object, signature = ''): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  return `${encode(header)}.${encode(payload)}.${signature}`;
}

describe('JwtService', () => {
  const subject = { id: 'usr_1', email: 'user@example.com' };

  it('signs and verifies a token round-trip', () => {
    const jwt = new JwtService(testJwtConfig());
    const token = jwt.sign(subject);

    const claims = jwt.verify(token);
    expect(claims.sub).toBe('usr_1');
    expect(claims.email).toBe('user@example.com');
    expect(claims.iss).toBe('luxray-api');
    expect(claims.aud).toBe('luxray-dashboard');
    expect(claims.exp).toBeGreaterThan(claims.iat);
  });

  it('rejects a tampered payload', () => {
    const jwt = new JwtService(testJwtConfig());
    const token = jwt.sign(subject);
    const [header, , signature] = token.split('.');

    const tampered = forge(decodeSegment(header!) as object, {
      sub: 'usr_evil',
      email: 'evil@example.com',
      iss: 'luxray-api',
      aud: 'luxray-dashboard',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    }, signature);

    expect(() => jwt.verify(tampered)).toThrow(JwtValidationError);
  });

  it('rejects alg: none', () => {
    const jwt = new JwtService(testJwtConfig());
    const token = forge(
      { alg: 'none', typ: 'JWT' },
      {
        sub: 'usr_1',
        email: 'user@example.com',
        iss: 'luxray-api',
        aud: 'luxray-dashboard',
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      'A'.repeat(43),
    );

    try {
      jwt.verify(token);
      throw new Error('expected rejection');
    } catch (err) {
      expect(err).toBeInstanceOf(JwtValidationError);
      expect((err as JwtValidationError).reason).toBe('unsupported_algorithm');
    }
  });

  it('rejects a token signed with a different secret', () => {
    const signer = new JwtService(testJwtConfig({ secret: 'a-completely-different-secret-value-32b' }));
    const verifier = new JwtService(testJwtConfig());
    expect(() => verifier.verify(signer.sign(subject))).toThrow(JwtValidationError);
  });

  it('rejects an expired token', () => {
    const jwt = new JwtService(testJwtConfig());
    const token = jwt.sign(subject, Date.now() - 7200_000);
    try {
      jwt.verify(token);
      throw new Error('expected rejection');
    } catch (err) {
      expect((err as JwtValidationError).reason).toBe('expired');
    }
  });

  it('rejects an untrusted issuer or audience', () => {
    const issuer = new JwtService(testJwtConfig({ issuer: 'someone-else' }));
    expect(() => new JwtService(testJwtConfig()).verify(issuer.sign(subject))).toThrow(
      /issuer|signature/i,
    );

    const audience = new JwtService(testJwtConfig({ audience: 'another-app' }));
    expect(() => new JwtService(testJwtConfig()).verify(audience.sign(subject))).toThrow(
      /audience|signature/i,
    );
  });

  it('rejects malformed token shapes', () => {
    const jwt = new JwtService(testJwtConfig());
    for (const token of ['', 'a', 'a.b', 'a.b.c.d', 'not.a.token']) {
      expect(() => jwt.verify(token)).toThrow(JwtValidationError);
    }
  });

  it('requires a secret of at least 32 bytes', () => {
    expect(() => new JwtService(testJwtConfig({ secret: 'short' }))).toThrow(/32 bytes/);
  });
});
