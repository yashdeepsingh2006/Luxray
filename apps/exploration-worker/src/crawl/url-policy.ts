import { hostnameOf } from './url-canonicalizer.js';

export interface CrawlScope {
  readonly allowedDomains: readonly string[];
  readonly includeSubdomains: boolean;
}

/**
 * Hosts that answer with cloud credentials rather than application data. A
 * crawl must never reach them, even when the operator put the whole domain in
 * scope: `169.254.169.254` is the EC2/GCP metadata service.
 */
const BLOCKED_HOSTS = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  '169.254.169.254',
  '100.100.100.200',
  'fd00:ec2::254',
]);

/** Link-local ranges, where metadata endpoints live. */
function isLinkLocal(host: string): boolean {
  return host.startsWith('169.254.') || host.startsWith('fe80:') || host.startsWith('[fe80:');
}

export function isBlockedHost(host: string): boolean {
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (BLOCKED_HOSTS.has(host.toLowerCase()) || BLOCKED_HOSTS.has(normalized)) return true;
  return isLinkLocal(normalized);
}

/**
 * True when a canonical URL may be crawled under this scope. The start host is
 * always allowed (the caller puts it in `allowedDomains`).
 */
export function isUrlInScope(url: string, scope: CrawlScope): boolean {
  const host = hostnameOf(url);
  if (!host) return false;
  if (isBlockedHost(host)) return false;

  return scope.allowedDomains.some((domain) => {
    if (host === domain) return true;
    return scope.includeSubdomains && host.endsWith(`.${domain}`);
  });
}

/** Extracts the hostname to treat as the crawl origin. */
export function startHostname(startUrl: string): string {
  const host = hostnameOf(startUrl);
  if (!host) {
    throw new Error(`Cannot determine the hostname of ${startUrl}.`);
  }
  return host;
}

export function assertCrawlTarget(url: string): void {
  const host = hostnameOf(url);
  if (!host) {
    throw new Error(`Refusing to crawl an invalid URL: ${url}`);
  }
  if (isBlockedHost(host)) {
    throw new Error(
      `Refusing to crawl ${host}: it is a cloud metadata endpoint and must never be fetched.`,
    );
  }
}
