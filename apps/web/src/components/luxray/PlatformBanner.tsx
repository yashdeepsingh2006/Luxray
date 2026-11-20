"use client";

import { useEffect, useState } from "react";
import type { PlatformNotification } from "@luxray/shared";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import { fetchActiveNotifications } from "@/services/admin";

/** Announcements the visitor has dismissed. Ids, not content. */
const DISMISSED_KEY = "luxray.dismissed-announcements";
const MAX_VISIBLE = 3;

const TONE_FRAME: Record<
  PlatformNotification["tone"],
  { readonly frame: string; readonly icon: string; readonly accent: string }
> = {
  info: {
    frame: "border-sky-400/30 bg-sky-500/[0.07]",
    icon: "text-sky-300",
    accent: "text-sky-200",
  },
  success: {
    frame: "border-emerald-400/30 bg-emerald-500/[0.07]",
    icon: "text-emerald-300",
    accent: "text-emerald-200",
  },
  warning: {
    frame: "border-amber-400/30 bg-amber-500/[0.07]",
    icon: "text-amber-300",
    accent: "text-amber-200",
  },
  critical: {
    frame: "border-rose-400/30 bg-rose-500/[0.07]",
    icon: "text-rose-300",
    accent: "text-rose-200",
  },
};

function readDismissed(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(DISMISSED_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((value): value is string => typeof value === "string"));
  } catch {
    return new Set();
  }
}

function rememberDismissed(id: string): void {
  try {
    const dismissed = readDismissed();
    dismissed.add(id);
    // Bound the list: an old announcement id is never useful again, but an
    // unbounded array in localStorage is a slow leak.
    const trimmed = [...dismissed].slice(-200);
    window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(trimmed));
  } catch {
    // Storage can be unavailable (private mode, quota). Dismissal then lasts
    // for this page load only.
  }
}

/**
 * Public announcements above the hero content.
 *
 * Reads the unauthenticated endpoint, so it works before anyone signs in. A
 * failed read renders nothing: the landing page never blocks on this.
 */
export function PlatformBanner() {
  const [notifications, setNotifications] = useState<readonly PlatformNotification[]>([]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    // Dismissals are read inside the effect, after mount, so the server and
    // client renders agree.
    const dismissed = readDismissed();

    fetchActiveNotifications({ signal: controller.signal })
      .then((data) => {
        if (cancelled) return;
        setNotifications(data.notifications.filter((item) => !dismissed.has(item.id)));
      })
      .catch(() => {
        if (cancelled) return;
        setNotifications([]);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  const dismiss = (id: string) => {
    rememberDismissed(id);
    setNotifications((current) => current.filter((item) => item.id !== id));
  };

  if (notifications.length === 0) return null;

  const visible = notifications.slice(0, MAX_VISIBLE);
  const hidden = notifications.length - visible.length;

  return (
    <div className="mt-1 w-full space-y-1.5 px-6 sm:px-10 lg:px-12" role="region" aria-label="Announcements">
      {visible.map((notification) => {
        const tone = TONE_FRAME[notification.tone];
        return (
          <div
            key={notification.id}
            className={`flex items-start gap-3 rounded-xl border px-3.5 py-2.5 backdrop-blur-md ${tone.frame}`}
          >
            <BootstrapIcon
              name={notification.tone === "success" ? "check" : "exclamation-triangle"}
              size={13}
              className={`mt-0.5 shrink-0 ${tone.icon}`}
            />
            <div className="min-w-0 flex-1">
              <p className={`text-[11px] font-medium leading-snug ${tone.accent}`}>
                {notification.title}
              </p>
              <p className="mt-0.5 whitespace-pre-wrap wrap-break-word text-[11px] leading-relaxed text-zinc-300/90">
                {notification.body}
              </p>
            </div>
            <button
              type="button"
              onClick={() => dismiss(notification.id)}
              aria-label={`Dismiss announcement: ${notification.title}`}
              className="shrink-0 cursor-pointer rounded p-1 text-zinc-400 transition-colors hover:bg-white/5 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70"
            >
              <BootstrapIcon name="x-lg" size={11} />
            </button>
          </div>
        );
      })}

      {hidden > 0 ? (
        <p className="pl-1 font-mono text-[10px] text-zinc-500">
          {hidden} more announcement{hidden === 1 ? "" : "s"} available.
        </p>
      ) : null}
    </div>
  );
}
