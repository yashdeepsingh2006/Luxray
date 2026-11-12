export interface JsonParseResult {
  readonly isValidJson: boolean;
  readonly isEmpty: boolean;
  readonly isNonJsonContentType: boolean;
  readonly isPayloadTooLarge: boolean;
  readonly data?: unknown;
  readonly error?: string;
  readonly rawSnippet?: string;
}

/**
 * Validates Content-Type headers and safely parses JSON payloads within strict size boundaries.
 */
export class ContentDetector {
  /**
   * Checks whether a Content-Type or MIME type header indicates a JSON format.
   */
  public static isJsonMimeType(contentType?: string): boolean {
    if (!contentType) return false;
    const lower = contentType.toLowerCase().split(';')[0]?.trim() ?? '';
    return (
      lower === 'application/json' ||
      lower.endsWith('+json') ||
      lower === 'text/json' ||
      lower === 'text/x-json'
    );
  }

  /**
   * Safely attempts to parse raw payload strings with size boundary checks.
   */
  public static parseJson(
    payload?: string | null,
    contentType?: string,
    maxPayloadSizeBytes = 5 * 1024 * 1024 // 5MB
  ): JsonParseResult {
    if (payload === null || payload === undefined || payload.trim() === '') {
      return {
        isValidJson: false,
        isEmpty: true,
        isNonJsonContentType: false,
        isPayloadTooLarge: false,
      };
    }

    // Check payload size boundary
    const byteLength = Buffer.byteLength(payload, 'utf-8');
    if (byteLength > maxPayloadSizeBytes) {
      return {
        isValidJson: false,
        isEmpty: false,
        isNonJsonContentType: false,
        isPayloadTooLarge: true,
        error: `Payload size (${byteLength} bytes) exceeds limit of ${maxPayloadSizeBytes} bytes`,
        rawSnippet: payload.slice(0, 100),
      };
    }

    // If explicit Content-Type is provided and definitely not JSON (e.g. text/html, image/png)
    if (contentType && !this.isJsonMimeType(contentType)) {
      return {
        isValidJson: false,
        isEmpty: false,
        isNonJsonContentType: true,
        isPayloadTooLarge: false,
        error: `Content-Type '${contentType}' is not a recognized JSON MIME type`,
        rawSnippet: payload.slice(0, 100),
      };
    }

    try {
      const parsed = JSON.parse(payload);
      return {
        isValidJson: true,
        isEmpty: false,
        isNonJsonContentType: false,
        isPayloadTooLarge: false,
        data: parsed,
        rawSnippet: payload.slice(0, 100),
      };
    } catch (err) {
      return {
        isValidJson: false,
        isEmpty: false,
        isNonJsonContentType: false,
        isPayloadTooLarge: false,
        error: err instanceof Error ? err.message : String(err),
        rawSnippet: payload.slice(0, 100),
      };
    }
  }
}

