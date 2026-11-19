import { join } from 'node:path';
import type { CapturedTransaction } from '@luxray/shared';
import { writeRunArtifacts, type ArtifactPaths } from './artifacts/run-artifacts.js';
import { TaskBrowser } from './browser/task-browser.js';
import { DeterministicCrawler, type CrawlAuthOptions, type CrawlLogger } from './crawl/crawler.js';
import { ExplorationAbortedError } from './errors.js';
import {
  DEFAULT_EXPLORATION_LIMITS,
  type ExplorationLimits,
  type ExplorationRun,
  type PageObservation,
} from './crawl/types.js';
import type { CrawlScope } from './crawl/url-policy.js';

export interface ExplorationRequest {
  readonly startUrl: string;
  readonly scope: CrawlScope;
  /** Overrides for the local limits; task scope still bounds page count/depth. */
  readonly limits?: Partial<ExplorationLimits>;
  /** Where `run.json`, `pages.json` and `transactions.json` are written. */
  readonly artifactDir: string;
  readonly headless?: boolean;
  /** Keep credential headers in the artifacts. Off by default. */
  readonly includeSecrets?: boolean;
  /** Session material to restore before the first page. */
  readonly storageStatePath?: string;
  /** Persist the session after a successful sign-in. */
  readonly saveStorageStatePath?: string;
  /**
   * Sign in before crawling. Credentials stay in this process: the task row
   * records only that a sign-in happened, and the password is scrubbed from
   * anything written to disk.
   */
  readonly auth?: CrawlAuthOptions;
  readonly signal?: AbortSignal;
  readonly onProgress?: (percent: number, message: string) => void;
  readonly onCheckpoint?: (label: string, state: Record<string, unknown>) => void;
  /** Streams each observation out while the crawl is still running. */
  readonly onPage?: (page: PageObservation, sequence: number) => void;
  readonly logger?: CrawlLogger;
}

export interface ExplorationOutcome {
  readonly run: ExplorationRun;
  readonly paths: ArtifactPaths;
  readonly transactionsCaptured: number;
  /**
   * Every transaction the run captured, for downstream intelligence.
   *
   * Kept on the outcome rather than only in `transactions.json` so the agent
   * can build the OpenAPI specification without re-reading an artifact it did
   * not write.
   */
  readonly transactions: readonly CapturedTransaction[];
}

const HARD_PAGE_CAP = 1_000;
const HARD_DEPTH_CAP = 10;

/**
 * Public entry point for isolated browser exploration.
 *
 * One instance owns the Chromium process and is meant to live for the whole
 * agent process; every `explore` call gets a fresh, isolated browser context and
 * a fresh artifact directory.
 */
export class ExplorationWorker {
  private readonly browser: TaskBrowser;
  private readonly defaultHeadless: boolean;
  private disposed = false;

  public constructor(options?: { headless?: boolean }) {
    this.defaultHeadless = options?.headless ?? true;
    this.browser = new TaskBrowser({ headless: this.defaultHeadless });
  }

  public async explore(request: ExplorationRequest): Promise<ExplorationOutcome> {
    if (this.disposed) {
      throw new Error('ExplorationWorker has been disposed.');
    }

    const limits = this.resolveLimits(request.limits);
    const crawler = new DeterministicCrawler(this.browser, {
      limits,
      scope: request.scope,
      signal: request.signal,
      onProgress: request.onProgress,
      onCheckpoint: request.onCheckpoint,
      onPage: request.onPage,
      logger: request.logger,
      auth: request.auth,
      storageStatePath: request.storageStatePath,
      saveStorageStatePath: request.saveStorageStatePath,
    });

    let outcome: { run: ExplorationRun; transactions: readonly CapturedTransaction[] };
    try {
      outcome = await crawler.run(request.startUrl);
    } catch (error) {
      if (error instanceof ExplorationAbortedError) throw error;
      if (request.signal?.aborted) throw new ExplorationAbortedError();

      // A Chromium crash loses the rendered state but not the task: relaunch and
      // run the deterministic crawl once more. Any other failure is reported.
      if (!this.browser.isConnected()) {
        request.logger?.warn('Browser process is gone; relaunching and retrying the run once.');
        await this.browser.ensureStarted();
        outcome = await crawler.run(request.startUrl);
      } else {
        throw error;
      }
    }

    const paths = await writeRunArtifacts(request.artifactDir, outcome, {
      includeSecrets: request.includeSecrets,
      // Known secrets never reach disk, even when the operator asked to keep
      // credential headers: a password, a bearer token, a session cookie value.
      secrets: request.auth ? authSecrets(request.auth) : undefined,
    });

    return {
      run: {
        ...outcome.run,
        summary: { ...outcome.run.summary, artifactDir: paths.dir },
      },
      paths,
      transactionsCaptured: outcome.transactions.length,
      transactions: outcome.transactions,
    };
  }

  public async dispose(): Promise<void> {
    this.disposed = true;
    await this.browser.close();
  }

  private resolveLimits(overrides?: Partial<ExplorationLimits>): ExplorationLimits {
    const merged: ExplorationLimits = { ...DEFAULT_EXPLORATION_LIMITS, ...overrides };
    return {
      maxPages: clampInt(merged.maxPages, 1, HARD_PAGE_CAP),
      maxDepth: clampInt(merged.maxDepth, 1, HARD_DEPTH_CAP),
      pageTimeoutMs: clampInt(merged.pageTimeoutMs, 1_000, 120_000),
      settleTimeoutMs: clampInt(merged.settleTimeoutMs, 0, 60_000),
      maxDurationMs: clampInt(merged.maxDurationMs, 1_000, 60 * 60_000),
      checkpointEveryPages: clampInt(merged.checkpointEveryPages, 1, 100),
    };
  }
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** Default artifact location used by the CLI when `--out` is not supplied. */
export function defaultArtifactDir(homeDir: string, taskId: string): string {
  return join(homeDir, '.luxray', 'runs', taskId);
}

/**
 * Every literal value that must be scrubbed from an artifact.
 *
 * The password is included even when form values are not captured, because a
 * page can echo a failed login back into an error message.
 */
function authSecrets(auth: CrawlAuthOptions): readonly string[] {
  const secrets: string[] = [];
  if (auth.credentials) secrets.push(auth.credentials.password);
  secrets.push(...Object.values(auth.headers ?? {}));
  secrets.push(...(auth.cookies ?? []).map((cookie) => cookie.value));
  return secrets;
}

export { ExplorationAbortedError } from './errors.js';
export { DEFAULT_EXPLORATION_LIMITS } from './crawl/types.js';
export type {
  ExplorationLimits,
  ExplorationRun,
  ExplorationRunSummary,
  PageObservation,
} from './crawl/types.js';
export type { CrawlScope } from './crawl/url-policy.js';
export { canonicalizeUrl } from './crawl/url-canonicalizer.js';
export { isUrlInScope, isBlockedHost } from './crawl/url-policy.js';
