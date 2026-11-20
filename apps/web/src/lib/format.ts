/**
 * Small display formatters shared by the task views.
 *
 * Kept free of React so they can be unit-tested and reused outside components.
 */

/** Absolute timestamp with a stable, locale-readable shape. */
export function formatDateTime(timestamp: number | null | undefined): string {
  if (timestamp === null || timestamp === undefined) return "—";
  return new Date(timestamp).toLocaleString();
}

const UTC_DATE_TIME = new Intl.DateTimeFormat(undefined, {
  timeZone: "UTC",
  year: "numeric",
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZoneName: "short",
});

/**
 * Absolute timestamp in UTC.
 *
 * Used wherever the surrounding label says UTC (report ranges, day buckets):
 * the reader compares this against `YYYY-MM-DD` inputs, so rendering it in the
 * browser's timezone would shift the date by a day for most of the world.
 */
export function formatUtcDateTime(timestamp: number | null | undefined): string {
  if (timestamp === null || timestamp === undefined) return "—";
  return UTC_DATE_TIME.format(timestamp);
}

/** Short relative age, falling back to an absolute date after a week. */
export function formatRelativeTime(
  timestamp: number | null | undefined,
  now: number = Date.now(),
): string {
  if (timestamp === null || timestamp === undefined) return "—";

  const deltaSeconds = Math.round((now - timestamp) / 1000);
  if (deltaSeconds < 0) return formatDateTime(timestamp);
  if (deltaSeconds < 10) return "just now";
  if (deltaSeconds < 60) return `${deltaSeconds}s ago`;
  if (deltaSeconds < 3_600) return `${Math.floor(deltaSeconds / 60)}m ago`;
  if (deltaSeconds < 86_400) return `${Math.floor(deltaSeconds / 3_600)}h ago`;
  if (deltaSeconds < 604_800) return `${Math.floor(deltaSeconds / 86_400)}d ago`;
  return formatDateTime(timestamp);
}

/** Human duration: `840ms`, `3.4s`, `2m 14s`. */
export function formatDuration(durationMs: number | null | undefined): string {
  if (durationMs === null || durationMs === undefined) return "—";
  if (!Number.isFinite(durationMs) || durationMs < 0) return "—";

  if (durationMs < 1_000) return `${Math.round(durationMs)}ms`;

  const totalSeconds = durationMs / 1_000;
  if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;

  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.round(totalSeconds % 60);
  if (minutes < 60) return `${minutes}m ${seconds}s`;

  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

/** Counts are read at a glance, so use grouping separators. */
export function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return value.toLocaleString();
}

/** Byte sizes for download affordances: `640 B`, `12.4 KB`, `1.1 MB`. */
export function formatBytes(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (!Number.isFinite(value) || value < 0) return "—";
  if (value < 1_024) return `${Math.round(value)} B`;

  const units = ["KB", "MB", "GB"] as const;
  let scaled = value / 1_024;
  let unitIndex = 0;
  while (scaled >= 1_024 && unitIndex < units.length - 1) {
    scaled /= 1_024;
    unitIndex += 1;
  }

  return `${scaled.toFixed(scaled >= 100 ? 0 : 1)} ${units[unitIndex]}`;
}
