"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import type { ExplorationTaskStatus } from "@luxray/shared";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import { AgentSignInCard } from "@/components/luxray/AgentSignInCard";
import {
  ExplorationPagesTable,
  ExplorationReportSummary,
  ExplorationStatusBadge,
  ExplorationTaskTimeline,
  OpenApiExportCard,
  ProcessingStatusBadge,
} from "@/components/features/exploration-task";
import { useExplorationTaskDetail } from "@/hooks/useExplorationTaskDetail";
import { useDashboardSession } from "@/lib/dashboard-session";
import {
  formatCount,
  formatDateTime,
  formatDuration,
  formatRelativeTime,
} from "@/lib/format";

type NoticeTone = "neutral" | "pending" | "warning" | "danger";

const NOTICE_STYLES: Record<
  NoticeTone,
  { readonly container: string; readonly icon: string; readonly title: string }
> = {
  neutral: {
    container: "border-zinc-800/80 bg-zinc-900/30",
    icon: "text-zinc-400",
    title: "text-zinc-200",
  },
  pending: {
    container: "border-sky-500/20 bg-sky-500/5",
    icon: "text-sky-400",
    title: "text-sky-300",
  },
  warning: {
    container: "border-amber-500/20 bg-amber-500/5",
    icon: "text-amber-400",
    title: "text-amber-300",
  },
  danger: {
    container: "border-rose-500/20 bg-rose-500/5",
    icon: "text-rose-400",
    title: "text-rose-300",
  },
};

function ReportNotice({
  tone,
  icon,
  title,
  children,
}: {
  tone: NoticeTone;
  icon: "clock" | "exclamation-triangle" | "file-earmark-text";
  title: string;
  children: React.ReactNode;
}) {
  const styles = NOTICE_STYLES[tone];

  return (
    <div className={`rounded-2xl border p-5 backdrop-blur-md ${styles.container}`}>
      <div className={`flex items-center gap-2 text-sm font-semibold ${styles.title}`}>
        <BootstrapIcon name={icon} size={15} className={styles.icon} />
        <span>{title}</span>
      </div>
      <p className="mt-2 text-xs text-zinc-400 leading-relaxed max-w-3xl">
        {children}
      </p>
    </div>
  );
}

function reportNoticeFor(status: ExplorationTaskStatus) {
  switch (status) {
    case "COMPLETED":
      return (
        <ReportNotice
          tone="neutral"
          icon="file-earmark-text"
          title="No structured report was stored"
        >
          The task completed, but this run produced no report.{" "}
          <code className="text-zinc-300">TEST</code> jobs and crawls executed
          before structured reports were introduced never write one; the pages
          they streamed are still listed below.
        </ReportNotice>
      );
    case "FAILED":
      return (
        <ReportNotice
          tone="danger"
          icon="exclamation-triangle"
          title="This run failed before completing"
        >
          A failed run never carries a report: the agent reports only what it
          actually finished. Pages observed before the failure are listed below.
        </ReportNotice>
      );
    case "CANCELLED":
      return (
        <ReportNotice
          tone="warning"
          icon="exclamation-triangle"
          title="This run was cancelled"
        >
          Cancelled runs stop before completion, so no report is written. Pages
          observed before cancellation are listed below.
        </ReportNotice>
      );
    default:
      return (
        <ReportNotice
          tone="pending"
          icon="clock"
          title="Report pending"
        >
          The agent writes the report in the same transaction that marks the
          task <code className="text-zinc-300">COMPLETED</code>, and it never
          exists before that. This view refreshes automatically while the task
          is in flight.
        </ReportNotice>
      );
  }
}

export default function ExplorationTaskPage() {
  const params = useParams<{ taskId: string }>();
  const searchParams = useSearchParams();

  const taskId = params?.taskId ?? null;
  const workspaceQueryParam = searchParams.get("workspace");
  const agentQueryParam = searchParams.get("agent");

  const {
    session,
    isHydrated,
    isSigningIn,
    error: sessionError,
    signIn,
    signUp,
    clearError,
  } = useDashboardSession();

  const activeWorkspaceId =
    workspaceQueryParam || session?.workspaces[0]?.id || null;

  const {
    snapshot,
    isLoading,
    isRefreshing,
    error: loadError,
    isTerminal,
    refresh,
  } = useExplorationTaskDetail({
    workspaceId: activeWorkspaceId,
    accessToken: session?.accessToken ?? null,
    taskId,
  });

  const backHref = agentQueryParam
    ? `/agents/${encodeURIComponent(agentQueryParam)}${workspaceQueryParam
      ? `?workspace=${encodeURIComponent(workspaceQueryParam)}`
      : ""
    }`
    : "/";

  if (!isHydrated) {
    return (
      <div className="min-h-screen bg-[#050907] flex items-center justify-center">
        <BootstrapIcon
          name="arrow-counterclockwise"
          size={24}
          className="animate-spin text-emerald-400"
        />
      </div>
    );
  }

  if (!session) {
    return (
      <div className="min-h-screen bg-[#050907] py-16 px-4">
        <div className="max-w-md mx-auto">
          <AgentSignInCard
            onSignIn={signIn}
            onSignUp={signUp}
            onClearError={clearError}
            isSigningIn={isSigningIn}
            error={sessionError}
          />
        </div>
      </div>
    );
  }

  const task = snapshot?.detail.task;
  const report = snapshot?.report ?? null;
  const pages = snapshot?.pages ?? [];
  const events = snapshot?.detail.events ?? [];
  const openApi = snapshot?.openApi ?? null;

  const progressPercent = Math.min(
    100,
    Math.max(0, task?.progress?.percent ?? 0),
  );

  // A completed run has a fixed duration; while it is running, the elapsed
  // wall clock is not known without an impure read during render.
  const runDurationMs =
    task?.startedAt !== null &&
      task?.startedAt !== undefined &&
      task.completedAt !== null &&
      task.completedAt !== undefined
      ? task.completedAt - task.startedAt
      : null;

  const emptyPagesMessage = !task
    ? "No pages stored."
    : task.explorationStatus === "COMPLETED"
      ? "The run finished without observing any page."
      : task.explorationStatus === "FAILED" || task.explorationStatus === "CANCELLED"
        ? "No pages were stored before the run stopped."
        : "No pages have been stored yet. The agent streams each visit as it happens.";

  return (
    <div className="min-h-screen bg-[#050907] text-[#f4f4f5] font-sans antialiased py-10 px-4 md:px-8 selection:bg-emerald-500/30 selection:text-white">
      <div className="max-w-6xl mx-auto space-y-8">
        {/* Navigation */}
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Link
              href={backHref}
              className="inline-flex items-center gap-2 text-xs font-mono text-zinc-400 hover:text-white transition-colors group cursor-pointer"
            >
              <div className="w-7 h-7 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center group-hover:border-zinc-700 transition-colors">
                <BootstrapIcon name="arrow-left" size={13} />
              </div>
              <span>{agentQueryParam ? "Back to Agent" : "Back to Dashboard"}</span>
            </Link>
          </div>

          <div className="flex items-center gap-2">
            {!isTerminal && task && (
              <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/30">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                Live
              </span>
            )}
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={isLoading || isRefreshing}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:text-white hover:bg-zinc-900 text-xs font-mono transition-colors cursor-pointer disabled:opacity-50"
            >
              <BootstrapIcon
                name="arrow-counterclockwise"
                size={12}
                className={isRefreshing ? "animate-spin text-emerald-400" : ""}
              />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Non-blocking error banner (a failed poll keeps the last snapshot) */}
        {loadError && snapshot && (
          <div
            role="alert"
            className="p-4 rounded-2xl border border-rose-500/30 bg-rose-500/10 text-rose-300 font-mono text-xs flex items-center justify-between gap-4"
          >
            <span>{loadError}</span>
            <button
              type="button"
              onClick={() => void refresh()}
              className="text-rose-300 hover:text-rose-100 underline underline-offset-2 cursor-pointer shrink-0"
            >
              retry
            </button>
          </div>
        )}

        {isLoading && !snapshot ? (
          <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/50 p-16 text-center shadow-2xl backdrop-blur-md">
            <BootstrapIcon
              name="arrow-counterclockwise"
              size={24}
              className="animate-spin text-emerald-400 mx-auto mb-4"
            />
            <div className="text-sm font-medium text-zinc-300">
              Loading exploration task...
            </div>
            <div className="text-xs font-mono text-zinc-500 mt-1 break-all">
              {taskId}
            </div>
          </div>
        ) : loadError && !snapshot ? (
          <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/50 p-16 text-center shadow-2xl backdrop-blur-md">
            <div className="w-12 h-12 rounded-2xl bg-zinc-900 border border-zinc-800 text-rose-400 flex items-center justify-center mx-auto mb-4">
              <BootstrapIcon name="exclamation-triangle" size={22} />
            </div>
            <h3 className="text-base font-semibold text-white">
              Could not load this task
            </h3>
            <p className="text-xs text-zinc-400 mt-1 max-w-md mx-auto leading-relaxed">
              {loadError}
            </p>
            <div className="mt-6 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => void refresh()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-medium transition-colors cursor-pointer"
              >
                <BootstrapIcon name="arrow-counterclockwise" size={13} />
                Retry
              </button>
              <Link
                href={backHref}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs font-medium text-white hover:bg-zinc-800 transition-colors"
              >
                <BootstrapIcon name="arrow-left" size={13} />
                Go back
              </Link>
            </div>
          </div>
        ) : !task ? (
          <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/50 p-16 text-center shadow-2xl backdrop-blur-md">
            <div className="w-12 h-12 rounded-2xl bg-zinc-900 border border-zinc-800 text-zinc-500 flex items-center justify-center mx-auto mb-4">
              <BootstrapIcon name="diagram-3" size={22} />
            </div>
            <h3 className="text-base font-semibold text-white">Task not found</h3>
            <p className="text-xs text-zinc-400 mt-1">
              The task logs returned no task record for this identifier.
            </p>
          </div>
        ) : (
          <>
            {/* Header */}
            <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/60 p-6 md:p-8 shadow-2xl backdrop-blur-md">
              <div className="flex flex-col md:flex-row md:items-start justify-between gap-6">
                <div className="flex items-start gap-4 min-w-0">
                  <div className="w-14 h-14 rounded-2xl bg-zinc-900 border border-zinc-800 text-emerald-400 flex items-center justify-center shrink-0 shadow-lg shadow-emerald-500/5">
                    <BootstrapIcon name="diagram-3" size={26} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-3">
                      <h1 className="text-2xl md:text-3xl font-bold text-white tracking-tight wrap-break-word">
                        {task.name}
                      </h1>
                      <ExplorationStatusBadge status={task.explorationStatus} />
                      <ProcessingStatusBadge status={task.processingStatus} />
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono text-zinc-400">
                      <a
                        href={task.startUrl}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="inline-flex items-center gap-1.5 text-zinc-300 hover:text-emerald-400 transition-colors break-all"
                        title={task.startUrl}
                      >
                        <BootstrapIcon name="link-45deg" size={11} />
                        <span>{task.startUrl}</span>
                      </a>
                      <span className="text-zinc-700">•</span>
                      <span className="text-zinc-500">{task.jobType}</span>
                      <span className="text-zinc-700">•</span>
                      <span className="text-zinc-500">Task</span>
                      <span className="text-zinc-300 break-all">{task.id}</span>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] font-mono">
                      {task.assignedAgentId ? (
                        <Link
                          href={`/agents/${encodeURIComponent(task.assignedAgentId)}${activeWorkspaceId
                              ? `?workspace=${encodeURIComponent(activeWorkspaceId)}`
                              : ""
                            }`}
                          className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-emerald-400 hover:border-zinc-700 transition-colors"
                        >
                          <BootstrapIcon name="laptop" size={11} />
                          {task.assignedAgentId}
                        </Link>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-500">
                          <BootstrapIcon name="laptop" size={11} />
                          Unassigned
                        </span>
                      )}
                      {task.leaseId && (
                        <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400">
                          <BootstrapIcon name="lock" size={11} />
                          lease {task.leaseId.slice(0, 8)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 shrink-0 text-xs font-mono">
                  <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-4 py-3">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                      Attempts
                    </div>
                    <div className="mt-1 text-base font-semibold text-white">
                      {task.attempts}
                      <span className="text-zinc-500">/{task.maxAttempts}</span>
                    </div>
                  </div>
                  <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-4 py-3">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                      Run time
                    </div>
                    <div className="mt-1 text-base font-semibold text-white">
                      {formatDuration(runDurationMs)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-4 py-3">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                      Stored pages
                    </div>
                    <div className="mt-1 text-base font-semibold text-white">
                      {formatCount(pages.length)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-4 py-3">
                    <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                      Created
                    </div>
                    <div
                      className="mt-1 text-sm font-semibold text-white"
                      title={formatDateTime(task.createdAt)}
                    >
                      {formatRelativeTime(task.createdAt)}
                    </div>
                  </div>
                </div>
              </div>

              {task.progress && (
                <div className="mt-6">
                  <div className="flex items-center justify-between gap-4 text-[10px] font-mono text-zinc-500">
                    <span className="truncate">
                      {task.progress.message ?? "Agent progress"}
                    </span>
                    <span className="shrink-0">
                      {Math.round(progressPercent)}% ·{" "}
                      {formatRelativeTime(task.progress.updatedAt)}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 rounded-full bg-zinc-900 overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 transition-all duration-500"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Last error, if the run failed */}
            {task.lastError && (
              <div
                role="alert"
                className="p-4 rounded-2xl border border-rose-500/30 bg-rose-500/10 text-rose-300 font-mono text-xs flex items-start gap-2.5"
              >
                <BootstrapIcon
                  name="exclamation-triangle"
                  size={14}
                  className="text-rose-400 mt-0.5 shrink-0"
                />
                <div className="min-w-0">
                  <div className="font-semibold text-rose-200 mb-1">
                    Last reported error
                  </div>
                  <div className="whitespace-pre-wrap wrap-break-word">
                    {task.lastError}
                  </div>
                </div>
              </div>
            )}

            {report ? (
              <ExplorationReportSummary record={report} />
            ) : (
              reportNoticeFor(task.explorationStatus)
            )}

            <OpenApiExportCard
              spec={openApi}
              status={task.explorationStatus}
              workspaceId={activeWorkspaceId}
              taskId={task.id}
              accessToken={session?.accessToken ?? null}
            />

            <ExplorationPagesTable
              pages={pages}
              emptyMessage={emptyPagesMessage}
            />

            <ExplorationTaskTimeline events={events} />
          </>
        )}
      </div>
    </div>
  );
}
