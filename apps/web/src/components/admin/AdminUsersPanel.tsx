"use client";

import { useEffect, useState } from "react";
import type { AdminUserSummary } from "@luxray/shared";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import { formatDateTime } from "@/lib/format";
import { describeAdminError, listAdminUsers, setAdminUserDisabled } from "@/services/admin";
import {
  AdminCard,
  AdminEmpty,
  AdminLoading,
  AdminNotice,
  AdminSectionHeading,
} from "./primitives";

const PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 300;

interface AdminUsersPanelProps {
  readonly accessToken: string;
  /** The signed-in administrator. The API refuses self-disable; hide the button. */
  readonly currentUserId: string;
}

/**
 * Account administration: search the directory, disable an account (which
 * locks it out of every authenticated route on the API), and re-enable it.
 */
export function AdminUsersPanel({ accessToken, currentUserId }: AdminUsersPanelProps) {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [users, setUsers] = useState<readonly AdminUserSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [confirmingUserId, setConfirmingUserId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Debounce keystrokes so typing an address does not scan on every letter.
  useEffect(() => {
    const handle = window.setTimeout(() => {
      setQuery(search.trim());
      setOffset(0);
      setIsLoading(true);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    listAdminUsers({ accessToken, signal: controller.signal }, { search: query, limit: PAGE_SIZE, offset })
      .then((data) => {
        if (cancelled) return;
        setUsers(data.users);
        setTotal(data.total);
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
  }, [accessToken, query, offset, reloadToken]);

  const retry = () => {
    setIsLoading(true);
    setError(null);
    setReloadToken((token) => token + 1);
  };

  const goToPage = (nextOffset: number) => {
    setIsLoading(true);
    setOffset(nextOffset);
  };

  const toggleDisabled = async (user: AdminUserSummary) => {
    setBusyUserId(user.id);
    setActionError(null);

    try {
      const result = await setAdminUserDisabled(
        { accessToken },
        user.id,
        user.disabledAt === null,
      );
      setUsers((current) =>
        current.map((entry) => (entry.id === result.user.id ? result.user : entry)),
      );
      setConfirmingUserId(null);
    } catch (err) {
      setActionError(describeAdminError(err));
    } finally {
      setBusyUserId(null);
    }
  };

  const pageEnd = Math.min(offset + users.length, total);
  const canGoBack = offset > 0;
  const canGoForward = offset + PAGE_SIZE < total;
  const hasUsers = users.length > 0;

  return (
    <AdminCard>
      <AdminSectionHeading
        eyebrow="Directory"
        title="Accounts"
        description="Disabling an account keeps its data but rejects every sign-in and invalidates live sessions on the next request."
        actions={
          <span className="font-mono text-[11px] text-zinc-500">
            {hasUsers ? `${offset + 1}–${pageEnd} of ${total}` : `${total} total`}
          </span>
        }
      />

      <div className="border-b border-zinc-800/80 bg-zinc-900/20 px-5 py-3">
        <div className="relative">
          <BootstrapIcon
            name="search"
            size={12}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500"
          />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Filter by email…"
            aria-label="Filter accounts by email"
            className="w-full rounded-xl border border-zinc-800 bg-zinc-950/80 py-2 pl-8 pr-8 font-mono text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-emerald-500/60 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
          />
          {search ? (
            <button
              type="button"
              onClick={() => setSearch("")}
              aria-label="Clear account filter"
              className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer rounded p-1 text-zinc-500 hover:text-zinc-200"
            >
              <BootstrapIcon name="x-lg" size={10} />
            </button>
          ) : null}
        </div>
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

      {actionError ? (
        <div className="px-5 pt-4">
          <AdminNotice tone="error" onDismiss={() => setActionError(null)}>
            {actionError}
          </AdminNotice>
        </div>
      ) : null}

      {isLoading && !hasUsers ? (
        <AdminLoading label="Loading accounts…" />
      ) : !hasUsers ? (
        error ? null : (
          <AdminEmpty
            icon="people"
            title={query ? "No account matches that filter" : "No accounts yet"}
            body={
              query
                ? `No email contains “${query}”. The filter is a literal, case-insensitive substring.`
                : "Accounts appear here as soon as someone registers on this deployment."
            }
            action={
              query ? (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  className="cursor-pointer rounded-lg border border-zinc-800 px-3 py-1.5 text-[11px] text-zinc-300 hover:bg-zinc-900"
                >
                  Clear filter
                </button>
              ) : undefined
            }
          />
        )
      ) : (
        <>
          <ul
            aria-busy={isLoading}
            className={`divide-y divide-zinc-900 transition-opacity ${isLoading ? "opacity-60" : ""}`}
          >
            {users.map((user) => {
              const isSelf = user.id === currentUserId;
              const isDisabled = user.disabledAt !== null;
              const isConfirming = confirmingUserId === user.id;
              const isBusy = busyUserId === user.id;

              return (
                <li
                  key={user.id}
                  className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="break-all text-xs font-medium text-zinc-100">
                        {user.email}
                      </span>
                      {user.isAdmin ? (
                        <span className="rounded border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-emerald-300">
                          Admin
                        </span>
                      ) : null}
                      {isSelf ? (
                        <span className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-zinc-400">
                          You
                        </span>
                      ) : null}
                      {isDisabled ? (
                        <span className="rounded border border-rose-400/30 bg-rose-400/10 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-rose-300">
                          Disabled
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 break-all font-mono text-[10px] text-zinc-600">{user.id}</p>
                    <p className="mt-1 font-mono text-[10px] text-zinc-500">
                      {user.workspaceCount} workspace{user.workspaceCount === 1 ? "" : "s"} ·
                      created {formatDateTime(user.createdAt)}
                      {isDisabled ? ` · disabled ${formatDateTime(user.disabledAt)}` : ""}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {isSelf ? (
                      <span className="font-mono text-[10px] text-zinc-600">Signed in</span>
                    ) : isConfirming ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setConfirmingUserId(null)}
                          className="cursor-pointer rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => void toggleDisabled(user)}
                          disabled={isBusy}
                          className="cursor-pointer rounded-lg bg-rose-500 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-rose-400 disabled:cursor-wait disabled:opacity-60"
                        >
                          {isBusy ? "Disabling…" : "Confirm disable"}
                        </button>
                      </>
                    ) : isDisabled ? (
                      <button
                        type="button"
                        onClick={() => void toggleDisabled(user)}
                        disabled={isBusy}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-1.5 text-[11px] font-medium text-emerald-300 transition-colors hover:bg-emerald-400/20 disabled:cursor-wait disabled:opacity-60"
                      >
                        <BootstrapIcon name="check" size={11} />
                        {isBusy ? "Enabling…" : "Enable"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setActionError(null);
                          setConfirmingUserId(user.id);
                        }}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-rose-400/25 bg-rose-400/10 px-2.5 py-1.5 text-[11px] font-medium text-rose-300 transition-colors hover:bg-rose-400/20"
                      >
                        <BootstrapIcon name="lock" size={11} />
                        Disable
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="flex items-center justify-between gap-3 border-t border-zinc-800/80 px-5 py-3">
            <button
              type="button"
              onClick={() => goToPage(Math.max(0, offset - PAGE_SIZE))}
              disabled={!canGoBack || isLoading}
              className="cursor-pointer rounded-lg border border-zinc-800 px-3 py-1.5 font-mono text-[11px] text-zinc-300 transition-colors hover:bg-zinc-900 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Previous
            </button>
            <span className="font-mono text-[10px] text-zinc-500">
              Page {Math.floor(offset / PAGE_SIZE) + 1} of{" "}
              {Math.max(1, Math.ceil(total / PAGE_SIZE))}
            </span>
            <button
              type="button"
              onClick={() => goToPage(offset + PAGE_SIZE)}
              disabled={!canGoForward || isLoading}
              className="cursor-pointer rounded-lg border border-zinc-800 px-3 py-1.5 font-mono text-[11px] text-zinc-300 transition-colors hover:bg-zinc-900 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </>
      )}
    </AdminCard>
  );
}
