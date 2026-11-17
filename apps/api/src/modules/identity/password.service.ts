import * as crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt) as (
  password: crypto.BinaryLike,
  salt: crypto.BinaryLike,
  keylen: number,
  options: crypto.ScryptOptions,
) => Promise<Buffer>;

/**
 * Password hashing with scrypt (memory-hard, built into Node).
 *
 * Stored format: `scrypt$<N>$<r>$<p>$<saltBase64>$<hashBase64>`
 * Parameters are embedded so the cost can be raised later without invalidating
 * existing hashes.
 */

const SCHEME = 'scrypt';
const PARAMS = { N: 16384, r: 8, p: 1 } as const;
const KEY_LENGTH = 64;
const SALT_BYTES = 16;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 200;

export class PasswordService {
  public async hash(password: string): Promise<string> {
    this.assertAcceptable(password);
    const salt = crypto.randomBytes(SALT_BYTES);
    const derived = await scryptAsync(password, salt, KEY_LENGTH, {
      N: PARAMS.N,
      r: PARAMS.r,
      p: PARAMS.p,
    });

    return [
      SCHEME,
      PARAMS.N.toString(),
      PARAMS.r.toString(),
      PARAMS.p.toString(),
      salt.toString('base64'),
      derived.toString('base64'),
    ].join('$');
  }

  public async verify(password: string, stored: string): Promise<boolean> {
    if (typeof password !== 'string' || typeof stored !== 'string') return false;
    if (password.length === 0 || password.length > MAX_PASSWORD_LENGTH) return false;

    const parts = stored.split('$');
    if (parts.length !== 6 || parts[0] !== SCHEME) return false;

    const [, nRaw, rRaw, pRaw, saltB64, hashB64] = parts as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];

    const N = Number(nRaw);
    const r = Number(rRaw);
    const p = Number(pRaw);
    if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
    if (N > 1_048_576 || r > 32 || p > 16) return false;

    let salt: Buffer;
    let expected: Buffer;
    try {
      salt = Buffer.from(saltB64, 'base64');
      expected = Buffer.from(hashB64, 'base64');
    } catch {
      return false;
    }
    if (salt.length === 0 || expected.length === 0) return false;

    let derived: Buffer;
    try {
      derived = await scryptAsync(password, salt, expected.length, { N, r, p });
    } catch {
      return false;
    }

    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  }

  /**
   * A pre-computed hash used to burn comparable CPU time when the account does
   * not exist, so login latency cannot be used to enumerate users.
   */
  public async dummyVerify(password: string): Promise<void> {
    await scryptAsync(password, Buffer.alloc(SALT_BYTES), KEY_LENGTH, {
      N: PARAMS.N,
      r: PARAMS.r,
      p: PARAMS.p,
    });
  }

  private assertAcceptable(password: string): void {
    if (typeof password !== 'string') {
      throw new Error('Password must be a string.');
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
      throw new Error(`Password must be at most ${MAX_PASSWORD_LENGTH} characters.`);
    }
  }
}
