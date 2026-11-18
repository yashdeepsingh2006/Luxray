/**
 * URL canonicalization for deterministic crawls.
 *
 * Two spellings of the same resource must map to one string, otherwise the
 * frontier grows with duplicates and the same page is fetched repeatedly. The
 * rules here are deliberately conservative and documented: anything they drop
 * is either meaningless to an origin server or is a known tracking parameter.
 */

const DEFAULT_PORTS: Record<string, string> = {
  'http:': '80',
  'https:': '443',
};

/**
 * Query parameters that identify a campaign, not a resource. Removing them
 * keeps `?utm_source=x` from being crawled as a separate page from `/`.
 */
const TRACKING_PARAM_PREFIXES = ['utm_'];
const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'mc_cid', 'mc_eid', 'igshid']);

export interface CanonicalizeOptions {
  /** Base used to resolve relative URLs. Omit for absolute-only input. */
  readonly base?: string;
}

/**
 * Returns the canonical absolute form of an http(s) URL, or null when the input
 * is not an http(s) URL (mailto:, javascript:, data:, malformed...).
 */
export function canonicalizeUrl(raw: string, options?: CanonicalizeOptions): string | null {
  let parsed: URL;
  try {
    parsed = options?.base ? new URL(raw, options.base) : new URL(raw);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

  const url = new URL(parsed.toString());
  url.protocol = url.protocol.toLowerCase();
  url.hostname = url.hostname.toLowerCase();
  url.hash = '';

  // `URL` already drops the port when it equals the scheme default, but an
  // explicit default port in the input must not survive as a difference.
  const defaultPort = DEFAULT_PORTS[url.protocol];
  if (defaultPort && url.port === defaultPort) url.port = '';

  // Duplicate slashes are the same path for every server we target.
  url.pathname = url.pathname.replace(/\/{2,}/g, '/');
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.slice(0, -1);
  }

  // Stable query order: two URLs with the same parameters in a different order
  // are the same resource.
  const entries = Array.from(url.searchParams.entries()).filter(([key]) => !isTrackingParam(key));
  entries.sort(([aKey, aValue], [bKey, bValue]) => {
    if (aKey === bKey) return aValue < bValue ? -1 : aValue > bValue ? 1 : 0;
    return aKey < bKey ? -1 : 1;
  });
  url.search = '';
  for (const [key, value] of entries) {
    url.searchParams.append(key, value);
  }

  return url.toString();
}

function isTrackingParam(key: string): boolean {
  const normalized = key.toLowerCase();
  if (TRACKING_PARAMS.has(normalized)) return true;
  return TRACKING_PARAM_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/** Hostname of a canonical URL, or null when it cannot be parsed. */
export function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}
