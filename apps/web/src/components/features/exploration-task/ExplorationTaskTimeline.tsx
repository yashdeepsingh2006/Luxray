import type { ExplorationTaskEvent } from "@luxray/shared";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import { formatDateTime, formatRelativeTime } from "@/lib/format";

function eventTone(type: string): string {
  switch (type) {
    case "CREATED":
      return "bg-sky-500/10 text-sky-300 border-sky-500/30";
    case "ACKNOWLEDGED":
    case "ASSIGNED":
      return "bg-indigo-500/10 text-indigo-300 border-indigo-500/30";
    case "STATUS_CHANGED":
    case "RESUMED":
      return "bg-emerald-500/10 text-emerald-400 border-emerald-500/30";
    case "CANCELLED":
    case "LEASE_EXPIRED":
      return "bg-rose-500/10 text-rose-400 border-rose-500/30";
    case "PAUSED":
    case "RETRY_SCHEDULED":
      return "bg-amber-500/10 text-amber-300 border-amber-500/30";
    default:
      return "bg-zinc-800/60 text-zinc-300 border-zinc-700/50";
  }
}

/**
 * Append-only task history as the API returns it.
 *
 * The Kafka event stream is a mirror of these rows; this list is read from
 * Postgres, so it survives a broker restart and shows the same order.
 */
export function ExplorationTaskTimeline({
  events,
}: {
  events: readonly ExplorationTaskEvent[];
}) {
  const ordered = [...events].sort((left, right) => left.sequence - right.sequence);

  return (
    <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/50 overflow-hidden shadow-2xl backdrop-blur-md">
      <div className="p-5 border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-3 bg-zinc-900/30">
        <div className="flex items-center gap-2.5">
          <BootstrapIcon name="activity" size={15} className="text-indigo-400" />
          <h3 className="text-sm font-semibold text-white">Task History</h3>
          <span className="px-2 py-0.5 rounded-md bg-zinc-900 text-[10px] font-mono text-zinc-400 border border-zinc-800">
            {ordered.length}
          </span>
        </div>
        <span className="text-xs font-mono text-zinc-500">
          Postgres event log
        </span>
      </div>

      {ordered.length === 0 ? (
        <div className="p-10 text-center text-xs text-zinc-500">
          No lifecycle events recorded yet.
        </div>
      ) : (
        <ol className="divide-y divide-zinc-900 max-h-96 overflow-y-auto">
          {ordered.map((event) => (
            <li
              key={event.id}
              className="px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs"
            >
              <span className="w-8 text-right font-mono text-zinc-600 shrink-0">
                {event.sequence}
              </span>
              <span
                className={`inline-flex px-1.5 py-0.5 rounded text-[10px] font-mono border ${eventTone(event.type)}`}
              >
                {event.type}
              </span>
              <span className="font-mono text-zinc-400">
                {event.fromStatus && event.toStatus ? (
                  <>
                    {event.fromStatus}
                    <span className="mx-1.5 text-zinc-600">→</span>
                    <span className="text-zinc-200">{event.toStatus}</span>
                  </>
                ) : event.toStatus ? (
                  <span className="text-zinc-200">{event.toStatus}</span>
                ) : (
                  <span className="text-zinc-600">—</span>
                )}
              </span>
              <span
                className="ml-auto text-zinc-500 font-mono"
                title={formatDateTime(event.createdAt)}
              >
                {formatRelativeTime(event.createdAt)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
