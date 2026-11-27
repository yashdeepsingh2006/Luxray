"use client";

import { useEffect, useState } from "react";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import { DASHBOARD_API_URL } from "@/lib/api-url";

/** Public, unauthenticated route; a healthy API answers `200` here. */
const PROBE_PATH = "/v1/notifications/active";
const PROBE_TIMEOUT_MS = 8_000;
const RETRY_MS = 30_000;

/**
 * Site-wide notice for an API outage.
 *
 * The dashboard is served independently of the API, so visitors can still reach
 * the landing page and docs while the control plane is down. This banner makes
 * that state explicit instead of letting every data surface fail silently.
 *
 * It is deliberately not dismissible: the notice disappears on its own once the
 * API answers again, which is also the signal that the incident is over.
 */
export function ServiceStatusBanner() {
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;

    const probe = async () => {
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), PROBE_TIMEOUT_MS);

      try {
        const response = await fetch(`${DASHBOARD_API_URL}${PROBE_PATH}`, {
          cache: "no-store",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        if (!cancelled) setUnavailable(!response.ok);
      } catch {
        if (!cancelled) setUnavailable(true);
      } finally {
        clearTimeout(timeout);
        if (!cancelled) timer = setTimeout(probe, RETRY_MS);
      }
    };

    void probe();

    return () => {
      cancelled = true;
      controller?.abort();
      if (timer) clearTimeout(timer);
    };
  }, []);

  if (!unavailable) return null;

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="sticky top-0 z-[100] w-full border-b border-amber-400/30 bg-[#1a1206]/95 px-4 py-2.5 backdrop-blur-md"
    >
      <div className="mx-auto flex max-w-6xl items-start gap-3 sm:items-center">
        <BootstrapIcon
          name="exclamation-triangle"
          size={14}
          className="mt-0.5 shrink-0 text-amber-300 sm:mt-0"
        />
        <p className="text-[11px] leading-relaxed text-amber-100/90 sm:text-xs">
          <span className="font-semibold text-amber-200">Internal error.</span>{" "}
          The Luxray API is not responding. We&apos;re aware of the problem and
          working on a fix; some features may be unavailable until it is
          resolved.
        </p>
      </div>
    </div>
  );
}
