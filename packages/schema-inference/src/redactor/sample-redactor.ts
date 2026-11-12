export interface RedactionOptions {
  /**
   * Additional regex patterns or string names indicating sensitive fields.
   */
  readonly sensitiveFieldPatterns?: readonly (RegExp | string)[];

  /**
   * Additional regex patterns indicating sensitive string values (e.g. tokens, keys).
   */
  readonly sensitiveValuePatterns?: readonly RegExp[];

  /**
   * Placeholder string for redacted values (default: '[REDACTED]').
   */
  readonly redactionMask?: string;

  /**
   * Custom hook for redaction decisions.
   */
  readonly customRedactor?: (fieldName: string | undefined, value: unknown) => unknown;
}

const DEFAULT_SENSITIVE_FIELD_NAMES: readonly RegExp[] = [
  /password/i,
  /passphrase/i,
  /(?:^|[-_])passwd(?:$|[-_])/i,
  /(?:^|[-_])pwd(?:$|[-_])/i,
  /secret/i,
  /token/i,
  /authorization/i,
  /(?:^|[-_])auth(?:$|[-_])/i,
  /bearer/i,
  /api[-_]?key/i,
  /cookie/i,
  /set[-_]?cookie/i,
  /session/i,
  /session[-_]?id/i,
  /jwt/i,
  /private[-_]?key/i,
  /(?:^|[-_])ssn(?:$|[-_])/i,
  /social[-_]?sec(urity)?/i,
  /credit[-_]?card/i,
  /card[-_]?(?:num(?:ber)?|no)/i,
  /cvv/i,
  /cvc/i,
  /(?:^|[-_])pin(?:$|[-_])/i,
  /access[-_]?key/i,
  /client[-_]?secret/i,
];

const DEFAULT_SENSITIVE_VALUE_PATTERNS: readonly RegExp[] = [
  // JWT tokens: 3 base64 segments
  /^ey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/,
  // Bearer authentication tokens
  /^Bearer\s+[A-Za-z0-9\-._~+/]+=*$/i,
  // Basic authentication credentials
  /^Basic\s+[A-Za-z0-9+/=]{8,}$/i,
  // Stripe API keys (sk_live_..., pk_test_...)
  /^(?:sk|pk)_(?:test|live)_[0-9a-zA-Z]{24,}$/,
  // GitHub access tokens (ghp_..., gho_..., etc.)
  /^gh[pousr]_[0-9a-zA-Z]{36,}$/,
  // AWS Access Key ID
  /^(?:AKIA|ABIA|ACCA|ASIA)[0-9A-Z]{16}$/,
  // Private key blocks
  /-----BEGIN\s+(?:RSA\s+)?PRIVATE\s+KEY-----/i,
  // Credit card number pattern (13-19 digits with optional hyphens/spaces)
  /^(?:\d{4}[-\s]?){3}\d{1,4}$/,
];

/**
 * Defensive heuristic credential and PII redaction for sample values and payload snippets.
 *
 * Design constraints:
 * - Operates under a fail-closed policy: unexpected errors result in redaction rather than raw data emission.
 * - Preserves structural AST schema inference (types, nullability, optionality) while masking retained sample values.
 * - Does not claim absolute zero-leak protection against arbitrary custom obfuscation; provides defense-in-depth.
 */
export class SampleRedactor {
  private readonly fieldPatterns: readonly RegExp[];
  private readonly valuePatterns: readonly RegExp[];
  private readonly redactionMask: string;
  private readonly customRedactor?: (fieldName: string | undefined, value: unknown) => unknown;

  constructor(options?: RedactionOptions) {
    this.redactionMask = options?.redactionMask ?? '[REDACTED]';
    this.customRedactor = options?.customRedactor;

    const extraFields = (options?.sensitiveFieldPatterns ?? []).map((p) =>
      typeof p === 'string' ? new RegExp(p, 'i') : p
    );
    this.fieldPatterns = [...DEFAULT_SENSITIVE_FIELD_NAMES, ...extraFields];

    this.valuePatterns = [
      ...DEFAULT_SENSITIVE_VALUE_PATTERNS,
      ...(options?.sensitiveValuePatterns ?? []),
    ];
  }

  /**
   * Checks whether a field name denotes sensitive content.
   */
  public isSensitiveFieldName(name?: string): boolean {
    if (!name) return false;
    return this.fieldPatterns.some((regex) => regex.test(name));
  }

  /**
   * Checks whether a value matches known credential or token formats.
   */
  public isSensitiveValue(value: unknown): boolean {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    return this.valuePatterns.some((regex) => regex.test(trimmed));
  }

  /**
   * Returns a sanitized sample value. If sensitive or on failure, fails closed with redaction mask.
   */
  public sanitizeSampleValue(fieldName: string | undefined, value: unknown): unknown {
    try {
      if (this.customRedactor) {
        const custom = this.customRedactor(fieldName, value);
        if (custom !== value) {
          return custom;
        }
      }

      if (this.isSensitiveFieldName(fieldName) || this.isSensitiveValue(value)) {
        return this.redactionMask;
      }

      return value;
    } catch {
      // Fail closed on any redaction error
      return this.redactionMask;
    }
  }

  /**
   * Redacts sensitive information from raw request/response payloads before storing sample snippets.
   * Fails closed if any parsing or traversal error occurs.
   */
  public sanitizePayloadString(
    rawPayload?: string | null,
    maxSnippetLength = 100
  ): string {
    if (!rawPayload || rawPayload.trim() === '') {
      return '';
    }

    try {
      // Attempt JSON parsing and recursive structural redaction
      const parsed = JSON.parse(rawPayload);
      const visited = new Set<unknown>();
      const sanitized = this.redactObjectRecursive(parsed, undefined, visited);
      const stringified = JSON.stringify(sanitized);
      return stringified.length > maxSnippetLength
        ? stringified.slice(0, maxSnippetLength)
        : stringified;
    } catch {
      // Non-JSON or malformed payload: apply regex-based token & credential mask
      try {
        let sanitized = rawPayload
          .replace(/(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, `$1${this.redactionMask}`)
          .replace(/(Basic\s+)[A-Za-z0-9+/=]+/gi, `$1${this.redactionMask}`)
          .replace(
            /(["']?(?:password|token|secret|apiKey|api_key|access_key)["']?\s*[:=]\s*["']?)[^"',}\s]+/gi,
            `$1${this.redactionMask}`
          );

        return sanitized.length > maxSnippetLength
          ? sanitized.slice(0, maxSnippetLength)
          : sanitized;
      } catch {
        // Complete fail-closed fallback
        return this.redactionMask;
      }
    }
  }

  private redactObjectRecursive(
    val: unknown,
    keyName?: string,
    visited = new Set<unknown>()
  ): unknown {
    if (val === null || val === undefined) return val;

    // Check custom redactor
    if (this.customRedactor) {
      try {
        const custom = this.customRedactor(keyName, val);
        if (custom !== val) return custom;
      } catch {
        return this.redactionMask;
      }
    }

    // Direct field name or value match
    if (this.isSensitiveFieldName(keyName) || this.isSensitiveValue(val)) {
      return this.redactionMask;
    }

    // Circular reference protection
    if (typeof val === 'object') {
      if (visited.has(val)) {
        return '[CIRCULAR]';
      }
      visited.add(val);
    }

    if (Array.isArray(val)) {
      return val.map((item) => this.redactObjectRecursive(item, keyName, visited));
    }

    if (typeof val === 'object') {
      const obj = val as Record<string, unknown>;
      const result: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        result[k] = this.redactObjectRecursive(v, k, visited);
      }
      return result;
    }

    return val;
  }
}
