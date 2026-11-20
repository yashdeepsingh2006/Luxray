import Link from "next/link";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import styles from "./not-found-view.module.css";

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/70 focus-visible:ring-offset-2 focus-visible:ring-offset-[#050907]";

/**
 * Document title for the 404 surface. Shared so a route that renders this view
 * without a route-level `notFound()` — `/admin` for a non-administrator — does
 * not leave the tab titled after a page that is supposed to look absent.
 */
export const NOT_FOUND_TITLE = "404 — No route matched | Luxray";

const RESOLUTION_ROWS: readonly { label: string; value: string; tone?: "warn" }[] = [
  { label: "result", value: "no route matched" },
  { label: "status", value: "404 not found", tone: "warn" },
  { label: "effect", value: "none" },
];

/**
 * The 404 surface, shared by the root not-found boundary and by the admin
 * route for signed-in accounts that are not platform administrators.
 *
 * Kept free of server-only APIs so it renders in both a Server Component and
 * a Client Component.
 */
export function NotFoundView() {
  return (
    <main className="flex min-h-screen w-full flex-col bg-[#050907] text-[#f4f4f5] font-sans antialiased selection:bg-emerald-500/30 selection:text-white">
      <div
        className={`${styles.enter} mx-auto flex w-full max-w-5xl flex-1 flex-col px-6 md:px-8`}
      >
        <header className="flex items-center justify-between gap-4 border-b border-zinc-900 py-5">
          <div className="flex items-baseline gap-3">
            <span className="font-mono text-sm font-semibold tracking-[0.3em] text-white">
              LUXRAY
            </span>
            <span className="hidden font-mono text-[10px] uppercase tracking-[0.2em] text-zinc-400 sm:inline">
              Control plane
            </span>
          </div>
          <span className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.18em] text-amber-300/90">
            <span
              aria-hidden
              className="inline-block h-1.5 w-1.5 rounded-full bg-amber-400"
            />
            404 · unresolved route
          </span>
        </header>

        <div className="grid flex-1 items-center gap-14 py-16 lg:grid-cols-[minmax(0,1fr)_19rem] lg:gap-16 lg:py-20">
          <section className="max-w-2xl">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-zinc-400">
              Unresolved request
            </p>

            <h1 className="mt-5 text-[2.25rem] font-semibold leading-[1.08] tracking-tight text-white sm:text-5xl">
              There is nothing
              <br />
              at this address.
            </h1>

            <p className="mt-5 max-w-lg text-sm leading-relaxed text-zinc-400">
              Luxray serves the dashboard, a task, and an agent — nothing else.
              A stale bookmark, a hand-edited URL, or an id from another
              workspace ends here. No task state was changed.
            </p>

            <div className="mt-10 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center">
              <Link
                href="/"
                className={`inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-3 min-h-11 text-xs font-medium text-zinc-950 shadow-lg shadow-emerald-500/20 transition-all hover:-translate-y-px hover:bg-emerald-400 active:translate-y-0 ${FOCUS_RING}`}
              >
                <BootstrapIcon name="arrow-left" size={13} />
                Return to dashboard
              </Link>

              <Link
                href="/#agents"
                className={`group inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 min-h-11 text-xs font-mono text-zinc-400 transition-colors hover:text-white sm:justify-start ${FOCUS_RING}`}
              >
                <span className="relative after:absolute after:-bottom-1 after:left-0 after:h-px after:w-full after:origin-left after:scale-x-0 after:bg-zinc-400 after:transition-transform after:duration-200 group-hover:after:scale-x-100">
                  Open agent console
                </span>
                <BootstrapIcon
                  name="arrow-right"
                  size={12}
                  className="transition-transform group-hover:translate-x-0.5"
                />
              </Link>
            </div>
          </section>

          <aside>
            <div
              aria-hidden
              className="select-none font-mono text-[5.5rem] font-bold leading-none tracking-tighter text-zinc-500 sm:text-[7rem] lg:text-[8.5rem]"
            >
              404
            </div>

            <h2 className="mt-6 font-mono text-[10px] uppercase tracking-[0.22em] text-zinc-400">
              Resolution
            </h2>

            <dl className="mt-4 divide-y divide-zinc-900 border-y border-zinc-900">
              {RESOLUTION_ROWS.map((row) => (
                <div
                  key={row.label}
                  className="flex items-baseline justify-between gap-4 py-3"
                >
                  <dt className="font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                    {row.label}
                  </dt>
                  <dd
                    className={`font-mono text-xs ${
                      row.tone === "warn" ? "text-amber-300" : "text-zinc-200"
                    }`}
                  >
                    {row.value}
                  </dd>
                </div>
              ))}
            </dl>

            <p className="mt-4 text-[11px] leading-relaxed text-zinc-400">
              Task and agent URLs carry a workspace id and need an active
              session, so they are only reachable from the dashboard.
            </p>
          </aside>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-900 py-4">
          <p className="font-mono text-[10px] text-zinc-400">
            Luxray · deterministic crawl control
          </p>
          <p className="font-mono text-[10px] text-zinc-400">
            Nothing was inferred from this request.
          </p>
        </footer>
      </div>
    </main>
  );
}
