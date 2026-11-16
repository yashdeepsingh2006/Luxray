"use client";

import { useState } from "react";
import { CORE_ENGINES, type CoreEngine } from "@/utils/luxrayConstants";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";

interface EnginesSectionProps {
  selectedEngineId?: string;
  onSelectEngine?: (engine: CoreEngine) => void;
  onInspectEngine?: (engine: CoreEngine) => void;
}

export function EnginesSection({
  selectedEngineId,
  onSelectEngine,
  onInspectEngine,
}: EnginesSectionProps) {
  const [activeEngineId, setActiveEngineId] = useState(
    selectedEngineId || CORE_ENGINES[0].id
  );

  return (
    <section id="engines" className="py-24 px-6 sm:px-10 lg:px-16 max-w-7xl mx-auto w-full text-white">
      <div className="flex flex-col gap-12">
        {/* Section Heading */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-6 border-b border-white/10 pb-8">
          <div>
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-400" />
              <span className="text-xs uppercase tracking-widest font-mono text-emerald-400">
                Core Workspace Topology
              </span>
            </div>
            <h2 className="text-3xl sm:text-4xl md:text-5xl font-normal font-sans tracking-tight text-white mt-1">
              Modular Architectural Engines
            </h2>
          </div>
          <p className="text-sm text-zinc-400 max-w-md font-sans font-light leading-relaxed">
            Luxray executes as an autonomous pipeline of decoupled engines, transforming high-speed raw CDP socket packets into validated, typed API artifacts.
          </p>
        </div>

        {/* Engine Cards Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
          {CORE_ENGINES.map((engine) => {
            const isSelected = engine.id === activeEngineId;

            return (
              <div
                key={engine.id}
                onClick={() => {
                  setActiveEngineId(engine.id);
                  onSelectEngine?.(engine);
                }}
                className={`group rounded-3xl border transition-all duration-300 overflow-hidden flex flex-col justify-between bg-zinc-900/50 backdrop-blur-md cursor-pointer p-7 ${
                  isSelected
                    ? "border-emerald-400/60 ring-1 ring-emerald-400/40 shadow-2xl shadow-emerald-500/10"
                    : "border-white/10 hover:border-white/30"
                }`}
              >
                {/* Header: Badge & Package Name */}
                <div className="flex items-start justify-between gap-4">
                  <div className="flex flex-col">
                    <span className="text-[11px] uppercase tracking-wider font-mono text-emerald-400">
                      {engine.badge}
                    </span>
                    <h3 className="text-2xl font-normal text-white font-sans mt-0.5 group-hover:text-emerald-300 transition-colors">
                      {engine.name}
                    </h3>
                  </div>
                  <span className="text-xs font-mono px-3 py-1 rounded-full bg-black/60 border border-white/10 text-white/80 shrink-0">
                    {engine.package}
                  </span>
                </div>

                {/* Tagline & Description */}
                <div className="my-5 flex flex-col gap-2">
                  <p className="text-sm text-white/90 font-medium font-sans">
                    {engine.tagline}
                  </p>
                  <p className="text-xs text-zinc-400 font-sans leading-relaxed">
                    {engine.description}
                  </p>
                </div>

                {/* Specs Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 py-4 border-y border-white/10 my-2">
                  {engine.specs.map((spec) => (
                    <div key={spec.label} className="flex flex-col bg-white/5 rounded-xl p-2.5 text-center">
                      <span className="text-[10px] font-mono text-zinc-400 uppercase">
                        {spec.label}
                      </span>
                      <span className="text-xs font-mono font-semibold text-emerald-300 mt-0.5 truncate">
                        {spec.value}
                      </span>
                    </div>
                  ))}
                </div>

                {/* Capabilities List */}
                <div className="flex flex-col gap-2 mt-4">
                  <span className="text-[11px] font-mono uppercase text-white/50">
                    Engine Capabilities
                  </span>
                  <ul className="flex flex-col gap-1.5">
                    {engine.capabilities.map((cap) => (
                      <li key={cap} className="flex items-center gap-2 text-xs text-zinc-300 font-sans">
                        <BootstrapIcon name="check" size={14} className="text-emerald-400 shrink-0" />
                        <span>{cap}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Action Row */}
                <div className="mt-6 pt-4 border-t border-white/10 flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs text-emerald-400 font-mono">
                    <BootstrapIcon name="cpu" size={13} />
                    <span>Autonomous Daemon</span>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onInspectEngine?.(engine);
                    }}
                    className="px-4 py-2 rounded-xl bg-white/10 hover:bg-emerald-500/20 text-white hover:text-emerald-300 border border-white/15 hover:border-emerald-400/40 text-xs font-sans transition-all flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>Inspect Module</span>
                    <BootstrapIcon name="arrow-right" size={11} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
