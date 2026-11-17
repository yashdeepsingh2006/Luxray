import * as crypto from 'node:crypto';
import { Injectable } from '@nestjs/common';

export interface GeneratedSecret {
  token: string;
  tokenHash: string;
  keyPrefix: string;
}

@Injectable()
export class AgentCryptoService {
  public static readonly TOKEN_PREFIX = 'lux_agt_';
  public static readonly ENTROPY_BYTES = 32; // 256 bits of cryptographically secure entropy
  public static readonly TOKEN_LENGTH = 8 + 64; // 'lux_agt_' (8) + 64 hex chars = 72 chars
  private static readonly HEX_REGEX = /^[a-f0-9]{64}$/i;

  /**
   * Generates a cryptographically strong 256-bit agent secret token.
   * Returns the plaintext token (returned only once to the client),
   * its SHA-256 hash (stored in DB), and safe key prefix (for display/audit).
   */
  public generateAgentSecret(): GeneratedSecret {
    const rawEntropy = crypto.randomBytes(AgentCryptoService.ENTROPY_BYTES).toString('hex');
    const token = `${AgentCryptoService.TOKEN_PREFIX}${rawEntropy}`;
    const tokenHash = this.hashToken(token);
    const keyPrefix = token.slice(0, 16); // e.g. "lux_agt_a1b2c3d4"

    return {
      token,
      tokenHash,
      keyPrefix,
    };
  }

  /**
   * Validates that an agent token adheres to strict format, prefix, length, and character specifications.
   * Prevents denial-of-service / memory exhaustion via oversized token inputs.
   */
  public isValidTokenFormat(token: unknown): token is string {
    if (typeof token !== 'string') {
      return false;
    }
    if (token.length !== AgentCryptoService.TOKEN_LENGTH) {
      return false;
    }
    if (!token.startsWith(AgentCryptoService.TOKEN_PREFIX)) {
      return false;
    }
    const hexPart = token.slice(AgentCryptoService.TOKEN_PREFIX.length);
    return AgentCryptoService.HEX_REGEX.test(hexPart);
  }

  /**
   * Computes deterministic SHA-256 hash of a validated token string.
   */
  public hashToken(token: string): string {
    if (typeof token !== 'string' || token.length > 256) {
      throw new Error('Invalid token string provided for hashing.');
    }
    return crypto.createHash('sha256').update(token, 'utf-8').digest('hex');
  }

  /**
   * Timing-safe verification comparing a user-provided token against stored hash.
   * Mitigates side-channel timing attacks.
   */
  public verifyToken(token: string, expectedHash: string): boolean {
    if (!this.isValidTokenFormat(token) || !expectedHash || typeof expectedHash !== 'string') {
      return false;
    }

    const computedHash = this.hashToken(token);
    const bufComputed = Buffer.from(computedHash, 'hex');
    const bufExpected = Buffer.from(expectedHash, 'hex');

    if (bufComputed.length !== bufExpected.length) {
      return false;
    }

    return crypto.timingSafeEqual(bufComputed, bufExpected);
  }
}
