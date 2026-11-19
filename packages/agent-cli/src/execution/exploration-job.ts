import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type {
  CrawlPageResult,
  ExplorationOpenApiSpec,
  ExplorationReport,
  ExplorationTask,
} from '@luxray/shared';
import type { ExplorationWorker, ExplorationOutcome, PageObservation } from '@luxray/exploration-worker';
import { DEFAULT_EXPLORATION_LIMITS } from '@luxray/exploration-worker';
import {
  applyOpenApiTransportBudget,
  generateOpenApiSpec,
  writeOpenApiArtifacts,
} from './openapi-spec.js';
import type { ExplorationJobResult, ExplorationJobRunner } from './task-executor.js';

/**
 * Operator-supplied sign-in for crawls started from this terminal.
 *
 * These values are never sent to the control plane: the task row records that a
 * sign-in happened, not how. `appliesTo` exists because this agent can be handed
 * unrelated queued tasks, and those must never inherit the operator's password.
 */
export interface ExploreAuthOptions {
  /** Form sign-in: proposed in a dedicated page before the crawl starts. */
  readonly credentials?: {
    readonly username: string;
    readonly password: string;
  };
  /** Arbitrary request headers; the general case for bearer tokens/API keys. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Cookies installed on the task context before the first navigation. */
  readonly cookies?: readonly { readonly name: string; readonly value: string }[];
  /** Page that renders the sign-in form; defaults to the task's start URL. */
  readonly loginUrl?: string;
  readonly submitTimeoutMs?: number;
  /** Resolves once the operator finished a captcha/2FA sign-in by hand. */
  readonly manualAssist?: () => Promise<void>;
  /** Restore a saved session instead of signing in. */
  readonly storageStatePath?: string;
  /** Persist the session after a successful sign-in. */
  readonly saveStorageStatePath?: string;
  /**
   * Only tasks this predicate accepts may use the session. Defaults to all.
   *
   * Async because the offer can reach the agent before the request that created
   * the task returns its id; a caller that has to wait for that id can do so
   * here instead of racing it.
   */
  readonly appliesTo?: (taskId: string) => boolean | Promise<boolean>;
}

export interface ExplorationRunnerOptions {
  /** Directory that receives one subdirectory per task. */
  readonly artifactRoot: string;
  readonly headless?: boolean;
  readonly includeSecrets?: boolean;
  /** Sign-in material for tasks that may use it. */
  readonly auth?: ExploreAuthOptions;
  /**
   * Receives each page as the crawl observes it, not at the end.
   *
   * The executor publishes this to the results stream so a long crawl is
   * inspectable while it runs; the run summary is still the terminal report.
   */
  readonly onPage?: (page: CrawlPageResult) => void;
  readonly onFinished?: (result: {
    readonly taskId: string;
    readonly startUrl: string;
    readonly outcome: ExplorationOutcome;
  }) => void;
  readonly logger?: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    debug: (...args: unknown[]) => void;
  };
}

/**
 * Adapts the isolated browser worker to the task executor.
 *
 * The task's stored scope is the authority for what may be crawled; the local
 * defaults only fill in operational limits the control plane does not store
 * (timeouts, checkpoint cadence).
 */
export function createExplorationRunner(
  worker: ExplorationWorker,
  options: ExplorationRunnerOptions,
): ExplorationJobRunner {
  return async (execution, task: ExplorationTask): Promise<ExplorationJobResult> => {
    const scope = task.scope ?? {};
    const allowedDomains =
      scope.allowedDomains && scope.allowedDomains.length > 0
        ? scope.allowedDomains
        : [new URL(task.startUrl).hostname];

    const maySignIn = options.auth ? await (options.auth.appliesTo?.(task.id) ?? true) : false;
    const auth = maySignIn ? options.auth ?? null : null;

    // The digest must describe the page set the control plane stores, which is
    // keyed by URL. A URL re-observed later supersedes the earlier row, so the
    // collector keeps the last observation and the report is built from that.
    const emitted = new Map<string, CrawlPageResult>();

    const outcome = await worker.explore({
      startUrl: task.startUrl,
      scope: {
        allowedDomains,
        includeSubdomains: scope.includeSubdomains ?? false,
      },
      limits: {
        maxPages: scope.maxPages ?? DEFAULT_EXPLORATION_LIMITS.maxPages,
        maxDepth: scope.maxDepth ?? DEFAULT_EXPLORATION_LIMITS.maxDepth,
      },
      artifactDir: join(options.artifactRoot, task.id),
      headless: options.headless ?? true,
      includeSecrets: options.includeSecrets,
      ...(auth?.storageStatePath ? { storageStatePath: auth.storageStatePath } : {}),
      ...(auth?.saveStorageStatePath ? { saveStorageStatePath: auth.saveStorageStatePath } : {}),
      ...(auth && (auth.credentials || auth.headers || auth.cookies)
        ? {
            auth: {
              ...(auth.credentials ? { credentials: auth.credentials } : {}),
              ...(auth.headers ? { headers: auth.headers } : {}),
              ...(auth.cookies ? { cookies: auth.cookies } : {}),
              loginUrl: auth.loginUrl,
              submitTimeoutMs: auth.submitTimeoutMs,
              manualAssist: auth.manualAssist,
            },
          }
        : {}),
      signal: execution.signal,
      onProgress: execution.reportProgress,
      onCheckpoint: execution.checkpoint,
      // Always collect, even when nobody subscribed: the report's digest and
      // page count have to describe what the run emitted, not what a caller
      // happened to forward.
      onPage: (observed: PageObservation, sequence: number) => {
        const page = toPageResult(task, observed, sequence);
        emitted.set(page.url, page);
        options.onPage?.(page);
      },
      logger: options.logger,
    });

    options.onFinished?.({ taskId: task.id, startUrl: task.startUrl, outcome });

    const pages = [...emitted.values()].sort((a, b) => a.sequence - b.sequence);
    const summary = outcome.run.summary;

    // Specification generation is best effort: a crawl that observed API
    // traffic should not fail because the document could not be synthesized or
    // written. The report and the pages are the execution of record.
    const { openApi, openApiSummary } = await buildOpenApi(task, outcome, options.logger);

    const report: ExplorationReport = {
      version: 1,
      taskId: task.id,
      attempt: task.attempts,
      outcome: 'completed',
      startUrl: summary.startUrl,
      startedAt: summary.startedAt,
      finishedAt: summary.finishedAt,
      durationMs: summary.durationMs,
      truncatedByLimit: summary.truncatedByLimit,
      limits: summary.limits,
      totals: {
        pagesVisited: summary.pagesVisited,
        pagesFailed: summary.pagesFailed,
        duplicatePages: summary.duplicatePages,
        authRequiredPages: pages.filter((page) => page.authRequired).length,
        transactionsCaptured: summary.transactionsCaptured,
        linksDiscovered: summary.linksDiscovered,
        frontierRemaining: summary.frontierRemaining,
      },
      authentication: summary.authentication ?? null,
      pageCount: pages.length,
      pageDigest: digestPages(pages),
      artifactDir: outcome.paths.dir,
    };

    return {
      summary: {
        ...summary,
        artifactDir: outcome.paths.dir,
        transactionsCaptured: outcome.transactionsCaptured,
        openApi: openApiSummary,
      },
      report,
      ...(openApi ? { openApi } : {}),
    };
  };
}

/**
 * Generates the specification and its artifacts without letting a failure in
 * this optional stage turn a completed crawl into a failed task.
 */
async function buildOpenApi(
  task: ExplorationTask,
  outcome: ExplorationOutcome,
  logger: ExplorationRunnerOptions['logger'],
): Promise<{
  readonly openApi?: ExplorationOpenApiSpec;
  readonly openApiSummary: Record<string, unknown>;
}> {
  try {
    const generated = generateOpenApiSpec({
      taskId: task.id,
      attempt: task.attempts,
      startUrl: task.startUrl,
      title: task.name,
      transactions: outcome.transactions ?? [],
    });

    if (!generated) {
      return {
        openApiSummary: { generated: false, reason: 'no-api-traffic' },
      };
    }

    try {
      await writeOpenApiArtifacts(outcome.paths.dir, generated);
    } catch (error) {
      logger?.warn(
        `Could not write OpenAPI artifacts for task ${task.id}: ${(error as Error).message}`,
      );
    }

    const payload = applyOpenApiTransportBudget(generated);
    return {
      openApi: payload,
      openApiSummary: {
        generated: true,
        endpointCount: payload.summary.endpointCount,
        schemaCount: payload.summary.schemaCount,
        relationshipCount: payload.summary.relationshipCount,
        jsonBytes: payload.summary.jsonBytes,
        yamlBytes: payload.summary.yamlBytes,
        omitted: payload.summary.omission !== null,
      },
    };
  } catch (error) {
    logger?.warn(
      `Could not generate an OpenAPI specification for task ${task.id}: ${(error as Error).message}`,
    );
    return {
      openApiSummary: { generated: false, reason: 'generation-failed' },
    };
  }
}

/**
 * Identity of a streamed page set: `sha256:<hex>` over `sequence:url` lines in
 * visit order.
 *
 * The digest lets the control plane tell a redelivered report from a second,
 * different execution of the same attempt without shipping the page manifest in
 * the completion frame.
 */
export function digestPages(
  pages: readonly { readonly sequence: number; readonly url: string }[],
): string {
  const hash = createHash('sha256');
  for (const page of pages) hash.update(`${page.sequence}:${page.url}\n`);
  return `sha256:${hash.digest('hex')}`;
}

/**
 * Narrows a worker observation to the stream record.
 *
 * The worker knows more than the control plane needs (`requestedUrl`,
 * `linksQueued`); the stream carries only what the dashboard displays, and the
 * task id comes from the execution rather than the page.
 */
function toPageResult(
  task: ExplorationTask,
  page: PageObservation,
  sequence: number,
): CrawlPageResult {
  return {
    taskId: task.id,
    // The agent's current attempt fences this observation on the server: a page
    // from an execution that was already requeued is stored nowhere.
    attempt: task.attempts,
    sequence,
    url: page.url,
    depth: page.depth,
    httpStatus: page.httpStatus,
    title: page.title,
    fingerprint: page.fingerprint,
    duplicateOf: page.duplicateOf,
    linksFound: page.linksFound,
    transactions: page.transactions,
    durationMs: page.durationMs,
    observedAt: page.observedAt,
    error: page.error,
    authRequired: page.authRequired,
  };
}
