import type { ExplorationTaskPage } from "@luxray/shared";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import { formatCount, formatDuration, formatRelativeTime } from "@/lib/format";

function httpStatusBadge(page: ExplorationTaskPage) {
  if (page.error) {
    return (
      <span
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono bg-rose-500/10 text-rose-400 border border-rose-500/30"
        title={page.error}
      >
        <BootstrapIcon name="exclamation-triangle" size={10} />
        error
      </span>
    );
  }

  const status = page.httpStatus;
  if (status === null) {
    return <span className="text-zinc-500">—</span>;
  }

  const tone =
    status >= 500
      ? "bg-rose-500/10 text-rose-400 border-rose-500/30"
      : status >= 400
        ? "bg-amber-500/10 text-amber-300 border-amber-500/30"
        : status >= 300
          ? "bg-sky-500/10 text-sky-300 border-sky-500/30"
          : "bg-emerald-500/10 text-emerald-400 border-emerald-500/30";

  return (
    <span
      className={`inline-flex px-1.5 py-0.5 rounded text-[10px] font-mono border ${tone}`}
    >
      {status}
    </span>
  );
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function PageLink({ page }: { page: ExplorationTaskPage }) {
  if (!isHttpUrl(page.url)) {
    return (
      <span className="text-zinc-300 break-all" title={page.url}>
        {page.url}
      </span>
    );
  }

  return (
    <a
      href={page.url}
      target="_blank"
      rel="noreferrer noopener"
      className="inline-flex items-start gap-1 text-zinc-300 hover:text-emerald-400 transition-colors break-all"
      title={page.url}
    >
      <span>{page.url}</span>
      <BootstrapIcon
        name="box-arrow-up-right"
        size={10}
        className="mt-0.5 shrink-0 text-zinc-600"
      />
    </a>
  );
}

/**
 * Pages the agent actually visited, in visit order.
 *
 * This is the durable copy streamed over Kafka, not a reconstruction from the
 * report totals: a page appears here only once the control plane stored it.
 */
export function ExplorationPagesTable({
  pages,
  emptyMessage,
}: {
  pages: readonly ExplorationTaskPage[];
  emptyMessage: string;
}) {
  return (
    <div className="rounded-2xl border border-zinc-800/80 bg-zinc-950/50 overflow-hidden shadow-2xl backdrop-blur-md">
      <div className="p-5 border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-3 bg-zinc-900/30">
        <div className="flex items-center gap-2.5">
          <BootstrapIcon name="link-45deg" size={15} className="text-cyan-400" />
          <h3 className="text-sm font-semibold text-white">Observed Pages</h3>
          <span className="px-2 py-0.5 rounded-md bg-zinc-900 text-[10px] font-mono text-zinc-400 border border-zinc-800">
            {pages.length}
          </span>
        </div>
        <span className="text-xs font-mono text-zinc-500">
          Visit order from the agent stream
        </span>
      </div>

      {pages.length === 0 ? (
        <div className="p-12 text-center">
          <div className="w-10 h-10 rounded-2xl bg-zinc-900 border border-zinc-800 text-zinc-500 flex items-center justify-center mx-auto mb-3">
            <BootstrapIcon name="link-45deg" size={18} />
          </div>
          <p className="text-xs text-zinc-500 max-w-sm mx-auto leading-relaxed">
            {emptyMessage}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs font-sans">
            <thead className="border-b border-zinc-800/80 bg-zinc-900/40 text-zinc-400 font-mono uppercase text-[10px] tracking-wider">
              <tr>
                <th className="py-3 px-4 w-12 text-right">#</th>
                <th className="py-3 px-4">Page</th>
                <th className="py-3 px-4">Depth</th>
                <th className="py-3 px-4">HTTP</th>
                <th className="py-3 px-4">Auth</th>
                <th className="py-3 px-4 text-right">Links</th>
                <th className="py-3 px-4 text-right">Txn</th>
                <th className="py-3 px-4 text-right">Time</th>
                <th className="py-3 px-4 text-right">Observed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-900 font-mono">
              {pages.map((page) => (
                <tr
                  key={`${page.sequence}-${page.url}`}
                  className="hover:bg-zinc-900/30 transition-colors align-top"
                >
                  <td className="py-3.5 px-4 text-right text-zinc-500">
                    {page.sequence}
                  </td>
                  <td className="py-3.5 px-4 max-w-md">
                    <PageLink page={page} />
                    {page.title && (
                      <div
                        className="mt-1 text-[11px] font-sans text-zinc-500 truncate"
                        title={page.title}
                      >
                        {page.title}
                      </div>
                    )}
                    {page.duplicateOf && (
                      <div className="mt-1 text-[10px] text-zinc-500 truncate">
                        duplicate of {page.duplicateOf}
                      </div>
                    )}
                  </td>
                  <td className="py-3.5 px-4 text-zinc-400">
                    {page.depth}
                  </td>
                  <td className="py-3.5 px-4">{httpStatusBadge(page)}</td>
                  <td className="py-3.5 px-4">
                    {page.authRequired ? (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] bg-amber-500/10 text-amber-300 border border-amber-500/30">
                        <BootstrapIcon name="lock" size={10} />
                        wall
                      </span>
                    ) : (
                      <span className="text-zinc-600">—</span>
                    )}
                  </td>
                  <td className="py-3.5 px-4 text-right text-zinc-400">
                    {formatCount(page.linksFound)}
                  </td>
                  <td className="py-3.5 px-4 text-right text-zinc-400">
                    {formatCount(page.transactions)}
                  </td>
                  <td className="py-3.5 px-4 text-right text-zinc-400">
                    {formatDuration(page.durationMs)}
                  </td>
                  <td
                    className="py-3.5 px-4 text-right text-zinc-500"
                    title={new Date(page.observedAt).toLocaleString()}
                  >
                    {formatRelativeTime(page.observedAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
