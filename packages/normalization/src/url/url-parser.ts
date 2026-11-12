import type { ParsedUrl } from './types.js';

const DUMMY_BASE = 'http://localhost';

/**
 * Safely decodes a URI component without throwing on malformed sequences.
 */
export function safeDecodeURIComponent(component: string): string {
  try {
    return decodeURIComponent(component);
  } catch {
    return component;
  }
}

/**
 * Robust, deterministic URL parser and sanitizer.
 * Complies with RFC 3986 URL semantics and normalizes whitespace, repeated slashes,
 * trailing slashes, and casing.
 */
export class UrlParser {
  /**
   * Parses an absolute or relative URL into a structured ParsedUrl entity.
   */
  public static parse(inputUrl: string): ParsedUrl {
    const raw = inputUrl.trim();
    let urlObj: URL;
    let isRelative = false;

    try {
      urlObj = new URL(raw);
    } catch {
      // Input might be a relative path like "/api/users/123?page=1"
      try {
        urlObj = new URL(raw.startsWith('/') ? raw : `/${raw}`, DUMMY_BASE);
        isRelative = true;
      } catch {
        // Fallback for severely malformed strings
        urlObj = new URL('/', DUMMY_BASE);
        isRelative = true;
      }
    }

    const protocol = isRelative ? '' : urlObj.protocol.toLowerCase();
    const hostname = isRelative ? '' : urlObj.hostname.toLowerCase();
    const port = isRelative ? '' : urlObj.port;

    // Build canonical origin
    let origin = '';
    if (!isRelative && hostname) {
      const hasDefaultPort =
        (protocol === 'http:' && (port === '80' || port === '')) ||
        (protocol === 'https:' && (port === '443' || port === ''));

      origin = hasDefaultPort || !port
        ? `${protocol}//${hostname}`
        : `${protocol}//${hostname}:${port}`;
    }

    // Process pathname: split into clean segments, collapsing empty ones
    const rawPath = urlObj.pathname;
    const splitSegments = rawPath.split('/');
    const cleanSegments: string[] = [];

    for (const segment of splitSegments) {
      if (segment.length > 0) {
        cleanSegments.push(safeDecodeURIComponent(segment));
      }
    }

    // Build canonical clean path (strip trailing slash unless root)
    const cleanPath = cleanSegments.length === 0 ? '/' : `/${cleanSegments.join('/')}`;

    // Extract query parameters
    const searchParams = new Map<string, string[]>();
    for (const [key, value] of urlObj.searchParams.entries()) {
      // Normalize array-bracket notation in key: "filter[]" -> "filter"
      const normalizedKey = key.endsWith('[]') ? key.slice(0, -2) : key;
      const existing = searchParams.get(normalizedKey);
      if (existing) {
        existing.push(value);
      } else {
        searchParams.set(normalizedKey, [value]);
      }
    }

    const fragment = urlObj.hash ? urlObj.hash.slice(1) : undefined;

    return {
      rawUrl: raw,
      protocol,
      hostname,
      port,
      origin,
      rawPath,
      cleanPath,
      segments: cleanSegments,
      searchParams,
      fragment,
    };
  }
}

