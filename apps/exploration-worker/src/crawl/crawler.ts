import type { Page } from 'playwright';
import type { CapturedTransaction } from '@luxray/shared';
import { signIn, type LoginResult, type SiteCredentials } from '../auth/login.js';
import type { AuthCookie, TaskBrowser } from '../browser/task-browser.js';
import {
  extractJsonLinks,
  jsonDocumentFingerprint,
  readPageSnapshot,
  structuralFingerprint,
} from '../browser/page-snapshot.js';
import { TaskCapture } from '../browser/task-capture.js';
import { ExplorationAbortedError } from '../errors.js';
import { Frontier } from './frontier.js';
import { canonicalizeUrl } from './url-canonicalizer.js';
import { isUrlInScope, type CrawlScope } from './url-policy.js';
import {
  type AuthenticationSummary,
  type ExplorationLimits,
  type ExplorationRun,
  type PageObservation,
} from './types.js';

export interface CrawlLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  debug: (...args: unknown[]) => void;
}

/**
 * Operator-supplied authentication, applied before the first page is observed.
 *
 * Two shapes are supported and they are deliberately exclusive: a form sign-in
 * is a sequence of interactions, while auth keys are values the browser sends
 * with every request. Passing both would make it ambiguous which one the site
 * actually accepted, and the run record has to say something true.
 */
export interface CrawlAuthOptions {
  /** Form sign-in. */
  readonly credentials?: SiteCredentials;
  /** Defaults to the crawl's start URL. */
  readonly loginUrl?: string;
  readonly submitTimeoutMs?: number;
  readonly manualAssist?: () => Promise<void>;
  /** Arbitrary request headers, e.g. `Authorization: Bearer …`. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Cookies installed on the task context before the first navigation. */
  readonly cookies?: readonly AuthCookie[];
}

export interface CrawlOptions {
  readonly limits: ExplorationLimits;
  readonly scope: CrawlScope;
  readonly signal?: AbortSignal;
  readonly onProgress?: (percent: number, message: string) => void;
  readonly onCheckpoint?: (label: string, state: Record<string, unknown>) => void;
  /**
   * Fires once per observation, in visit order.
   *
   * A transport failure here must never abort a crawl: the artifact directory
   * is still the full record, and the page can be replayed from it. The crawler
   * therefore swallows hook errors and logs them.
   */
  readonly onPage?: (page: PageObservation, sequence: number) => void;
  readonly logger?: CrawlLogger;
  readonly auth?: CrawlAuthOptions;
  /** Restore a saved session instead of signing in. */
  readonly storageStatePath?: string;
  /** Persist the session after a successful sign-in. */
  readonly saveStorageStatePath?: string;
}

export interface CrawlOutcome {
  readonly run: ExplorationRun;
  readonly transactions: readonly CapturedTransaction[];
}

const RECENT_URLS_IN_CHECKPOINT = 10;
const BODY_SETTLE_GRACE_MS = 250;

interface ObservationResult {
  readonly observation: PageObservation;
  /** Links to follow, already canonical and in scope. Empty for duplicates. */
  readonly nextUrls: readonly string[];
}

/**
 * Deterministic breadth-first discovery.
 *
 * The rule set is mechanical on purpose: follow in-scope links, hash the
 * rendered structure, and stop expanding pages that repeat a template already
 * seen. No model decides what to click, so the same site produces the same order
 * and any failure is explainable by a URL and a limit.
 */
export class DeterministicCrawler {
  constructor(
    private readonly browser: TaskBrowser,
    private readonly options: CrawlOptions,
  ) {}

  public async run(startUrl: string): Promise<CrawlOutcome> {
    const { limits, scope, signal, onProgress, onCheckpoint, onPage, logger } = this.options;

    const canonicalStart = canonicalizeUrl(startUrl);
    if (!canonicalStart) {
      throw new Error(`Cannot explore ${startUrl}: it is not a valid http(s) URL.`);
    }
    if (!isUrlInScope(canonicalStart, scope)) {
      throw new Error(
        `${canonicalStart} is outside the allowed domains (${scope.allowedDomains.join(', ')}).`,
      );
    }

    const authOptions = this.options.auth;
    const authHeaders = authOptions?.headers ?? {};
    const authCookies = authOptions?.cookies ?? [];
    const headerCount = Object.keys(authHeaders).length;
    const keyAuth = headerCount > 0 || authCookies.length > 0;
    const formAuth = Boolean(authOptions?.credentials);

    if (keyAuth && formAuth) {
      throw new Error(
        'Pass either sign-in credentials (--login-url/--username) or auth keys ' +
          '(--auth-header/--auth-cookie), not both.',
      );
    }

    const context = await this.browser.openTaskContext({
      storageState: this.options.storageStatePath,
      headers: authHeaders,
      cookies: authCookies,
      cookieUrl: canonicalStart,
    });

    let authentication: AuthenticationSummary | null = keyAuth
      ? {
          strategy: headerCount > 0 ? 'headers' : 'cookies',
          loginUrl: null,
          finalUrl: null,
          cookies: authCookies.length,
          headers: headerCount,
        }
      : this.options.storageStatePath
        ? { strategy: 'session', loginUrl: null, finalUrl: null, cookies: null, headers: 0 }
        : null;

    // Sign in before the crawl page exists. The sign-in runs on its own page,
    // so the credential POST is never attributed to a crawl window or written
    // to the artifacts.
    if (formAuth && authOptions?.credentials) {
      const loginUrl = authOptions.loginUrl ?? canonicalStart;
      onProgress?.(0, `Signing in at ${loginUrl}`);
      logger?.info(`Signing in at ${loginUrl} before crawling.`);
      let signedIn: LoginResult;
      try {
        signedIn = await signIn(context, {
          loginUrl,
          credentials: authOptions.credentials,
          pageTimeoutMs: limits.pageTimeoutMs,
          submitTimeoutMs: authOptions.submitTimeoutMs,
          manualAssist: authOptions.manualAssist,
          signal,
          logger,
        });
      } catch (err) {
        await context.close().catch(() => {});
        throw err;
      }

      authentication = {
        strategy: signedIn.strategy,
        loginUrl: signedIn.loginUrl,
        finalUrl: signedIn.finalUrl,
        cookies: signedIn.cookies,
        headers: 0,
      };
      logger?.info(
        `Signed in (${signedIn.strategy}); ${signedIn.cookies} cookie(s) in the task context.`,
      );

      if (this.options.saveStorageStatePath) {
        try {
          await context.storageState({ path: this.options.saveStorageStatePath });
          logger?.info(`Session saved to ${this.options.saveStorageStatePath}.`);
        } catch (err) {
          logger?.warn(`Could not save the session: ${(err as Error).message}`);
        }
      }
    }

    // A crawl with no auth at all is expected to meet sign-in walls; it must
    // mark them instead of counting the login form as the page it asked for.
    const anonymous = authentication === null;

    const page = await context.newPage();
    const capture = await TaskCapture.attach(context, page);
    const abort = (): void => {
      // Closing the context is what interrupts a hung navigation; the loop below
      // only checks the flag between pages.
      void context.close().catch(() => {});
    };
    signal?.addEventListener('abort', abort, { once: true });

    const startedAt = Date.now();
    const frontier = new Frontier(canonicalStart, limits.maxDepth);
    const pages: PageObservation[] = [];
    const fingerprints = new Map<string, string>();
    let transactionsCaptured = 0;
    let linksDiscovered = 0;
    let truncatedByLimit = false;

    try {
      onProgress?.(0, `Opening ${canonicalStart}`);
      logger?.info(
        `Exploring ${canonicalStart} (max ${limits.maxPages} pages, depth ${limits.maxDepth}).`,
      );

      while (true) {
        if (signal?.aborted) throw new ExplorationAbortedError();

        if (pages.length >= limits.maxPages) {
          truncatedByLimit = frontier.size > 0;
          logger?.info(`Page limit reached (${limits.maxPages}); stopping.`);
          break;
        }
        const elapsed = Date.now() - startedAt;
        if (elapsed >= limits.maxDurationMs) {
          truncatedByLimit = frontier.size > 0;
          logger?.warn(`Time limit reached after ${elapsed}ms; stopping.`);
          break;
        }

        const entry = frontier.next();
        if (!entry) break;

        const { observation, nextUrls } = await this.observe(
          page,
          capture,
          entry.url,
          entry.depth,
          fingerprints,
          signal,
          anonymous,
          // The start page gets one exception to the wall rule: a site may
          // gate its front door while its public pages stay open. Without
          // this, an anonymous crawl of such a site would end on page one.
          pages.length === 0,
        );
        pages.push(observation);
        transactionsCaptured += observation.transactions;
        linksDiscovered += observation.linksFound;

        let queued = 0;
        for (const nextUrl of nextUrls) {
          if (frontier.enqueue(nextUrl, entry.depth + 1)) queued += 1;
        }
        const recorded: PageObservation = { ...observation, linksQueued: queued };
        pages[pages.length - 1] = recorded;

        if (onPage) {
          try {
            onPage(recorded, pages.length);
          } catch (err) {
            logger?.warn(
              `Page hook failed for ${entry.url}: ${(err as Error).message}. Continuing the crawl.`,
            );
          }
        }

        const percent = Math.min(
          95,
          Math.floor((pages.length / Math.max(1, limits.maxPages)) * 100),
        );
        const suffix = observation.authRequired
          ? queued > 0
            ? ` (authentication required; page skipped, +${queued} links followed)`
            : ' (authentication required; skipped)'
          : observation.error
            ? ` (failed: ${observation.error})`
            : observation.duplicateOf
              ? ` (duplicate template of ${observation.duplicateOf}, links not followed)`
              : ` (+${queued} links, ${observation.transactions} requests)`;
        onProgress?.(percent, `page ${pages.length}/${limits.maxPages} — ${entry.url}${suffix}`);
        logger?.info(`[${pages.length}/${limits.maxPages}] ${entry.url}${suffix}`);

        if (onCheckpoint && pages.length % limits.checkpointEveryPages === 0) {
          onCheckpoint(`pages:${pages.length}`, {
            startUrl: canonicalStart,
            pagesVisited: pages.length,
            pagesFailed: pages.filter((item) => item.error !== null).length,
            duplicatePages: pages.filter((item) => item.duplicateOf !== null).length,
            transactionsCaptured,
            linksDiscovered,
            frontierQueued: frontier.size,
            frontierScheduled: frontier.scheduled,
            recentUrls: pages.slice(-RECENT_URLS_IN_CHECKPOINT).map((item) => item.url),
            elapsedMs: Date.now() - startedAt,
          });
        }
      }

      const finishedAt = Date.now();
      const run: ExplorationRun = {
        summary: {
          startUrl: canonicalStart,
          startedAt,
          finishedAt,
          durationMs: finishedAt - startedAt,
          pagesVisited: pages.length,
          pagesFailed: pages.filter((item) => item.error !== null).length,
          duplicatePages: pages.filter((item) => item.duplicateOf !== null).length,
          transactionsCaptured,
          linksDiscovered,
          frontierRemaining: frontier.size,
          limits,
          artifactDir: '',
          truncatedByLimit,
          authentication: authentication,
        },
        pages,
        scope,
      };

      return { run, transactions: capture.allTransactions() };
    } finally {
      signal?.removeEventListener('abort', abort);
      await capture.dispose().catch(() => {});
      await context.close().catch(() => {});
    }
  }

  private async observe(
    page: Page,
    capture: TaskCapture,
    url: string,
    depth: number,
    fingerprints: Map<string, string>,
    signal: AbortSignal | undefined,
    anonymous: boolean,
    expandGatedStart: boolean,
  ): Promise<ObservationResult> {
    const { limits, scope } = this.options;
    const observedAt = Date.now();
    capture.beginPage();

    let httpStatus: number | null = null;
    let title: string | null = null;
    let hrefs: readonly string[] = [];
    let fingerprint = 'unavailable';
    let duplicateOf: string | null = null;
    let error: string | null = null;
    let authRequired = false;

    try {
      const response = await page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: limits.pageTimeoutMs,
      });
      httpStatus = response?.status() ?? null;

      // Best effort: apps with long-lived connections never reach network idle,
      // so this wait is bounded and its timeout is not an error.
      await page
        .waitForLoadState('networkidle', { timeout: limits.settleTimeoutMs })
        .catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, BODY_SETTLE_GRACE_MS));

      if (signal?.aborted) throw new ExplorationAbortedError();

      const snapshot = await readPageSnapshot(page);
      title = snapshot.title;

      // JSON documents have no anchors; the payload itself is the link index.
      // Candidates go through the same canonicalization and scope filter below,
      // and `linksFound` counts both sources because both were discovered.
      const jsonLinks =
        snapshot.jsonBody === null ? [] : extractJsonLinks(snapshot.jsonBody);
      hrefs = [...snapshot.links, ...jsonLinks];

      // The JSON viewer's markup is identical for every response, so the
      // structure hash would collapse unrelated endpoints into one duplicate.
      fingerprint =
        snapshot.jsonBody === null
          ? structuralFingerprint(snapshot.structure)
          : jsonDocumentFingerprint(snapshot.jsonBody);

      if (snapshot.jsonBodyTruncated) {
        this.options.logger?.debug(
          `JSON body at ${url} exceeded the snapshot limit; fingerprint truncated, links not mined.`,
        );
      }

      // Only an unauthenticated crawl can be "walled": with a session or keys,
      // a password field is ordinary page content (change password, admin).
      authRequired =
        anonymous &&
        (snapshot.hasPasswordField || isAuthRedirect(url, page.url()));
    } catch (err) {
      if (signal?.aborted || err instanceof ExplorationAbortedError) {
        throw new ExplorationAbortedError();
      }
      error = errorMessage(err);
    }

    // A walled page is not the page the frontier asked for, and its links lead
    // back into the gate. It is recorded as gated rather than expanded — except
    // for the start page, whose links may still include the site's public pages.
    // Every gate reached after that stays terminal, so the sign-in flow itself
    // is never crawled.
    if (error === null && !authRequired) {
      const seenOn = fingerprints.get(fingerprint);
      if (seenOn === undefined) {
        fingerprints.set(fingerprint, url);
      } else {
        duplicateOf = seenOn;
      }
    }

    const transactions = capture.endPage();
    const nextUrls =
      duplicateOf === null && error === null && (!authRequired || expandGatedStart)
        ? this.resolveLinks(hrefs, url, scope)
        : [];

    return {
      observation: {
        url,
        requestedUrl: url,
        depth,
        httpStatus,
        title,
        fingerprint,
        duplicateOf,
        linksFound: hrefs.length,
        linksQueued: 0,
        transactions: transactions.length,
        durationMs: Date.now() - observedAt,
        observedAt,
        error,
        authRequired: authRequired,
      },
      nextUrls,
    };
  }

  private resolveLinks(
    hrefs: readonly string[],
    baseUrl: string,
    scope: CrawlScope,
  ): readonly string[] {
    const resolved: string[] = [];
    const unique = new Set<string>();
    for (const href of hrefs) {
      const canonical = canonicalizeUrl(href, { base: baseUrl });
      if (!canonical) continue;
      if (!isUrlInScope(canonical, scope)) continue;
      if (unique.has(canonical)) continue;
      unique.add(canonical);
      resolved.push(canonical);
    }
    return resolved;
  }
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > 500 ? `${message.slice(0, 500)}…` : message;
}

/**
 * Sign-in paths seen in the wild, as a path segment.
 *
 * Kept narrow on purpose: `/account` or `/auth-docs` are ordinary pages, so the
 * segment must be one of these exact names. A false positive would hide a page
 * from the crawl, which is worse than crawling one login form.
 */
const AUTH_PATH_SEGMENT =
  /(?:^|\/)(?:login|log-in|log_in|signin|sign-in|sign_in|sso|session|oauth2?|authorize)(?:\/|$)/i;

/** True when a navigation was redirected to a sign-in route. */
function isAuthRedirect(requestedUrl: string, finalUrl: string): boolean {
  if (finalUrl === requestedUrl) return false;
  try {
    return AUTH_PATH_SEGMENT.test(new URL(finalUrl).pathname);
  } catch {
    return false;
  }
}
