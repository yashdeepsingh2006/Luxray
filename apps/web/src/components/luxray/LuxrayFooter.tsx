import Link from "next/link";

export function LuxrayFooter() {
  const currentYear = new Date().getFullYear();

  return (
    <footer id="architecture" className="w-full border-t border-white/10 bg-[#050907] text-zinc-400 py-16 px-6 sm:px-10 lg:px-16">
      <div className="max-w-7xl mx-auto flex flex-col gap-12">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-10">
          {/* Brand (Typography only - logo removed) */}
          <div className="md:col-span-2 flex flex-col gap-4">
            <div className="flex items-center gap-2">
              <span className="text-white font-semibold text-lg tracking-tight font-sans">
                Luxray
              </span>
              <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                OpenAPI 3.1
              </span>
            </div>
            <p className="text-xs text-zinc-400 max-w-sm leading-relaxed font-sans font-light">
              Autonomous developer-focused API intelligence and reverse-engineering platform designed to transform browser network traffic into structured API specifications.
            </p>
            <div className="text-xs text-zinc-500 font-mono mt-2">
              Repository: pnpm monorepo &bull; Node.js 22+ &bull; Playwright + CDP
            </div>
          </div>

          {/* Core Packages */}
          <div className="flex flex-col gap-3 font-sans text-xs">
            <span className="text-white font-medium uppercase tracking-wider text-[11px] font-mono">
              Core Packages
            </span>
            <ul className="space-y-2 text-zinc-400 font-mono text-[11px]">
              <li className="hover:text-emerald-400 transition-colors cursor-pointer">
                @luxray/capture-worker
              </li>
              <li className="hover:text-emerald-400 transition-colors cursor-pointer">
                @luxray/normalization
              </li>
              <li className="hover:text-emerald-400 transition-colors cursor-pointer">
                @luxray/schema-inference
              </li>
              <li className="hover:text-emerald-400 transition-colors cursor-pointer">
                @luxray/openapi-generator
              </li>
              <li className="hover:text-emerald-400 transition-colors cursor-pointer">
                @luxray/shared
              </li>
            </ul>
          </div>

          {/* Documentation & Standards */}
          <div className="flex flex-col gap-3 font-sans text-xs">
            <span className="text-white font-medium uppercase tracking-wider text-[11px] font-mono">
              Standards
            </span>
            <ul className="space-y-2 text-zinc-400 text-xs">
              <li className="hover:text-emerald-400 transition-colors cursor-pointer">
                Chrome DevTools Protocol (CDP)
              </li>
              <li className="hover:text-emerald-400 transition-colors cursor-pointer">
                JSON Schema Draft 2020-12
              </li>
              <li className="hover:text-emerald-400 transition-colors cursor-pointer">
                OpenAPI Specification 3.1.0
              </li>
              <li className="hover:text-emerald-400 transition-colors cursor-pointer">
                RFC 3339 Timestamp Formatting
              </li>
            </ul>
          </div>
        </div>

        {/* Bottom Copyright */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-8 border-t border-white/10 text-xs text-zinc-500 font-sans">
          <span>
            &copy; {currentYear} Luxray API Intelligence. All rights reserved.
          </span>
          <div className="flex items-center gap-6">
            <Link href="/" className="hover:text-white transition-colors">
              Privacy Policy
            </Link>
            <Link href="/" className="hover:text-white transition-colors">
              Terms of Service
            </Link>
            <Link href="/docs" className="hover:text-emerald-400 transition-colors">
              Documentation
            </Link>
          </div>
        </div>
      </div>
    </footer>
  );
}
