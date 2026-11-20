"use client";

import { useId, useState } from "react";
import Link from "next/link";
import type { DashboardSession } from "@/lib/dashboard-session";
import { BootstrapIcon, type BootstrapIconName } from "@/components/common/BootstrapIcon";
import { AdminNotificationsPanel } from "./AdminNotificationsPanel";
import { AdminReportsPanel } from "./AdminReportsPanel";
import { AdminUsersPanel } from "./AdminUsersPanel";

const TABS = [
  { id: "users", label: "Accounts", icon: "people" },
  { id: "notifications", label: "Notifications", icon: "activity" },
  { id: "reports", label: "Reports", icon: "file-earmark-text" },
] as const satisfies readonly {
  readonly id: string;
  readonly label: string;
  readonly icon: BootstrapIconName;
}[];

type AdminTab = (typeof TABS)[number]["id"];

interface AdminConsoleProps {
  readonly session: DashboardSession;
  readonly onSignOut: () => void;
}

/**
 * Shell for platform administration: the navigation, the account strip, and
 * one panel at a time. Only the active panel is mounted, so switching tabs
 * stops its requests rather than leaving them polling in the background.
 */
export function AdminConsole({ session, onSignOut }: AdminConsoleProps) {
  const idPrefix = useId();
  const [activeTab, setActiveTab] = useState<AdminTab>("users");

  const focusTab = (tab: AdminTab) => {
    setActiveTab(tab);
    document.getElementById(`${idPrefix}-tab-${tab}`)?.focus();
  };

  const onTabKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const index = TABS.findIndex((tab) => tab.id === activeTab);
    if (index < 0) return;

    if (event.key === "ArrowRight") {
      event.preventDefault();
      focusTab(TABS[(index + 1) % TABS.length].id);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      focusTab(TABS[(index - 1 + TABS.length) % TABS.length].id);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusTab(TABS[0].id);
    } else if (event.key === "End") {
      event.preventDefault();
      focusTab(TABS[TABS.length - 1].id);
    }
  };

  return (
    <main className="min-h-screen w-full bg-[#050907] font-sans text-[#f4f4f5] antialiased selection:bg-emerald-500/30 selection:text-white">
      <div className="mx-auto flex w-full max-w-6xl flex-col px-4 py-6 sm:px-6 lg:px-8">
        <header className="flex flex-col gap-4 border-b border-zinc-900 pb-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-baseline gap-3">
            <Link
              href="/"
              className="rounded-lg py-1 font-mono text-sm font-semibold tracking-[0.3em] text-white transition-colors hover:text-emerald-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
            >
              LUXRAY
            </Link>
            <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-amber-300/90">
              Platform administration
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              className="max-w-[16rem] truncate font-mono text-[11px] text-zinc-500"
              title={session.user.email}
            >
              {session.user.email}
            </span>
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 px-2.5 py-1.5 text-[11px] text-zinc-300 transition-colors hover:bg-zinc-900 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
            >
              <BootstrapIcon name="arrow-left" size={11} />
              Dashboard
            </Link>
            <button
              type="button"
              onClick={onSignOut}
              className="cursor-pointer rounded-lg border border-zinc-800 px-2.5 py-1.5 text-[11px] text-zinc-400 transition-colors hover:bg-zinc-900 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
            >
              Sign out
            </button>
          </div>
        </header>

        <div
          role="tablist"
          aria-label="Platform administration sections"
          onKeyDown={onTabKeyDown}
          className="mt-5 flex gap-1 overflow-x-auto border-b border-zinc-900 pb-px"
        >
          {TABS.map((tab) => {
            const selected = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                id={`${idPrefix}-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`${idPrefix}-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-t-lg border-b-2 px-3.5 py-2.5 font-mono text-[11px] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-400/70 ${
                  selected
                    ? "border-emerald-400 text-emerald-300"
                    : "border-transparent text-zinc-500 hover:text-zinc-200"
                }`}
              >
                <BootstrapIcon name={tab.icon} size={12} />
                {tab.label}
              </button>
            );
          })}
        </div>

        <div
          id={`${idPrefix}-panel-${activeTab}`}
          role="tabpanel"
          aria-labelledby={`${idPrefix}-tab-${activeTab}`}
          tabIndex={0}
          className="mt-5 focus:outline-none"
        >
          {activeTab === "users" ? (
            <AdminUsersPanel accessToken={session.accessToken} currentUserId={session.user.id} />
          ) : activeTab === "notifications" ? (
            <AdminNotificationsPanel accessToken={session.accessToken} />
          ) : (
            <AdminReportsPanel accessToken={session.accessToken} />
          )}
        </div>

        <footer className="mt-8 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-900 py-4 font-mono text-[10px] text-zinc-600">
          <span>Administrator access is derived from ADMIN_EMAILS on every session.</span>
          <span>Actions are written to Postgres before this page reports success.</span>
        </footer>
      </div>
    </main>
  );
}
