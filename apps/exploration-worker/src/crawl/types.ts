/**
 * Bounds for one deterministic exploration run.
 *
 * Every limit is enforced locally by the worker; the control plane also stores
 * `scope.maxPages` and `scope.maxDepth` with the task, and the runner passes
 * those values in. The remaining limits protect the machine the agent runs on,
 * so they are local defaults rather than task data.
 */
export interface ExplorationLimits {
  readonly maxPages: number;
  readonly maxDepth: number;
  /** Navigation timeout for a single page. */
  readonly pageTimeoutMs: number;
  /** How long to wait for quiet network after DOM content loaded. */
  readonly settleTimeoutMs: number;
  /** Hard wall-clock limit for the whole run. */
  readonly maxDurationMs: number;
  /** Emit a durable checkpoint every N visited pages. */
  readonly checkpointEveryPages: number;
}

export const DEFAULT_EXPLORATION_LIMITS: ExplorationLimits = Object.freeze({
  maxPages: 25,
  maxDepth: 2,
  pageTimeoutMs: 20_000,
  settleTimeoutMs: 3_000,
  maxDurationMs: 8 * 60_000,
  checkpointEveryPages: 5,
});

export interface ExplorationScope {
  readonly allowedDomains: readonly string[];
  readonly includeSubdomains: boolean;
}

/** One page the crawl actually loaded and observed. */
export interface PageObservation {
  /** Canonical URL used as the dedupe key. */
  readonly url: string;
  /** URL the browser was asked for, before canonicalization. */
  readonly requestedUrl: string;
  readonly depth: number;
  readonly httpStatus: number | null;
  readonly title: string | null;
  /** Structural hash of the rendered DOM; identical pages share a hash. */
  readonly fingerprint: string;
  /** First page with the same fingerprint, when this page was a duplicate. */
  readonly duplicateOf: string | null;
  readonly linksFound: number;
  readonly linksQueued: number;
  readonly transactions: number;
  readonly durationMs: number;
  readonly observedAt: number;
  readonly error: string | null;
  /**
   * True when the response was a sign-in wall rather than the page's content.
   *
   * Anonymous crawls mark these instead of counting the login form as the
   * visited page, so a dashboard can tell "not crawled" from "crawled empty".
   */
  readonly authRequired: boolean;
}

export interface ExplorationRunSummary {
  readonly startUrl: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly durationMs: number;
  readonly pagesVisited: number;
  readonly pagesFailed: number;
  readonly duplicatePages: number;
  readonly transactionsCaptured: number;
  readonly linksDiscovered: number;
  readonly frontierRemaining: number;
  readonly limits: ExplorationLimits;
  readonly artifactDir: string;
  /** True when a limit stopped the crawl rather than an empty frontier. */
  readonly truncatedByLimit: boolean;
  /**
   * Present when the operator asked for a signed-in crawl. Counts and URLs
   * only: credentials are never part of a run record.
   */
  readonly authentication?: AuthenticationSummary | null;
}

/**
 * What the run record may say about authentication. Counts and URLs only:
 * credential values are never part of a run record.
 *
 * `null` fields are meaningful: a headers/cookies run has no sign-in URL, and a
 * restored session's cookie count is unknown without opening the context.
 */
export interface AuthenticationSummary {
  readonly strategy: 'form' | 'manual' | 'headers' | 'cookies' | 'session';
  readonly loginUrl: string | null;
  readonly finalUrl: string | null;
  readonly cookies: number | null;
  /** Number of request headers supplied by the operator. */
  readonly headers: number;
}

export interface ExplorationRun {
  readonly summary: ExplorationRunSummary;
  readonly pages: readonly PageObservation[];
  readonly scope: ExplorationScope;
}
