import type { Metadata } from "next";

/**
 * The console is a client-side surface: whether it exists for a given visitor
 * is only known after `GET /v1/auth/me`. The layout therefore carries no
 * title — a route title would either advertise the console to every caller or,
 * once corrected for a non-administrator, be re-applied by Next's metadata
 * pass. The root title is neutral for both outcomes.
 */
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function AdminLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
