import type { CDPSession } from 'playwright';
import type { CDPGetResponseBodyResult } from '../cdp/cdp-events.js';

export interface BodyResolverOptions {
  /**
   * Maximum body size in bytes to store. Bodies larger than this will be truncated.
   * Default: 2MB (2,097,152 bytes)
   */
  maxBodySizeBytes?: number;
  /**
   * Maximum timeout in milliseconds to wait for CDP response body.
   * Default: 3000ms
   */
  timeoutMs?: number;
}

export interface ResolvedBody {
  body: string | null;
  bodyEncoding: 'utf-8' | 'base64';
  bodyTruncated: boolean;
}

/**
 * Safely retrieves and bounds HTTP response bodies through Chrome DevTools Protocol.
 */
export class ResponseBodyResolver {
  private readonly maxBodySizeBytes: number;
  private readonly timeoutMs: number;

  constructor(options?: BodyResolverOptions) {
    this.maxBodySizeBytes = options?.maxBodySizeBytes ?? 2 * 1024 * 1024; // 2MB
    this.timeoutMs = options?.timeoutMs ?? 3000;
  }

  /**
   * Attempts to retrieve the response body for a completed request.
   * Never throws; returns null body gracefully on any failure.
   */
  public async resolve(
    cdpSession: CDPSession,
    requestId: string,
    mimeType?: string
  ): Promise<ResolvedBody> {
    try {
      const getBodyPromise = cdpSession.send('Network.getResponseBody', {
        requestId,
      }) as Promise<CDPGetResponseBodyResult>;

      let timer: NodeJS.Timeout | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Timeout (${this.timeoutMs}ms) retrieving response body for ${requestId}`));
        }, this.timeoutMs);
      });

      const result = await Promise.race([getBodyPromise, timeoutPromise]).finally(() => {
        if (timer) clearTimeout(timer);
      });

      if (!result || typeof result.body !== 'string' || result.body.length === 0) {
        return { body: null, bodyEncoding: 'utf-8', bodyTruncated: false };
      }

      let content = result.body;
      let encoding: 'utf-8' | 'base64' = result.base64Encoded ? 'base64' : 'utf-8';

      // If base64-encoded text or json, decode to utf-8 if possible
      if (result.base64Encoded && this.isTextualMimeType(mimeType)) {
        try {
          content = Buffer.from(content, 'base64').toString('utf-8');
          encoding = 'utf-8';
        } catch {
          // Keep base64 if decoding fails
        }
      }

      // Check and enforce size bounds
      const byteLength = Buffer.byteLength(content, encoding === 'base64' ? 'base64' : 'utf-8');
      if (byteLength > this.maxBodySizeBytes) {
        // Truncate safely
        const truncated = content.slice(0, this.maxBodySizeBytes);
        return {
          body: truncated,
          bodyEncoding: encoding,
          bodyTruncated: true,
        };
      }

      return {
        body: content,
        bodyEncoding: encoding,
        bodyTruncated: false,
      };
    } catch {
      // Body retrieval can fail naturally for redirects, 204/304, aborted requests, or cached responses.
      return { body: null, bodyEncoding: 'utf-8', bodyTruncated: false };
    }
  }

  private isTextualMimeType(mimeType?: string): boolean {
    if (!mimeType) return false;
    const lower = mimeType.toLowerCase();
    return (
      lower.includes('json') ||
      lower.includes('text') ||
      lower.includes('javascript') ||
      lower.includes('xml') ||
      lower.includes('html') ||
      lower.includes('graphql')
    );
  }
}
