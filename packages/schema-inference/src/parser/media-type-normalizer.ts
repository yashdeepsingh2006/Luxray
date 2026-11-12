export interface NormalizedMediaType {
  readonly raw: string;
  readonly canonical: string;
  readonly isJson: boolean;
  readonly isVendorJson: boolean;
  readonly isTextual: boolean;
  readonly charset?: string;
}

/**
 * Normalizes HTTP Content-Type headers into canonical media types.
 *
 * Rules:
 * 1. Parameters (e.g. charset=utf-8, boundary=...) are stripped for grouping.
 * 2. Missing/empty Content-Type defaults to 'application/octet-stream'.
 * 3. Legacy JSON aliases (text/json, text/x-json) map to canonical 'application/json'.
 * 4. Vendor and profile-specific JSON formats (application/problem+json, application/vnd.api+json)
 *    are preserved distinctly to prevent contract cross-contamination.
 * 5. Media types are normalized to lower-case.
 */
export class MediaTypeNormalizer {
  public static normalize(contentType?: string | null): string {
    if (!contentType || contentType.trim() === '') {
      return 'application/octet-stream';
    }

    const segments = contentType.split(';');
    const primary = segments[0]?.trim().toLowerCase() ?? '';

    if (!primary) {
      return 'application/octet-stream';
    }

    // Standardize legacy JSON MIME aliases
    if (primary === 'text/json' || primary === 'text/x-json') {
      return 'application/json';
    }

    return primary;
  }

  /**
   * Checks whether a media type represents standard JSON or vendor-specific structured JSON (+json).
   */
  public static isJson(contentType?: string | null): boolean {
    const canonical = this.normalize(contentType);
    return canonical === 'application/json' || canonical.endsWith('+json');
  }

  /**
   * Checks whether a media type is a specialized vendor-specific JSON variant.
   */
  public static isVendorJson(contentType?: string | null): boolean {
    const canonical = this.normalize(contentType);
    return canonical !== 'application/json' && canonical.endsWith('+json');
  }

  /**
   * Extracts charset parameter if specified in raw header.
   */
  public static extractCharset(contentType?: string | null): string | undefined {
    if (!contentType) return undefined;
    const match = /charset\s*=\s*["']?([a-zA-Z0-9_-]+)["']?/i.exec(contentType);
    return match ? match[1]?.toLowerCase() : undefined;
  }

  /**
   * Returns a structured descriptor of the media type.
   */
  public static parse(contentType?: string | null): NormalizedMediaType {
    const raw = contentType ?? '';
    const canonical = this.normalize(raw);
    const isJson = this.isJson(raw);
    const isVendorJson = this.isVendorJson(raw);
    const isTextual =
      isJson ||
      canonical.startsWith('text/') ||
      canonical === 'application/xml' ||
      canonical.endsWith('+xml');
    const charset = this.extractCharset(raw);

    return {
      raw,
      canonical,
      isJson,
      isVendorJson,
      isTextual,
      charset,
    };
  }
}

