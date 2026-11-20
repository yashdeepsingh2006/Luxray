"use client";

import { useEffect, useId, useState } from "react";
import type { PlatformNotification, PlatformNotificationTone } from "@luxray/shared";
import { PLATFORM_NOTIFICATION_TONES } from "@luxray/shared";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import { formatDateTime } from "@/lib/format";
import {
  createAdminNotification,
  deleteAdminNotification,
  describeAdminError,
  listAdminNotifications,
  updateAdminNotification,
} from "@/services/admin";
import {
  AdminCard,
  AdminEmpty,
  AdminLoading,
  AdminNotice,
  AdminSectionHeading,
  TONE_STYLES,
  ToneBadge,
} from "./primitives";

interface AdminNotificationsPanelProps {
  readonly accessToken: string;
}

interface NotificationDraft {
  readonly title: string;
  readonly body: string;
  readonly tone: PlatformNotificationTone;
  readonly isActive: boolean;
  /** `datetime-local` value in the administrator's own timezone, or "". */
  readonly startsAt: string;
  readonly endsAt: string;
}

const EMPTY_DRAFT: NotificationDraft = {
  title: "",
  body: "",
  tone: "info",
  isActive: true,
  startsAt: "",
  endsAt: "",
};

/** Epoch milliseconds → the value a `datetime-local` input expects. */
function toLocalInputValue(timestamp: number | null): string {
  if (timestamp === null) return "";
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function fromLocalInputValue(value: string): number | null {
  if (!value) return null;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

function draftFrom(notification: PlatformNotification): NotificationDraft {
  return {
    title: notification.title,
    body: notification.body,
    tone: notification.tone,
    isActive: notification.isActive,
    startsAt: toLocalInputValue(notification.startsAt),
    endsAt: toLocalInputValue(notification.endsAt),
  };
}

function describeWindow(notification: PlatformNotification): string {
  if (notification.startsAt === null && notification.endsAt === null) return "Always visible";
  if (notification.startsAt === null) {
    return `Until ${formatDateTime(notification.endsAt)}`;
  }
  if (notification.endsAt === null) {
    return `From ${formatDateTime(notification.startsAt)}`;
  }
  return `${formatDateTime(notification.startsAt)} → ${formatDateTime(notification.endsAt)}`;
}

/**
 * Homepage announcements. A notification is shown on the homepage only while
 * it is active and inside its optional window.
 */
export function AdminNotificationsPanel({ accessToken }: AdminNotificationsPanelProps) {
  const fieldId = useId();
  const [notifications, setNotifications] = useState<readonly PlatformNotification[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<NotificationDraft>(EMPTY_DRAFT);
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    listAdminNotifications({ accessToken, signal: controller.signal })
      .then((data) => {
        if (cancelled) return;
        setNotifications(data.notifications);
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
  }, [accessToken, reloadToken]);

  const retry = () => {
    setIsLoading(true);
    setError(null);
    setReloadToken((token) => token + 1);
  };

  const openCreate = () => {
    setEditingId(null);
    setDraft(EMPTY_DRAFT);
    setFormError(null);
    setIsEditorOpen(true);
  };

  const openEdit = (notification: PlatformNotification) => {
    setEditingId(notification.id);
    setDraft(draftFrom(notification));
    setFormError(null);
    setIsEditorOpen(true);
  };

  const closeEditor = () => {
    if (isSaving) return;
    setIsEditorOpen(false);
    setEditingId(null);
    setFormError(null);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError(null);

    const startsAt = fromLocalInputValue(draft.startsAt);
    const endsAt = fromLocalInputValue(draft.endsAt);

    if (draft.startsAt && startsAt === null) {
      setFormError("The start time is not a valid date.");
      return;
    }
    if (draft.endsAt && endsAt === null) {
      setFormError("The end time is not a valid date.");
      return;
    }
    if (startsAt !== null && endsAt !== null && startsAt >= endsAt) {
      setFormError("The start time must be before the end time.");
      return;
    }

    const payload = {
      title: draft.title,
      body: draft.body,
      tone: draft.tone,
      isActive: draft.isActive,
      startsAt,
      endsAt,
    };

    setIsSaving(true);
    try {
      if (editingId) {
        const result = await updateAdminNotification({ accessToken }, editingId, payload);
        setNotifications((current) =>
          current.map((entry) =>
            entry.id === result.notification.id ? result.notification : entry,
          ),
        );
      } else {
        const result = await createAdminNotification({ accessToken }, payload);
        setNotifications((current) => [result.notification, ...current]);
      }
      setIsEditorOpen(false);
      setEditingId(null);
    } catch (err) {
      setFormError(describeAdminError(err));
    } finally {
      setIsSaving(false);
    }
  };

  const toggleActive = async (notification: PlatformNotification) => {
    setBusyId(notification.id);
    setActionError(null);
    try {
      const result = await updateAdminNotification({ accessToken }, notification.id, {
        isActive: !notification.isActive,
      });
      setNotifications((current) =>
        current.map((entry) => (entry.id === result.notification.id ? result.notification : entry)),
      );
    } catch (err) {
      setActionError(describeAdminError(err));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (notification: PlatformNotification) => {
    setBusyId(notification.id);
    setActionError(null);
    try {
      await deleteAdminNotification({ accessToken }, notification.id);
      setNotifications((current) => current.filter((entry) => entry.id !== notification.id));
      setConfirmingDeleteId(null);
    } catch (err) {
      setActionError(describeAdminError(err));
    } finally {
      setBusyId(null);
    }
  };

  const hasNotifications = notifications.length > 0;

  return (
    <div className="space-y-4">
      <AdminCard>
        <AdminSectionHeading
          eyebrow="Homepage"
          title="Banner notifications"
          description="Active announcements inside their window appear above the dashboard content. Paused and expired notifications are kept here."
          actions={
            <button
              type="button"
              onClick={isEditorOpen ? closeEditor : openCreate}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-[11px] font-medium text-zinc-950 transition-colors hover:bg-emerald-400"
            >
              <BootstrapIcon name={isEditorOpen ? "x-lg" : "pencil"} size={11} />
              {isEditorOpen ? "Close editor" : "New notification"}
            </button>
          }
        />

        {isEditorOpen ? (
          <form onSubmit={submit} className="space-y-4 border-b border-zinc-800/80 px-5 py-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label
                  htmlFor={`${fieldId}-title`}
                  className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-zinc-500"
                >
                  Title
                </label>
                <input
                  id={`${fieldId}-title`}
                  type="text"
                  required
                  maxLength={120}
                  value={draft.title}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, title: event.target.value }))
                  }
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950/80 px-3 py-2 text-xs text-zinc-100 focus:border-emerald-500/60 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
                  placeholder="Scheduled maintenance"
                />
              </div>

              <div className="sm:col-span-2">
                <label
                  htmlFor={`${fieldId}-body`}
                  className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-zinc-500"
                >
                  Message
                </label>
                <textarea
                  id={`${fieldId}-body`}
                  required
                  maxLength={2000}
                  rows={3}
                  value={draft.body}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, body: event.target.value }))
                  }
                  className="w-full resize-y rounded-xl border border-zinc-800 bg-zinc-950/80 px-3 py-2 text-xs leading-relaxed text-zinc-100 focus:border-emerald-500/60 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
                  placeholder="The control plane restarts at 22:00 UTC. Running tasks resume automatically."
                />
              </div>

              <fieldset className="sm:col-span-2">
                <legend className="mb-1 font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                  Tone
                </legend>
                <div className="flex flex-wrap gap-1.5">
                  {PLATFORM_NOTIFICATION_TONES.map((tone) => {
                    const selected = draft.tone === tone;
                    return (
                      <button
                        key={tone}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setDraft((current) => ({ ...current, tone }))}
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-wider transition-colors ${
                          selected
                            ? TONE_STYLES[tone].badge
                            : "border-zinc-800 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300"
                        }`}
                      >
                        <span
                          aria-hidden
                          className={`h-1.5 w-1.5 rounded-full ${TONE_STYLES[tone].dot} ${
                            selected ? "" : "opacity-50"
                          }`}
                        />
                        {tone}
                      </button>
                    );
                  })}
                </div>
              </fieldset>

              <div>
                <label
                  htmlFor={`${fieldId}-starts`}
                  className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-zinc-500"
                >
                  Starts <span className="normal-case text-zinc-600">(optional)</span>
                </label>
                <input
                  id={`${fieldId}-starts`}
                  type="datetime-local"
                  value={draft.startsAt}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, startsAt: event.target.value }))
                  }
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950/80 px-3 py-2 font-mono text-[11px] text-zinc-200 focus:border-emerald-500/60 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
                />
              </div>

              <div>
                <label
                  htmlFor={`${fieldId}-ends`}
                  className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-zinc-500"
                >
                  Ends <span className="normal-case text-zinc-600">(optional)</span>
                </label>
                <input
                  id={`${fieldId}-ends`}
                  type="datetime-local"
                  value={draft.endsAt}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, endsAt: event.target.value }))
                  }
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950/80 px-3 py-2 font-mono text-[11px] text-zinc-200 focus:border-emerald-500/60 focus:outline-none focus:ring-1 focus:ring-emerald-500/40"
                />
              </div>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-zinc-400">
              <input
                type="checkbox"
                checked={draft.isActive}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, isActive: event.target.checked }))
                }
                className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 accent-emerald-500"
              />
              Active — show on the homepage while inside the window
            </label>

            {formError ? <AdminNotice tone="error">{formError}</AdminNotice> : null}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={closeEditor}
                disabled={isSaving}
                className="cursor-pointer rounded-lg px-3 py-1.5 text-[11px] text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="cursor-pointer rounded-lg bg-emerald-500 px-3 py-1.5 text-[11px] font-medium text-zinc-950 transition-colors hover:bg-emerald-400 disabled:cursor-wait disabled:opacity-60"
              >
                {isSaving ? "Saving…" : editingId ? "Save changes" : "Publish"}
              </button>
            </div>
            <p className="text-right font-mono text-[10px] text-zinc-600">
              Times use this browser&apos;s timezone; the API stores epoch milliseconds.
            </p>
          </form>
        ) : null}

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

        {isLoading && !hasNotifications ? (
          <AdminLoading label="Loading notifications…" />
        ) : !hasNotifications ? (
          error ? null : (
            <AdminEmpty
              icon="activity"
              title="No notifications"
              body="Publish an announcement to show a banner above the dashboard. Nothing is displayed while this list is empty."
              action={
                <button
                  type="button"
                  onClick={openCreate}
                  className="cursor-pointer rounded-lg border border-zinc-800 px-3 py-1.5 text-[11px] text-zinc-300 hover:bg-zinc-900"
                >
                  Write the first one
                </button>
              }
            />
          )
        ) : (
          <ul
            aria-busy={isLoading}
            className={`divide-y divide-zinc-900 transition-opacity ${isLoading ? "opacity-60" : ""}`}
          >
            {notifications.map((notification) => {
              const isBusy = busyId === notification.id;
              const isConfirmingDelete = confirmingDeleteId === notification.id;

              return (
                <li key={notification.id} className="px-5 py-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <ToneBadge tone={notification.tone} />
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider ${
                        notification.isActive
                          ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                          : "border-zinc-700 bg-zinc-900 text-zinc-500"
                      }`}
                    >
                      {notification.isActive ? "Active" : "Paused"}
                    </span>
                    <h3 className="min-w-0 break-words text-xs font-medium text-zinc-100">
                      {notification.title}
                    </h3>
                  </div>

                  <p className="mt-1.5 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-zinc-400">
                    {notification.body}
                  </p>

                  <p className="mt-2 font-mono text-[10px] text-zinc-600">
                    {describeWindow(notification)} · updated {formatDateTime(notification.updatedAt)}
                  </p>

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={notification.isActive}
                      onClick={() => void toggleActive(notification)}
                      disabled={isBusy}
                      className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-2 py-1 font-mono text-[10px] transition-colors disabled:cursor-wait disabled:opacity-60 ${
                        notification.isActive
                          ? "border-emerald-400/30 text-emerald-300 hover:bg-emerald-400/10"
                          : "border-zinc-800 text-zinc-500 hover:bg-zinc-900"
                      }`}
                    >
                      <span
                        aria-hidden
                        className={`relative h-3 w-6 rounded-full transition-colors ${
                          notification.isActive ? "bg-emerald-400/70" : "bg-zinc-700"
                        }`}
                      >
                        <span
                          className={`absolute top-0.5 h-2 w-2 rounded-full bg-zinc-950 transition-all ${
                            notification.isActive ? "left-3" : "left-0.5"
                          }`}
                        />
                      </span>
                      {isBusy ? "Saving…" : notification.isActive ? "Shown" : "Hidden"}
                    </button>

                    <button
                      type="button"
                      onClick={() => openEdit(notification)}
                      disabled={isBusy}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-800 px-2 py-1 text-[10px] text-zinc-300 transition-colors hover:bg-zinc-900 disabled:opacity-50"
                    >
                      <BootstrapIcon name="pencil" size={10} />
                      Edit
                    </button>

                    {isConfirmingDelete ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setConfirmingDeleteId(null)}
                          className="cursor-pointer rounded-lg px-2 py-1 text-[10px] text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => void remove(notification)}
                          disabled={isBusy}
                          className="cursor-pointer rounded-lg bg-rose-500 px-2 py-1 text-[10px] font-medium text-white hover:bg-rose-400 disabled:cursor-wait disabled:opacity-60"
                        >
                          {isBusy ? "Deleting…" : "Confirm delete"}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setActionError(null);
                          setConfirmingDeleteId(notification.id);
                        }}
                        disabled={isBusy}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-rose-400/25 px-2 py-1 text-[10px] text-rose-300 transition-colors hover:bg-rose-400/10 disabled:opacity-50"
                      >
                        <BootstrapIcon name="trash" size={10} />
                        Delete
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </AdminCard>
    </div>
  );
}
