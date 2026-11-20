"use client";

import { useEffect, useId, useState } from "react";
import type { AdminBusinessReport } from "@luxray/shared";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import { formatCount, formatUtcDateTime } from "@/lib/format";
import { describeAdminError, fetchAdminReport } from "@/services/admin";
import {
  AdminCard,
  AdminEmpty,
  AdminLoading,
  AdminNotice,
  AdminSectionHeading,
  AdminStat,
} from "./primitives";

const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 366;
const DEFAULT_PRESET_DAYS = 30;

interface ReportRange {
  readonly from: number;
  readonly to: number;
}

interface AdminReportsPanelProps {
  readonly accessToken: string;
}

function lastDaysRange(days: number): ReportRange {
  const to = Date.now();
  return { from: to - (days - 1) * DAY_MS, to };
}

/**
 * The opening range is fixed when the module loads: the panel is only ever
 * mounted on the client, after the session check, so this cannot differ from
 * anything the server rendered.
 */
const INITIAL_RANGE = lastDaysRange(DEFAULT_PRESET_DAYS);

function utcDateValue(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

/** `YYYY-MM-DD` → the first or last millisecond of that UTC calendar day. */
function utcDayBounds(
  fromDate: string,
  toDate: string,
): { readonly from: number; readonly to: number } | null {
  const fromMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromDate);
  const toMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toDate);
  if (!fromMatch || !toMatch) return null;

  const from = Date.UTC(
    Number(fromMatch[1]),
    Number(fromMatch[2]) - 1,
    Number(fromMatch[3]),
  );
  const to = Date.UTC(
    Number(toMatch[1]),
    Number(toMatch[2]) - 1,
    Number(toMatch[3]),
    23,
    59,
    59,
    999,
  );

  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) return null;
  return { from, to };
}

/**
 * Business report over a closed range of UTC days. Every figure is an
 * aggregate of stored rows; nothing here is estimated.
 */
export function AdminReportsPanel({ accessToken }: AdminReportsPanelProps) {
  const fieldId = useId();
  const [range, setRange] = useState<ReportRange>(INITIAL_RANGE);
  const [preset, setPreset] = useState<number | "custom">(DEFAULT_PRESET_DAYS);
  const [fromDate, setFromDate] = useState(() => utcDateValue(INITIAL_RANGE.from));
  const [toDate, setToDate] = useState(() => utcDateValue(INITIAL_RANGE.to));
  const [customError, setCustomError] = useState<string | null>(null);

  const [report, setReport] = useState<AdminBusinessReport | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    fetchAdminReport({ accessToken, signal: controller.signal }, range)
      .then((data) => {
        if (cancelled) return;
        setReport(data);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(describeAdminError(err));
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [accessToken, range, reloadToken]);

  const applyPreset = (days: number) => {
    setIsLoading(true);
    setPreset(days);
    setCustomError(null);
    const next = lastDaysRange(days);
    setRange(next);
    setFromDate(utcDateValue(next.from));
    setToDate(utcDateValue(next.to));
  };

  const applyCustomRange = (event: React.FormEvent) => {
    event.preventDefault();
    setCustomError(null);

    const bounds = utcDayBounds(fromDate, toDate);
    if (!bounds) {
      setCustomError("Choose two valid UTC dates, with the start on or before the end.");
      return;
    }

    const days = Math.floor((bounds.to - bounds.from) / DAY_MS) + 1;
    if (days > MAX_RANGE_DAYS) {
      setCustomError(`A report may cover at most ${MAX_RANGE_DAYS} days.`);
      return;
    }

    setIsLoading(true);
    setPreset("custom");
    setRange({ from: bounds.from, to: bounds.to });
  };

  const retry = () => {
    setIsLoading(true);
    setError(null);
    setReloadToken((token) => token + 1);
  };

  const totals = report?.totals;
  const daily = report?.daily ?? [];
  const statuses = report?.taskStatusBreakdown ?? [];
  const topWorkspaces = report?.topWorkspaces ?? [];

  const maxDaily = daily.reduce((max, point) => Math.max(max, point.tasks, point.pages), 0);
  const maxStatus = statuses.reduce((max, slice) => Math.max(max, slice.count), 0);
  const maxWorkspaceTasks = topWorkspaces.reduce((max, slice) => Math.max(max, slice.tasks), 0);

  return (
    <div className="space-y-4">
      <AdminCard>
        <AdminSectionHeading
          eyebrow="Telemetry"
          title="Business report"
          description="Aggregates straight from Postgres. Daily buckets are UTC calendar days."
        />

        <div className="space-y-3 border-b border-zinc-800/80 px-5 py-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {[7, 30, 90].map((days) => (
              <button
                key={days}
                type="button"
                aria-pressed={preset === days}
                onClick={() => applyPreset(days)}
                className={`cursor-pointer rounded-lg border px-3 py-1.5 font-mono text-[11px] transition-colors ${
                  preset === days
                    ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                    : "border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                }`}
              >
                {days} days
              </button>
            ))}
            <span
              className={`rounded-lg border px-3 py-1.5 font-mono text-[11px] ${
                preset === "custom"
                  ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                  : "border-transparent text-zinc-600"
              }`}
            >
              custom
            </span>
          </div>

          <form
            onSubmit={applyCustomRange}
            className="flex flex-col gap-2 sm:flex-row sm:items-end"
          >
            <div className="flex-1">
              <label
                htmlFor={`${fieldId}-from`}
                className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-zinc-500"
              >
                From (UTC)
              </label>
              <input
                id={`${fieldId}-from`}
                type="date"
                value={fromDate}
                onChange={(event) => setFromDate(event.target.value)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950/80 px-3 py-1.5 font-mono text-[11px] text-zinc-200 focus:border-emerald-500/60 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
              />
            </div>
            <div className="flex-1">
              <label
                htmlFor={`${fieldId}-to`}
                className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-zinc-500"
              >
                To (UTC)
              </label>
              <input
                id={`${fieldId}-to`}
                type="date"
                value={toDate}
                onChange={(event) => setToDate(event.target.value)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950/80 px-3 py-1.5 font-mono text-[11px] text-zinc-200 focus:border-emerald-500/60 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
              />
            </div>
            <button
              type="submit"
              className="cursor-pointer rounded-xl border border-zinc-700 px-3 py-1.5 font-mono text-[11px] text-zinc-200 transition-colors hover:bg-zinc-900 sm:mb-px"
            >
              Apply range
            </button>
          </form>

          {customError ? <AdminNotice tone="error">{customError}</AdminNotice> : null}

          {report ? (
            <p className="font-mono text-[10px] text-zinc-600">
              {formatUtcDateTime(report.range.from)} → {formatUtcDateTime(report.range.to)} ·{" "}
              {report.range.days} day{report.range.days === 1 ? "" : "s"}
            </p>
          ) : null}
        </div>

        {error ? (
          <div className="px-5 pt-4">
            <AdminNotice tone="error">
              {error}{" "}
              <button
                type="button"
                onClick={retry}
                className="cursor-pointer font-semibold text-rose-100 underline underline-offset-2"
              >
                Retry
              </button>
            </AdminNotice>
          </div>
        ) : null}

        {isLoading && !report ? (
          <AdminLoading label="Aggregating the report…" />
        ) : !report || !totals ? (
          error ? null : (
            <AdminEmpty
              icon="file-earmark-text"
              title="No report yet"
              body="Pick a range to aggregate accounts, workspaces, agents, tasks, pages, and generated specifications."
            />
          )
        ) : (
          <div className={`space-y-6 px-5 py-5 transition-opacity ${isLoading ? "opacity-60" : ""}`}>
            <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
              <AdminStat
                label="Accounts"
                value={formatCount(totals.users)}
                hint="all time"
              />
              <AdminStat
                label="New accounts"
                value={formatCount(totals.newUsers)}
                hint="in range"
                tone={totals.newUsers > 0 ? "good" : "default"}
              />
              <AdminStat
                label="Disabled"
                value={formatCount(totals.disabledUsers)}
                hint="all time"
                tone={totals.disabledUsers > 0 ? "warn" : "default"}
              />
              <AdminStat label="Workspaces" value={formatCount(totals.workspaces)} hint="all time" />
              <AdminStat label="Agents" value={formatCount(totals.agents)} hint="all time" />
              <AdminStat
                label="Connected agents"
                value={formatCount(totals.connectedAgents)}
                hint="all time"
                tone={totals.connectedAgents > 0 ? "good" : "default"}
              />
              <AdminStat label="Tasks" value={formatCount(totals.tasks)} hint="in range" />
              <AdminStat
                label="Completed"
                value={formatCount(totals.completedTasks)}
                hint="in range"
                tone={totals.completedTasks > 0 ? "good" : "default"}
              />
              <AdminStat
                label="Failed"
                value={formatCount(totals.failedTasks)}
                hint="in range"
                tone={totals.failedTasks > 0 ? "bad" : "default"}
              />
              <AdminStat
                label="Pages observed"
                value={formatCount(totals.pagesObserved)}
                hint="in range"
              />
              <AdminStat
                label="Pages with errors"
                value={formatCount(totals.pagesWithErrors)}
                hint="in range"
                tone={totals.pagesWithErrors > 0 ? "bad" : "default"}
              />
              <AdminStat
                label="Auth required"
                value={formatCount(totals.authRequiredPages)}
                hint="pages in range"
                tone={totals.authRequiredPages > 0 ? "warn" : "default"}
              />
              <AdminStat
                label="Transactions"
                value={formatCount(totals.transactions)}
                hint="in range"
              />
              <AdminStat
                label="OpenAPI specs"
                value={formatCount(totals.openApiSpecs)}
                hint="in range"
              />
              <AdminStat
                label="Spec endpoints"
                value={formatCount(totals.openApiEndpoints)}
                hint="in range"
              />
            </dl>

            <section aria-labelledby={`${fieldId}-daily`}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3
                  id={`${fieldId}-daily`}
                  className="font-mono text-[10px] uppercase tracking-[0.2em] text-zinc-500"
                >
                  Daily activity
                </h3>
                <div className="flex items-center gap-3 font-mono text-[10px] text-zinc-500">
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden className="h-1.5 w-2.5 rounded-sm bg-emerald-400/80" />
                    pages
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden className="h-1.5 w-2.5 rounded-sm bg-sky-400/80" />
                    tasks
                  </span>
                </div>
              </div>

              {maxDaily === 0 ? (
                <p className="mt-4 rounded-xl border border-dashed border-zinc-800 px-4 py-6 text-center font-mono text-[11px] text-zinc-600">
                  No tasks or pages were recorded in this range.
                </p>
              ) : (
                <div className="mt-3 overflow-x-auto">
                  <div
                    aria-hidden
                    className="flex h-28 items-end gap-[2px]"
                    style={{ minWidth: `${Math.max(daily.length * 7, 100)}px` }}
                  >
                    {daily.map((point) => (
                      <div
                        key={point.date}
                        className="flex min-w-0 flex-1 flex-col justify-end gap-[1px]"
                        title={`${point.date}: ${formatCount(point.tasks)} tasks, ${formatCount(
                          point.pages,
                        )} pages`}
                      >
                        <div
                          className="rounded-t-sm bg-emerald-400/80"
                          style={{
                            height: `${point.pages === 0 ? 0 : Math.max((point.pages / maxDaily) * 96, 2)}px`,
                          }}
                        />
                        <div
                          className="rounded-t-sm bg-sky-400/80"
                          style={{
                            height: `${point.tasks === 0 ? 0 : Math.max((point.tasks / maxDaily) * 96, 2)}px`,
                          }}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {daily.length > 0 ? (
                <details className="mt-3">
                  <summary className="cursor-pointer font-mono text-[10px] text-zinc-500 hover:text-zinc-300">
                    Exact daily values
                  </summary>
                  <div className="mt-2 max-h-56 overflow-auto rounded-xl border border-zinc-800">
                    <table className="w-full text-left font-mono text-[10px]">
                      <thead className="sticky top-0 bg-zinc-900 text-zinc-500">
                        <tr>
                          <th scope="col" className="px-3 py-1.5 font-normal">
                            Day (UTC)
                          </th>
                          <th scope="col" className="px-3 py-1.5 text-right font-normal">
                            Tasks
                          </th>
                          <th scope="col" className="px-3 py-1.5 text-right font-normal">
                            Pages
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-900 text-zinc-300">
                        {daily.map((point) => (
                          <tr key={point.date}>
                            <td className="px-3 py-1.5">{point.date}</td>
                            <td className="px-3 py-1.5 text-right">{formatCount(point.tasks)}</td>
                            <td className="px-3 py-1.5 text-right">{formatCount(point.pages)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              ) : null}
            </section>

            <div className="grid gap-6 lg:grid-cols-2">
              <section aria-labelledby={`${fieldId}-status`}>
                <h3
                  id={`${fieldId}-status`}
                  className="font-mono text-[10px] uppercase tracking-[0.2em] text-zinc-500"
                >
                  Task status
                </h3>
                {statuses.length === 0 ? (
                  <p className="mt-3 rounded-xl border border-dashed border-zinc-800 px-4 py-6 text-center font-mono text-[11px] text-zinc-600">
                    No tasks were created in this range.
                  </p>
                ) : (
                  <ul className="mt-3 space-y-2.5">
                    {statuses.map((slice) => (
                      <li key={slice.status}>
                        <div className="flex items-baseline justify-between gap-3 font-mono text-[10px]">
                          <span className="text-zinc-300">{slice.status}</span>
                          <span className="text-zinc-500">{formatCount(slice.count)}</span>
                        </div>
                        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-zinc-900">
                          <div
                            className={
                              slice.status === "FAILED"
                                ? "h-full rounded-full bg-rose-400/80"
                                : slice.status === "COMPLETED"
                                  ? "h-full rounded-full bg-emerald-400/80"
                                  : "h-full rounded-full bg-zinc-500"
                            }
                            style={{
                              width: `${
                                maxStatus === 0 ? 0 : Math.max((slice.count / maxStatus) * 100, 2)
                              }%`,
                            }}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section aria-labelledby={`${fieldId}-workspaces`}>
                <h3
                  id={`${fieldId}-workspaces`}
                  className="font-mono text-[10px] uppercase tracking-[0.2em] text-zinc-500"
                >
                  Top workspaces
                </h3>
                {topWorkspaces.length === 0 ? (
                  <p className="mt-3 rounded-xl border border-dashed border-zinc-800 px-4 py-6 text-center font-mono text-[11px] text-zinc-600">
                    No workspace recorded activity in this range.
                  </p>
                ) : (
                  <ul className="mt-3 space-y-2.5">
                    {topWorkspaces.map((slice) => (
                      <li key={slice.workspaceId}>
                        <div className="flex items-baseline justify-between gap-3">
                          <span className="min-w-0 truncate text-[11px] text-zinc-300">
                            {slice.name}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                            {formatCount(slice.tasks)} tasks · {formatCount(slice.pages)} pages
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-zinc-900">
                          <div
                            className="h-full rounded-full bg-emerald-400/70"
                            style={{
                              width: `${
                                maxWorkspaceTasks === 0
                                  ? 0
                                  : Math.max((slice.tasks / maxWorkspaceTasks) * 100, 2)
                              }%`,
                            }}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>

            <p className="flex items-center gap-1.5 font-mono text-[10px] text-zinc-600">
              <BootstrapIcon name="clock" size={10} />
              Totals marked “all time” are platform-wide; everything else is limited to the selected
              range.
            </p>
          </div>
        )}
      </AdminCard>
    </div>
  );
}
