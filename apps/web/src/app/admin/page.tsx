"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AdminConsole } from "@/components/admin";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import { NotFoundView } from "@/components/common/NotFoundView";
import { useDashboardSession } from "@/lib/dashboard-session";

/**
 * `/admin` is not a separate security boundary: the API answers 404 to every
 * administrative route for a non-administrator. This page only decides what to
 * draw, and an account that is not a platform administrator sees the same 404
 * page as an unknown URL.
 */
export default function AdminPage() {
  const router = useRouter();
  const { session, isHydrated, isSessionVerified, signOut } = useDashboardSession();
  const [isLeaving, setIsLeaving] = useState(false);

  const isResolved = isHydrated && isSessionVerified;
  const isAdmin = session?.user.isAdmin === true;

  if (!isResolved) {
    return <AdminBootScreen />;
  }

  if (isLeaving) {
    return <AdminBootScreen label="Signing out…" />;
  }

  if (!isAdmin) {
    return <NotFoundView />;
  }

  const handleSignOut = () => {
    setIsLeaving(true);
    signOut();
    router.replace("/");
  };

  return <AdminConsole session={session} onSignOut={handleSignOut} />;
}

/**
 * Shown while the stored token is checked against `GET /v1/auth/me`. Without
 * this step an administrator would see the 404 page for one frame.
 */
function AdminBootScreen({ label = "Verifying administrator session…" }: { label?: string }) {
  return (
    <main className="flex min-h-screen w-full flex-col bg-[#050907] font-sans text-[#f4f4f5] antialiased">
      <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-6">
        <header className="flex items-center justify-between gap-4 border-b border-zinc-900 py-5">
          <span className="font-mono text-sm font-semibold tracking-[0.3em] text-white">
            LUXRAY
          </span>
          <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-zinc-500">
            Platform administration
          </span>
        </header>

        <div
          role="status"
          aria-live="polite"
          className="flex flex-1 flex-col items-start justify-center gap-3"
        >
          <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-zinc-500">
            Credential check
          </p>
          <p className="flex items-center gap-2.5 font-mono text-sm text-zinc-300">
            <BootstrapIcon
              name="arrow-counterclockwise"
              size={14}
              className="animate-spin text-emerald-400"
            />
            {label}
          </p>
        </div>
      </div>
    </main>
  );
}
