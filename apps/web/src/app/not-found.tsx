import type { Metadata } from "next";
import { NOT_FOUND_TITLE, NotFoundView } from "@/components/common/NotFoundView";

export const metadata: Metadata = {
  title: NOT_FOUND_TITLE,
  description:
    "Luxray serves the dashboard, a task, and an agent. Any other path is unresolved.",
};

/**
 * Root not-found boundary.
 *
 * Covers both `notFound()` thrown by a route and any URL that matches no route.
 * Kept a Server Component on purpose: Next.js ships this file with every route,
 * so the only client-side code here is the shared `<NotFoundView>`.
 */
export default function NotFound() {
  return <NotFoundView />;
}
