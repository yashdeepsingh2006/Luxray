"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ExplorationTaskStatus } from "@luxray/shared";
import {
  fetchExplorationTaskSnapshot,
  type ExplorationTaskSnapshot,
} from "@/services/exploration-tasks";

interface UseExplorationTaskDetailOptions {
  /** Workspace selected by the authenticated dashboard session. */
  workspaceId?: string | null;
  /** Access token issued by `POST /v1/auth/login`. */
  accessToken?: string | null;
  taskId?: string | null;
  apiUrl?: string;
  /** Poll while the task is still in flight; 0 disables it. */
  pollingIntervalMs?: number;
}

/** Statuses after which the agent will never write another page or report. */
const TERMINAL_STATUSES: ReadonlySet<ExplorationTaskStatus> = new Set([
  "COMPLETED",
  "FAILED",
  "CANCELLED",
]);

/**
 * Reads a task, its report, its pages and its OpenAPI metadata as one snapshot.
 *
 * The four endpoints are backed by the same Postgres rows, so a snapshot can
 * briefly be one poll stale relative to another; that is fine because the
 * report, pages and specification are immutable once written and the task row
 * is the only mutable part. A terminal snapshot that missed a concurrent
 * completion read heals on the next manual refresh.
 *
 * State carries the identity it was loaded for. If the route changes to a
 * different task without remounting, the previous snapshot and error are
 * treated as absent instead of being briefly shown for the wrong task.
 */
export function useExplorationTaskDetail({
  workspaceId = null,
  accessToken = null,
  taskId = null,
  apiUrl,
  pollingIntervalMs = 4_000,
}: UseExplorationTaskDetailOptions = {}) {
  const [snapshot, setSnapshot] = useState<ExplorationTaskSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [errorState, setErrorState] = useState<{
    readonly identity: string;
    readonly message: string;
  } | null>(null);

  const controllerRef = useRef<AbortController | null>(null);

  const identity = `${workspaceId ?? ""}\u0000${taskId ?? ""}`;
  const isAuthenticated = Boolean(workspaceId && accessToken && taskId);

  // Initial load. Every state write happens after `await`, so mounting the
  // view never causes a cascading render from inside the effect.
  useEffect(() => {
    if (!workspaceId || !accessToken || !taskId) return;

    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    void (async () => {
      try {
        const next = await fetchExplorationTaskSnapshot({
          workspaceId,
          taskId,
          accessToken,
          apiUrl,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        setSnapshot(next);
        setErrorState(null);
        setLoading(false);
      } catch (err) {
        if (controller.signal.aborted) return;
        setErrorState({
          identity,
          message: (err as Error).message || "Could not load this task.",
        });
        setLoading(false);
      }
    })();

    return () => {
      controller.abort();
    };
  }, [accessToken, apiUrl, identity, taskId, workspaceId]);

  /** Re-read the snapshot on demand or on a poll tick. */
  const refresh = useCallback(
    async (mode: "manual" | "poll" = "manual"): Promise<void> => {
      if (!workspaceId || !accessToken || !taskId) return;

      // Only one request in flight: a manual refresh must not race the poller.
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;

      if (mode === "manual") setIsRefreshing(true);

      try {
        const next = await fetchExplorationTaskSnapshot({
          workspaceId,
          taskId,
          accessToken,
          apiUrl,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        setSnapshot(next);
        setErrorState(null);
      } catch (err) {
        if (controller.signal.aborted) return;
        // Keep the last good snapshot: a failed poll should not blank the page.
        setErrorState({
          identity,
          message: (err as Error).message || "Could not load this task.",
        });
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [accessToken, apiUrl, identity, taskId, workspaceId],
  );

  // A snapshot for another task (or none yet) is not this task's data.
  const activeSnapshot =
    snapshot && snapshot.detail.task.id === taskId ? snapshot : null;
  const error =
    errorState && errorState.identity === identity ? errorState.message : null;

  const status = activeSnapshot?.detail.task.explorationStatus;
  const isTerminal = status ? TERMINAL_STATUSES.has(status) : false;

  useEffect(() => {
    if (!isAuthenticated || isTerminal || pollingIntervalMs <= 0) return;

    const timer = setInterval(() => {
      void refresh("poll");
    }, pollingIntervalMs);

    return () => clearInterval(timer);
  }, [isAuthenticated, isTerminal, pollingIntervalMs, refresh]);

  return {
    snapshot: activeSnapshot,
    // While a different task's snapshot is on screen, this task is still loading.
    isLoading: loading || (snapshot !== null && activeSnapshot === null),
    isRefreshing,
    error,
    isAuthenticated,
    isTerminal,
    refresh,
  };
}
