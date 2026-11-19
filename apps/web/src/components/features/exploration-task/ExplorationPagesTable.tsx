"use client";

import { useState, useMemo, useEffect } from "react";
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
  defaultPageSize = 10,
}: {
  pages: readonly ExplorationTaskPage[];
  emptyMessage: string;
  defaultPageSize?: number;
}) {
  const [pageSize, setPageSize] = useState(defaultPageSize);
  const [currentPage, setCurrentPage] = useState(1);

  const totalPages = Math.max(1, Math.ceil(pages.length / pageSize));

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(Math.max(1, totalPages));
    }
  }, [currentPage, totalPages]);

  const startIndex = (currentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, pages.length);

  const paginatedPages = useMemo(
    () => pages.slice(startIndex, endIndex),
    [pages, startIndex, endIndex],
  );

  const pageNumbers = useMemo(() => {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }
    const list: (number | string)[] = [];
    if (currentPage <= 3) {
      list.push(1, 2, 3, 4, "...", totalPages);
    } else if (currentPage >= totalPages - 2) {
      list.push(1, "...", totalPages - 3, totalPages - 2, totalPages - 1, totalPages);
    } else {
      list.push(1, "...", currentPage - 1, currentPage, currentPage + 1, "...", totalPages);
    }
    return list;
  }, [currentPage, totalPages]);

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
        <div className="flex items-center gap-2 text-xs font-mono text-zinc-500">
          {totalPages > 1 && (
            <span className="text-zinc-400">
              Page {currentPage} of {totalPages} ·
            </span>
          )}
          <span>Visit order from the agent stream</span>
        </div>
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
        <>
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
                {paginatedPages.map((page) => (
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

          {/* Pagination Controls */}
          {pages.length > 0 && (
            <div className="p-4 border-t border-zinc-800/80 bg-zinc-900/30 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs font-mono">
              {/* Item Range and Page Size */}
              <div className="flex flex-wrap items-center gap-3 text-zinc-400">
                <span>
                  Showing <span className="text-zinc-200 font-semibold">{startIndex + 1}</span>–
                  <span className="text-zinc-200 font-semibold">{endIndex}</span> of{" "}
                  <span className="text-zinc-200 font-semibold">{pages.length}</span> pages
                </span>

                <div className="flex items-center gap-1.5 border-l border-zinc-800 pl-3">
                  <span className="text-zinc-500 text-[11px]">Rows:</span>
                  <select
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setCurrentPage(1);
                    }}
                    className="bg-zinc-900 border border-zinc-800 rounded-lg px-2 py-1 text-zinc-300 text-xs focus:outline-none focus:border-emerald-500 cursor-pointer"
                    aria-label="Rows per page"
                  >
                    <option value={5}>5</option>
                    <option value={10}>10</option>
                    <option value={20}>20</option>
                    <option value={50}>50</option>
                  </select>
                </div>
              </div>

              {/* Navigation Buttons */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-800 bg-zinc-900/80 text-zinc-300 hover:text-white hover:bg-zinc-800 disabled:opacity-40 disabled:hover:bg-zinc-900/80 disabled:hover:text-zinc-300 disabled:cursor-not-allowed transition-colors cursor-pointer text-xs"
                  aria-label="Previous page"
                >
                  <BootstrapIcon name="arrow-left" size={11} />
                  <span className="hidden sm:inline">Prev</span>
                </button>

                {/* Page Number Pills */}
                <div className="flex items-center gap-1">
                  {pageNumbers.map((p, idx) =>
                    typeof p === "number" ? (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setCurrentPage(p)}
                        className={`min-w-[28px] h-7 px-2 rounded-lg text-xs font-mono transition-colors cursor-pointer ${
                          currentPage === p
                            ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 font-medium"
                            : "text-zinc-400 hover:text-white hover:bg-zinc-800/80 border border-transparent"
                        }`}
                      >
                        {p}
                      </button>
                    ) : (
                      <span key={`ellipsis-${idx}`} className="px-1 text-zinc-600">
                        …
                      </span>
                    ),
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-800 bg-zinc-900/80 text-zinc-300 hover:text-white hover:bg-zinc-800 disabled:opacity-40 disabled:hover:bg-zinc-900/80 disabled:hover:text-zinc-300 disabled:cursor-not-allowed transition-colors cursor-pointer text-xs"
                  aria-label="Next page"
                >
                  <span className="hidden sm:inline">Next</span>
                  <BootstrapIcon name="arrow-right" size={11} />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
