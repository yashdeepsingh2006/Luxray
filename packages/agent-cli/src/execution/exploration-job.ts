import { join } from 'node:path';
import type { ExplorationTask } from '@luxray/shared';
import type { ExplorationWorker, ExplorationOutcome } from '@luxray/exploration-worker';
import { DEFAULT_EXPLORATION_LIMITS } from '@luxray/exploration-worker';
import type { ExplorationJobRunner } from './task-executor.js';

/**
 * Operator-supplied sign-in for crawls started from this terminal.
 *
 * These values are never sent to the control plane: the task row records that a
 * sign-in happened, not how. `appliesTo` exists because this agent can be handed
 * unrelated queued tasks, and those must never inherit the operator's password.
 */
export interface ExploreAuthOptions {
  /** Present when the operator supplies a password for this run. */
  readonly credentials?: {
    readonly username: string;
    readonly password: string;
  };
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
  return async (execution, task: ExplorationTask) => {
    const scope = task.scope ?? {};
    const allowedDomains =
      scope.allowedDomains && scope.allowedDomains.length > 0
        ? scope.allowedDomains
        : [new URL(task.startUrl).hostname];

    const maySignIn = options.auth ? await (options.auth.appliesTo?.(task.id) ?? true) : false;
    const auth = maySignIn ? options.auth ?? null : null;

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
      ...(auth?.credentials
        ? {
            auth: {
              credentials: auth.credentials,
              loginUrl: auth.loginUrl,
              submitTimeoutMs: auth.submitTimeoutMs,
              manualAssist: auth.manualAssist,
            },
          }
        : {}),
      signal: execution.signal,
      onProgress: execution.reportProgress,
      onCheckpoint: execution.checkpoint,
      logger: options.logger,
    });

    options.onFinished?.({ taskId: task.id, startUrl: task.startUrl, outcome });

    return {
      ...outcome.run.summary,
      artifactDir: outcome.paths.dir,
      transactionsCaptured: outcome.transactionsCaptured,
    };
  };
}
