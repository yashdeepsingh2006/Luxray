import type { ReactNode } from "react";
import type { PlatformNotificationTone } from "@luxray/shared";
import { BootstrapIcon, type BootstrapIconName } from "@/components/common/BootstrapIcon";

/**
 * Presentation pieces shared by the platform administration panels.
 *
 * No data fetching happens here. The panels own their requests so each one can
 * state precisely what it is waiting for.
 */

export function AdminCard({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`rounded-2xl border border-zinc-800/80 bg-zinc-950/60 shadow-2xl shadow-black/30 backdrop-blur-md ${className}`}
    >
      {children}
    </section>
  );
}

export function AdminNotice({
  tone,
  children,
  onDismiss,
}: {
  tone: "error" | "success";
  children: ReactNode;
  onDismiss?: () => void;
}) {
  const palette =
    tone === "error"
      ? "border-rose-500/30 bg-rose-500/10 text-rose-200"
      : "border-emerald-500/30 bg-emerald-500/10 text-emerald-200";

  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-xs font-mono leading-relaxed ${palette}`}
    >
      <span>{children}</span>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss message"
          className="shrink-0 cursor-pointer rounded p-0.5 text-current opacity-70 transition-opacity hover:opacity-100"
        >
          <BootstrapIcon name="x-lg" size={11} />
        </button>
      ) : null}
    </div>
  );
}

export function AdminEmpty({
  icon = "layers",
  title,
  body,
  action,
}: {
  icon?: BootstrapIconName;
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="px-6 py-14 text-center">
      <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl border border-zinc-800 bg-zinc-900 text-zinc-500">
        <BootstrapIcon name={icon} size={20} />
      </div>
      <h3 className="text-sm font-medium text-zinc-300">{title}</h3>
      <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-zinc-500">{body}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function AdminLoading({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center gap-2 px-6 py-14 font-mono text-xs text-zinc-500">
      <BootstrapIcon name="arrow-counterclockwise" size={15} className="animate-spin" />
      <span>{label}</span>
    </div>
  );
}

export const TONE_STYLES: Record<
  PlatformNotificationTone,
  { readonly badge: string; readonly dot: string; readonly bar: string }
> = {
  info: {
    badge: "border-sky-400/30 bg-sky-400/10 text-sky-300",
    dot: "bg-sky-400",
    bar: "bg-sky-400/80",
  },
  success: {
    badge: "border-emerald-400/30 bg-emerald-400/10 text-emerald-300",
    dot: "bg-emerald-400",
    bar: "bg-emerald-400/80",
  },
  warning: {
    badge: "border-amber-400/30 bg-amber-400/10 text-amber-300",
    dot: "bg-amber-400",
    bar: "bg-amber-400/80",
  },
  critical: {
    badge: "border-rose-400/30 bg-rose-400/10 text-rose-300",
    dot: "bg-rose-400",
    bar: "bg-rose-400/80",
  },
};

export function ToneBadge({ tone }: { tone: PlatformNotificationTone }) {
  const style = TONE_STYLES[tone];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider ${style.badge}`}
    >
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${style.dot}`} />
      {tone}
    </span>
  );
}

export function AdminStat({
  label,
  value,
  hint,
  tone = "default",
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "default" | "good" | "bad" | "warn";
}) {
  const valueTone =
    tone === "good"
      ? "text-emerald-300"
      : tone === "bad"
        ? "text-rose-300"
        : tone === "warn"
          ? "text-amber-300"
          : "text-white";

  return (
    <div className="rounded-xl border border-zinc-800/70 bg-zinc-900/30 px-3.5 py-3">
      <dt className="font-mono text-[10px] uppercase tracking-[0.16em] text-zinc-500">{label}</dt>
      <dd className={`mt-1 font-mono text-lg leading-none tracking-tight ${valueTone}`}>{value}</dd>
      {hint ? <dd className="mt-1.5 text-[10px] leading-snug text-zinc-500">{hint}</dd> : null}
    </div>
  );
}

export function AdminSectionHeading({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 border-b border-zinc-800/80 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-emerald-400/80">
          {eyebrow}
        </p>
        <h2 className="mt-1 text-sm font-semibold tracking-tight text-white">{title}</h2>
        {description ? (
          <p className="mt-1 max-w-xl text-[11px] leading-relaxed text-zinc-500">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
