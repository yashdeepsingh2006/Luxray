import type {
  ExplorationReportAuthentication,
  ExplorationTaskReport,
} from "@luxray/shared";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import {
  formatCount,
  formatDateTime,
  formatDuration,
} from "@/lib/format";

interface Fact {
  readonly label: string;
  readonly value: string;
  readonly tone?: "default" | "warning" | "success";
}

const TONE_CLASSES: Record<NonNullable<Fact["tone"]>, string> = {
  default: "text-white",
  warning: "text-amber-300",
  success: "text-emerald-400",
};

function FactGrid({ facts }: { facts: readonly Fact[] }) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
      {facts.map((fact) => (
        <div
          key={fact.label}
          className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-4 py-3"
        >
          <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">
            {fact.label}
          </div>
          <div
            className={`mt-1 text-lg font-semibold font-mono ${TONE_CLASSES[fact.tone ?? "default"]}`}
          >
            {fact.value}
          </div>
        </div>
      ))}
    </div>
  );
}

function DefinitionRow({
  label,
  value,
  mono = true,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="text-zinc-500 shrink-0">{label}</span>
      <span
        className={`text-right text-zinc-300 break-all ${mono ? "font-mono" : ""}`}
      >
        {value}
      </span>
    </div>
  );
}

function AuthenticationBlock({
  authentication,
}: {
  authentication: ExplorationReportAuthentication | null;
}) {
  if (!authentication) {
    return (
      <p className="text-xs text-zinc-400 leading-relaxed">
        No authentication was used. Every page in this run was captured as an
        anonymous visitor.
      </p>
    );
  }

  return (
    <div className="space-y-1.5 text-xs font-mono">
      <DefinitionRow label="Strategy" value={authentication.strategy} />
      <DefinitionRow label="Login URL" value={authentication.loginUrl ?? "—"} />
      <DefinitionRow label="Final URL" value={authentication.finalUrl ?? "—"} />
      <DefinitionRow
        label="Cookies"
        value={
          authentication.cookies === null
            ? "not captured"
            : formatCount(authentication.cookies)
        }
      />
      <DefinitionRow
        label="Headers"
        value={formatCount(authentication.headers)}
      />
      <p className="pt-2 text-[10px] font-sans text-zinc-500 leading-relaxed">
        Counts and URLs only. Credential values never leave the agent process.
      </p>
    </div>
  );
}

/**
 * The structured outcome the agent wrote in the same transaction that marked
 * the task COMPLETED. Metadata only: the pages it counts are rendered below.
 */
export function ExplorationReportSummary({
  record,
}: {
  record: ExplorationTaskReport;
}) {
  const report = record.report;
  const totals = report.totals;
  const limits = report.limits;

  const facts: readonly Fact[] = [
    { label: "Pages visited", value: formatCount(totals.pagesVisited) },
    {
      label: "Pages failed",
      value: formatCount(totals.pagesFailed),
      tone: totals.pagesFailed > 0 ? "warning" : "default",
    },
    {
      label: "Auth walls",
      value: formatCount(totals.authRequiredPages),
      tone: totals.authRequiredPages > 0 ? "warning" : "default",
    },
    { label: "Transactions", value: formatCount(totals.transactionsCaptured) },
    { label: "Duplicates", value: formatCount(totals.duplicatePages) },
    { label: "Links found", value: formatCount(totals.linksDiscovered) },
    { label: "Frontier left", value: formatCount(totals.frontierRemaining) },
    {
      label: "Pages streamed",
      value: formatCount(report.pageCount),
      tone: "success",
    },
  ];

  const limitRows: readonly { label: string; value: string }[] = [
    { label: "Max pages", value: formatCount(limits.maxPages) },
    { label: "Max depth", value: formatCount(limits.maxDepth) },
    { label: "Page timeout", value: formatDuration(limits.pageTimeoutMs) },
    { label: "Settle timeout", value: formatDuration(limits.settleTimeoutMs) },
    { label: "Max duration", value: formatDuration(limits.maxDurationMs) },
    {
      label: "Checkpoint every",
      value: `${formatCount(limits.checkpointEveryPages)} pages`,
    },
  ];

  return (
    <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/50 overflow-hidden shadow-2xl backdrop-blur-md">
      <div className="p-5 border-b border-zinc-800/80 bg-zinc-900/30 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <BootstrapIcon
            name="file-earmark-text"
            size={15}
            className="text-emerald-400"
          />
          <h3 className="text-sm font-semibold text-white">Structured Report</h3>
          <span className="px-2 py-0.5 rounded-md bg-zinc-900 text-[10px] font-mono text-zinc-400 border border-zinc-800">
            attempt {record.attempt}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {report.truncatedByLimit ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-mono font-medium bg-amber-500/10 text-amber-300 border border-amber-500/30">
              <BootstrapIcon name="exclamation-triangle" size={11} />
              Stopped by a crawl limit
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-mono font-medium bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
              <BootstrapIcon name="check" size={11} />
              Frontier exhausted naturally
            </span>
          )}
        </div>
      </div>

      <div className="p-5 space-y-5">
        <FactGrid facts={facts} />

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/30 p-4">
            <div className="flex items-center gap-2 mb-3 text-[10px] font-mono uppercase tracking-wider text-zinc-500">
              <BootstrapIcon name="clock" size={12} className="text-cyan-400" />
              Run window
            </div>
            <div className="space-y-1.5 text-xs font-mono">
              <DefinitionRow
                label="Started"
                value={formatDateTime(report.startedAt)}
              />
              <DefinitionRow
                label="Finished"
                value={formatDateTime(report.finishedAt)}
              />
              <DefinitionRow
                label="Duration"
                value={formatDuration(report.durationMs)}
              />
              <DefinitionRow
                label="Received"
                value={formatDateTime(record.receivedAt)}
              />
              <DefinitionRow label="Start URL" value={report.startUrl} />
            </div>
          </div>

          <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/30 p-4">
            <div className="flex items-center gap-2 mb-3 text-[10px] font-mono uppercase tracking-wider text-zinc-500">
              <BootstrapIcon name="lock" size={12} className="text-indigo-400" />
              Authentication
            </div>
            <AuthenticationBlock authentication={report.authentication} />
          </div>

          <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/30 p-4">
            <div className="flex items-center gap-2 mb-3 text-[10px] font-mono uppercase tracking-wider text-zinc-500">
              <BootstrapIcon name="funnel" size={12} className="text-amber-400" />
              Executed limits
            </div>
            <div className="space-y-1.5 text-xs font-mono">
              {limitRows.map((row) => (
                <DefinitionRow
                  key={row.label}
                  label={row.label}
                  value={row.value}
                />
              ))}
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/30 p-4">
          <div className="flex items-center gap-2 mb-3 text-[10px] font-mono uppercase tracking-wider text-zinc-500">
            <BootstrapIcon name="braces" size={12} className="text-emerald-400" />
            Streamed page set
          </div>
          <div className="space-y-1.5 text-xs font-mono">
            <DefinitionRow
              label="Pages"
              value={formatCount(report.pageCount)}
            />
            <DefinitionRow label="Digest" value={report.pageDigest} />
            <DefinitionRow
              label="Agent artifacts"
              value={report.artifactDir ?? "not recorded"}
            />
            <DefinitionRow label="Agent" value={record.agentId} />
          </div>
          <p className="mt-3 text-[10px] text-zinc-500 leading-relaxed">
            The digest covers the streamed (sequence, URL) pairs. A replay of the
            same attempt must match it exactly; a different page set is rejected
            as a lease conflict.
          </p>
        </div>
      </div>
    </div>
  );
}
