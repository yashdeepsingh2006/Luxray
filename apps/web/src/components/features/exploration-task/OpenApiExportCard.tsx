"use client";

import { useState } from "react";
import type {
  ExplorationOpenApiFormat,
  ExplorationTaskOpenApi,
  ExplorationTaskStatus,
} from "@luxray/shared";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import { formatBytes, formatCount, formatDateTime } from "@/lib/format";
import { downloadExplorationTaskOpenApi } from "@/services/exploration-tasks";

const TERMINAL_STATUSES: ReadonlySet<ExplorationTaskStatus> = new Set([
  "COMPLETED",
  "FAILED",
  "CANCELLED",
]);

const DOWNLOAD_BUTTON_CLASS =
  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-mono border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed";

interface OpenApiExportCardProps {
  /** Stored metadata, or null when the crawl stored no specification. */
  readonly spec: ExplorationTaskOpenApi | null;
  readonly status: ExplorationTaskStatus;
  readonly workspaceId: string | null;
  readonly taskId: string;
  readonly accessToken: string | null;
}

function Stat({
  label,
  value,
  tone = "default",
}: {
  readonly label: string;
  readonly value: string;
  readonly tone?: "default" | "success" | "muted";
}) {
  const toneClass =
    tone === "success"
      ? "text-emerald-400"
      : tone === "muted"
        ? "text-zinc-400"
        : "text-white";

  return (
    <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-4 py-3">
      <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">
        {label}
      </div>
      <div className={`mt-1 text-sm font-mono truncate ${toneClass}`}>{value}</div>
    </div>
  );
}

function Row({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="text-zinc-500 shrink-0">{label}</span>
      <span className="text-zinc-200 text-right break-all">{value}</span>
    </div>
  );
}

/**
 * The OpenAPI documents a completed crawl generated.
 *
 * The bytes are downloaded on demand with the bearer token, because a plain
 * anchor cannot carry it. A document omitted for exceeding the transport
 * budget is reported as omitted, never offered as a partial file.
 */
export function OpenApiExportCard({
  spec,
  status,
  workspaceId,
  taskId,
  accessToken,
}: OpenApiExportCardProps) {
  const [pendingFormat, setPendingFormat] =
    useState<ExplorationOpenApiFormat | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canDownload = Boolean(workspaceId && accessToken);

  const handleDownload = async (format: ExplorationOpenApiFormat) => {
    if (!workspaceId || !accessToken) return;

    setPendingFormat(format);
    setError(null);
    try {
      const blob = await downloadExplorationTaskOpenApi({
        workspaceId,
        taskId,
        accessToken,
        format,
      });

      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `openapi.${format}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      // Safari needs the URL to survive the click handler.
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (err) {
      setError((err as Error).message || "Could not download the document.");
    } finally {
      setPendingFormat(null);
    }
  };

  return (
    <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/50 overflow-hidden shadow-2xl backdrop-blur-md">
      <div className="p-5 border-b border-zinc-800/80 bg-zinc-900/30 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <BootstrapIcon name="braces" size={15} className="text-emerald-400" />
          <h3 className="text-sm font-semibold text-white">OpenAPI Specification</h3>
          {spec && (
            <span className="px-2 py-0.5 rounded-md bg-zinc-900 text-[10px] font-mono text-zinc-400 border border-zinc-800">
              attempt {spec.attempt}
            </span>
          )}
        </div>
        {spec && (
          <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 text-[10px] font-mono text-emerald-300 border border-emerald-500/30">
            OpenAPI {spec.summary.version}
          </span>
        )}
      </div>

      <div className="p-5 space-y-5">
        {spec === null ? (
          <div className="flex items-start gap-3 rounded-xl border border-zinc-800/80 bg-zinc-900/30 p-4">
            <BootstrapIcon
              name="file-earmark-text"
              size={14}
              className="text-zinc-500 mt-0.5 shrink-0"
            />
            <div className="min-w-0">
              <div className="text-xs font-medium text-zinc-300">
                {TERMINAL_STATUSES.has(status)
                  ? "No specification stored for this run"
                  : "The specification is written when the crawl completes"}
              </div>
              <p className="mt-1 text-[10px] text-zinc-500 leading-relaxed">
                {TERMINAL_STATUSES.has(status)
                  ? "Either the crawl captured no exportable API traffic, or generation failed. The agent records which reason in its run summary; nothing is inferred here."
                  : "Captured API traffic is turned into an OpenAPI 3.1.0 document only after the run finishes."}
              </p>
            </div>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <Stat
                label="Endpoints"
                value={formatCount(spec.summary.endpointCount)}
                tone="success"
              />
              <Stat label="Schemas" value={formatCount(spec.summary.schemaCount)} />
              <Stat
                label="Relationships"
                value={formatCount(spec.summary.relationshipCount)}
              />
              <Stat
                label="Source transactions"
                value={formatCount(spec.summary.sourceTransactions)}
              />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/30 p-4">
                <div className="flex items-center gap-2 mb-3 text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                  <BootstrapIcon name="clock" size={12} className="text-cyan-400" />
                  Generation
                </div>
                <div className="space-y-1.5 text-xs font-mono">
                  <Row
                    label="Generated"
                    value={formatDateTime(spec.summary.generatedAt)}
                  />
                  <Row label="Received" value={formatDateTime(spec.receivedAt)} />
                  <Row label="Agent" value={spec.agentId} />
                </div>
              </div>

              <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/30 p-4">
                <div className="flex items-center gap-2 mb-3 text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                  <BootstrapIcon name="layers" size={12} className="text-indigo-400" />
                  Documents
                </div>

                {spec.summary.omission ? (
                  <div className="space-y-2">
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-mono font-medium bg-amber-500/10 text-amber-300 border border-amber-500/30">
                      <BootstrapIcon name="exclamation-triangle" size={11} />
                      Omitted: too large
                    </div>
                    <p className="text-[10px] text-zinc-500 leading-relaxed">
                      Both documents needed{" "}
                      {formatBytes(spec.summary.omission.byteLength)} against a{" "}
                      {formatBytes(spec.summary.omission.limitBytes)} transport
                      budget, so neither was sent. Truncating would produce a file
                      that lies about the API; the originals remain only on the
                      agent&apos;s artifact disk.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {(["json", "yaml"] as const).map((format) => {
                      const bytes =
                        format === "json"
                          ? spec.summary.jsonBytes
                          : spec.summary.yamlBytes;
                      const isPending = pendingFormat === format;

                      return (
                        <div
                          key={format}
                          className="flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-mono text-zinc-200 uppercase">
                              {format}
                            </div>
                            <div className="text-[10px] font-mono text-zinc-500">
                              {formatBytes(bytes)}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleDownload(format)}
                            disabled={!canDownload || pendingFormat !== null}
                            className={DOWNLOAD_BUTTON_CLASS}
                          >
                            <BootstrapIcon name="file-earmark-text" size={11} />
                            {isPending ? "Preparing…" : "Download"}
                          </button>
                        </div>
                      );
                    })}
                    {!canDownload && (
                      <p className="text-[10px] text-zinc-500">
                        Sign in to download the documents.
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-[11px] font-mono text-rose-300"
              >
                <BootstrapIcon
                  name="exclamation-triangle"
                  size={12}
                  className="text-rose-400 mt-0.5 shrink-0"
                />
                <span className="break-words">{error}</span>
              </div>
            )}

            <p className="text-[10px] text-zinc-500 leading-relaxed">
              Generated deterministically from captured crawl traffic and stored
              with the completion. The control plane returns the exact bytes the
              agent wrote, so a locally computed digest still matches.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
