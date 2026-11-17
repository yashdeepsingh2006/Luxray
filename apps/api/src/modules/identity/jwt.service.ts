import * as crypto from 'node:crypto';
import type { JwtConfig } from '../../config/app-config';

/**
 * Fixed-algorithm HS256 JSON Web Token implementation.
 *
 * Deliberately not configurable: the `alg` header must be exactly `HS256` and
 * is never taken from the token to select a verification strategy. This removes
 * the classic `alg: none` / algorithm-confusion attack surface entirely.
 *
 * Uses `node:crypto` only, mirroring the project's zero-dependency serializer
 * precedent and avoiding an extra supply-chain dependency in the auth path.
 */

export interface AccessTokenClaims {
  readonly sub: string;
  readonly email: string;
  readonly iss: string;
  readonly aud: string;
  readonly iat: number;
  readonly exp: number;
}

export type JwtFailureReason =
  | 'malformed'
  | 'unsupported_algorithm'
  | 'invalid_signature'
  | 'expired'
  | 'not_yet_valid'
  | 'invalid_issuer'
  | 'invalid_audience'
  | 'invalid_claims';

export class JwtValidationError extends Error {
  constructor(
    public readonly reason: JwtFailureReason,
    message: string,
  ) {
    super(message);
    this.name = 'JwtValidationError';
  }
}

const ALGORITHM = 'HS256';
const SEGMENT_COUNT = 3;
const MAX_SEGMENT_LENGTH = 4096;
const CLOCK_SKEW_SECONDS = 30;
const SIGNATURE_BYTES = 32;

export class JwtService {
  private readonly key: Buffer;

  constructor(private readonly config: JwtConfig) {
    if (Buffer.byteLength(config.secret, 'utf8') < 32) {
      throw new Error('JWT secret must be at least 32 bytes.');
    }
    this.key = Buffer.from(config.secret, 'utf8');
  }

  public sign(
    subject: { readonly id: string; readonly email: string },
    issuedAtMs: number = Date.now(),
  ): string {
    const issuedAt = Math.floor(issuedAtMs / 1000);

    const header = { alg: ALGORITHM, typ: 'JWT' };
    const claims: AccessTokenClaims = {
      sub: subject.id,
      email: subject.email,
      iss: this.config.issuer,
      aud: this.config.audience,
      iat: issuedAt,
      exp: issuedAt + this.config.ttlSeconds,
    };

    const signingInput = `${encodeSegment(toJson(header))}.${encodeSegment(toJson(claims))}`;
    const signature = this.hmac(signingInput);

    return `${signingInput}.${signature.toString('base64url')}`;
  }

  /**
   * Verifies a token and returns its claims, or throws {@link JwtValidationError}.
   */
  public verify(token: string, nowMs: number = Date.now()): AccessTokenClaims {
    if (typeof token !== 'string' || token.length === 0 || token.length > MAX_SEGMENT_LENGTH * 4) {
      throw new JwtValidationError('malformed', 'Token is empty or oversized.');
    }

    const segments = token.split('.');
    if (segments.length !== SEGMENT_COUNT) {
      throw new JwtValidationError('malformed', 'Token must have exactly three segments.');
    }

    const [encodedHeader, encodedPayload, encodedSignature] = segments as [string, string, string];

    for (const segment of [encodedHeader, encodedPayload, encodedSignature]) {
      if (!segment || segment.length > MAX_SEGMENT_LENGTH) {
        throw new JwtValidationError('malformed', 'Token segment is empty or oversized.');
      }
    }

    const header = decodeJsonObject(encodedHeader, 'header');
    if (header['alg'] !== ALGORITHM || header['typ'] !== 'JWT') {
      throw new JwtValidationError('unsupported_algorithm', 'Unsupported token algorithm or type.');
    }

    const providedSignature = decodeSegment(encodedSignature);
    if (providedSignature.length !== SIGNATURE_BYTES) {
      throw new JwtValidationError('invalid_signature', 'Signature has an unexpected length.');
    }

    const expectedSignature = this.hmac(`${encodedHeader}.${encodedPayload}`);
    if (!crypto.timingSafeEqual(providedSignature, expectedSignature)) {
      throw new JwtValidationError('invalid_signature', 'Token signature does not match.');
    }

    const payload = decodeJsonObject(encodedPayload, 'payload');
    const claims = this.assertClaims(payload);

    const nowSeconds = Math.floor(nowMs / 1000);

    if (nowSeconds > claims.exp + CLOCK_SKEW_SECONDS) {
      throw new JwtValidationError('expired', 'Token has expired.');
    }
    if (claims.iat > nowSeconds + CLOCK_SKEW_SECONDS) {
      throw new JwtValidationError('not_yet_valid', 'Token was issued in the future.');
    }

    return claims;
  }

  private assertClaims(payload: Record<string, unknown>): AccessTokenClaims {
    const sub = payload['sub'];
    const email = payload['email'];
    const iss = payload['iss'];
    const aud = payload['aud'];
    const iat = payload['iat'];
    const exp = payload['exp'];

    if (typeof sub !== 'string' || sub.length === 0 || sub.length > 128) {
      throw new JwtValidationError('invalid_claims', 'Token subject is invalid.');
    }
    if (typeof email !== 'string' || email.length > 320) {
      throw new JwtValidationError('invalid_claims', 'Token email claim is invalid.');
    }
    if (typeof iss !== 'string') {
      throw new JwtValidationError('invalid_claims', 'Token issuer claim is missing.');
    }
    if (typeof iat !== 'number' || !Number.isFinite(iat)) {
      throw new JwtValidationError('invalid_claims', 'Token issued-at claim is invalid.');
    }
    if (typeof exp !== 'number' || !Number.isFinite(exp)) {
      throw new JwtValidationError('invalid_claims', 'Token expiry claim is invalid.');
    }

    if (iss !== this.config.issuer) {
      throw new JwtValidationError('invalid_issuer', 'Token issuer is not trusted.');
    }

    const audiences = Array.isArray(aud) ? aud : [aud];
    if (!audiences.includes(this.config.audience)) {
      throw new JwtValidationError('invalid_audience', 'Token audience is not trusted.');
    }

    return { sub, email, iss, aud: this.config.audience, iat, exp };
  }

  private hmac(signingInput: string): Buffer {
    return crypto.createHmac('sha256', this.key).update(signingInput, 'utf8').digest();
  }
}

function toJson(value: unknown): string {
  return JSON.stringify(value);
}

function encodeSegment(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function decodeSegment(segment: string): Buffer {
  try {
    return Buffer.from(segment, 'base64url');
  } catch {
    throw new JwtValidationError('malformed', 'Token segment is not valid base64url.');
  }
}

function decodeJsonObject(segment: string, label: string): Record<string, unknown> {
  const raw = decodeSegment(segment).toString('utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new JwtValidationError('malformed', `Token ${label} is not valid JSON.`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new JwtValidationError('malformed', `Token ${label} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}
