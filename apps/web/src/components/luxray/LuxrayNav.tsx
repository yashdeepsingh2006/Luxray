"use client";

import Link from "next/link";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import { useDashboardSession } from "@/lib/dashboard-session";

interface LuxrayNavProps {
  onStartCapture: () => void;
}

export function LuxrayNav({ onStartCapture }: LuxrayNavProps) {
  const { session } = useDashboardSession();
  const isAdmin = session?.user.isAdmin === true;

  const navLinks = [
    { label: "Core Engines", href: "#engines" },
    { label: "Agents", href: "#agents" },
    { label: "Target APIs", href: "#targets" },
    { label: "Workflows", href: "#workflows" },
    { label: "Architecture", href: "#architecture" },
  ];

  return (
    <nav
      className="w-full flex items-center justify-between py-6 px-6 sm:px-10 lg:px-12 z-20"
      aria-label="Luxray Navigation"
    >
      {/* Brand (Typography only - logo removed) */}
      <Link
        href="/"
        className="flex items-center gap-2.5 group focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 rounded-lg py-1 px-1.5"
      >
        <span className="text-white font-semibold text-xl tracking-tight font-sans group-hover:text-emerald-300 transition-colors">
          Luxray
        </span>
        <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-400/25 tracking-wider">
          v1.0
        </span>
      </Link>

      {/* Center Nav Links */}
      <div className="hidden md:flex items-center gap-8 text-sm font-sans text-white/80">
        {navLinks.map((link) => (
          <a
            key={link.label}
            href={link.href}
            className="hover:text-emerald-400 transition-colors py-1 focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400 rounded"
          >
            {link.label}
          </a>
        ))}
      </div>

      {/* CTA Button */}
      <div className="flex items-center gap-3">
        {isAdmin ? (
          <Link
            href="/admin"
            className="flex items-center gap-2 px-3.5 py-2 rounded-full bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-400/30 text-emerald-300 hover:text-white text-xs font-mono transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <BootstrapIcon name="shield-check" size={14} />
            <span>Admin</span>
          </Link>
        ) : null}
        <a
          href="https://github.com"
          target="_blank"
          rel="noopener noreferrer"
          className="hidden sm:flex items-center gap-2 px-3.5 py-2 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 text-white/80 hover:text-white text-xs font-mono transition-all"
        >
          <BootstrapIcon name="github" size={14} />
          <span>GitHub</span>
        </a>
        <button
          type="button"
          onClick={onStartCapture}
          className="px-4 sm:px-5 py-2 sm:py-2.5 rounded-full bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-300 hover:text-white text-xs sm:text-sm font-sans font-medium transition-all shadow-[0_0_20px_rgba(97,220,163,0.2)] hover:shadow-[0_0_25px_rgba(97,220,163,0.4)] cursor-pointer"
        >
          Start Capture
        </button>
      </div>
    </nav>
  );
}
