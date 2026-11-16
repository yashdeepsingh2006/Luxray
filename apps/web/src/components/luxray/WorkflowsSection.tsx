"use client";

import { USE_CASES } from "@/utils/luxrayConstants";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";

export function WorkflowsSection() {
  return (
    <section id="workflows" className="py-20 px-6 sm:px-10 lg:px-16 max-w-7xl mx-auto w-full text-white">
      <div className="rounded-3xl border border-white/10 bg-zinc-900/40 backdrop-blur-xl p-8 sm:p-12 lg:p-16 flex flex-col gap-12">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-6 border-b border-white/10 pb-6">
          <div>
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-400" />
              <span className="text-xs uppercase tracking-widest font-mono text-emerald-400">
                Production Workflows
              </span>
            </div>
            <h2 className="text-3xl sm:text-4xl font-normal font-sans tracking-tight text-white mt-1">
              End-to-End API Intelligence
            </h2>
          </div>
          <p className="text-xs sm:text-sm text-zinc-400 max-w-sm font-sans font-light">
            Engineered for developers, QA engineers, security auditors, and API architects requiring absolute contract fidelity.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {USE_CASES.map((useCase) => (
            <div
              key={useCase.id}
              className="p-7 rounded-2xl border border-white/10 bg-black/50 flex flex-col justify-between gap-6 hover:border-emerald-400/40 transition-all hover:shadow-[0_10px_30px_rgba(97,220,163,0.08)]"
            >
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg bg-emerald-500/15 border border-emerald-400/30 flex items-center justify-center text-emerald-400">
                      <BootstrapIcon name={useCase.icon} size={14} />
                    </div>
                    <span className="text-emerald-400 font-mono uppercase tracking-wider text-[11px]">
                      {useCase.badge}
                    </span>
                  </div>
                </div>

                <h3 className="text-xl font-normal text-white font-sans mt-2">
                  {useCase.title}
                </h3>
                <p className="text-xs font-mono text-emerald-300/80">
                  {useCase.headline}
                </p>
                <p className="text-xs text-zinc-400 leading-relaxed font-sans mt-1">
                  {useCase.description}
                </p>

                {/* Highlights */}
                <div className="mt-3 flex flex-col gap-2 pt-3 border-t border-white/10">
                  {useCase.highlights.map((hl) => (
                    <div key={hl} className="flex items-start gap-2 text-[11px] text-zinc-300 font-sans">
                      <BootstrapIcon name="check" size={12} className="text-emerald-400 mt-0.5 shrink-0" />
                      <span>{hl}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between text-xs text-zinc-400 pt-3 border-t border-white/10 font-sans">
                <span className="font-mono text-[11px] text-emerald-400">CDP Pipeline Ready</span>
                <span className="text-white/80 flex items-center gap-1.5 group cursor-pointer hover:text-emerald-300 transition-colors">
                  <span>View Guide</span>
                  <BootstrapIcon name="arrow-right" size={12} />
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
