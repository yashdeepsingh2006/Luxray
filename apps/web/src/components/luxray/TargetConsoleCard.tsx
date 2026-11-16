"use client";

import { useState } from "react";
import { API_TARGETS, type ApiTarget } from "@/utils/luxrayConstants";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";

interface TargetConsoleCardProps {
  target: ApiTarget;
  onTargetChange: (target: ApiTarget) => void;
  onInspectClick: () => void;
}

export function TargetConsoleCard({
  target,
  onTargetChange,
  onInspectClick,
}: TargetConsoleCardProps) {
  const [isSwitchingTarget, setIsSwitchingTarget] = useState(false);

  return (
    <div className="w-full max-w-[340px] sm:max-w-[380px] rounded-3xl border border-white/15 bg-zinc-950/65 backdrop-blur-2xl p-6 sm:p-7 shadow-[0_20px_50px_rgba(0,0,0,0.8)] text-white flex flex-col gap-5 z-20 pointer-events-auto transition-all duration-300 hover:border-emerald-500/30">
      {/* Header: Series & Target Title */}
      <div className="flex items-start justify-between">
        <div className="flex flex-col">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <span className="text-[11px] uppercase text-emerald-400 font-mono tracking-widest">
              {target.series}
            </span>
          </div>
          <h2 className="text-xl sm:text-2xl font-normal text-white font-sans tracking-tight mt-1">
            {target.name}
          </h2>
        </div>

        <button
          type="button"
          onClick={() => setIsSwitchingTarget(!isSwitchingTarget)}
          aria-label="Switch target API"
          className="w-8 h-8 rounded-full bg-white/10 hover:bg-emerald-500/20 border border-white/10 hover:border-emerald-400/40 flex items-center justify-center text-white/70 hover:text-emerald-300 transition-colors cursor-pointer"
        >
          <BootstrapIcon name="arrow-counterclockwise" size={13} />
        </button>
      </div>

      {/* Target Selector Dropdown / Popover */}
      {isSwitchingTarget && (
        <div className="p-3 rounded-2xl bg-black/90 border border-emerald-500/30 flex flex-col gap-2 text-xs animate-in fade-in zoom-in-95 duration-150">
          <span className="text-[11px] text-white/60 font-mono uppercase tracking-wider">
            Select Active Target Session
          </span>
          <div className="flex flex-col gap-1.5">
            {API_TARGETS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onTargetChange(item);
                  setIsSwitchingTarget(false);
                }}
                className={`flex items-center justify-between p-2 rounded-xl text-left font-sans cursor-pointer transition-all ${
                  target.id === item.id
                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                    : "hover:bg-white/10 text-white/80"
                }`}
              >
                <div className="flex flex-col">
                  <span className="font-medium text-xs text-white">{item.name}</span>
                  <span className="text-[10px] text-white/50 font-mono">{item.baseUrl}</span>
                </div>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-white/10 text-white/70">
                  {item.endpointsCaptured} eps
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Live Stream Configuration & Telemetry Row */}
      <div className="flex flex-col gap-2.5">
        <div className="grid grid-cols-2 gap-2.5">
          {/* Target Base URL card */}
          <div className="p-2.5 rounded-xl bg-white/5 border border-white/10 flex flex-col">
            <span className="text-[10px] font-mono text-white/50 uppercase tracking-wider">
              Host Gateway
            </span>
            <span className="text-xs font-mono text-white/90 truncate mt-0.5">
              {target.baseUrl.replace("https://", "")}
            </span>
          </div>

          {/* Capture Buffer */}
          <div className="p-2.5 rounded-xl bg-white/5 border border-white/10 flex flex-col">
            <span className="text-[10px] font-mono text-white/50 uppercase tracking-wider">
              CDP Ring Buffer
            </span>
            <span className="text-xs font-mono text-emerald-400 mt-0.5">
              2MB / Bound Safe
            </span>
          </div>
        </div>

        {/* Live Metrics Row */}
        <div className="p-3.5 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-between text-xs font-sans">
          <div className="flex flex-col">
            <span className="text-[10px] text-white/50 font-mono uppercase">Captured Endpoints</span>
            <span className="text-base font-bold font-mono text-white mt-0.5">
              {target.endpointsCaptured} <span className="text-xs text-emerald-400 font-normal">Active</span>
            </span>
          </div>

          <div className="h-8 w-[1px] bg-white/10" />

          <div className="flex flex-col">
            <span className="text-[10px] text-white/50 font-mono uppercase">Avg Roundtrip</span>
            <span className="text-base font-bold font-mono text-white mt-0.5">
              {target.avgLatencyMs} <span className="text-xs text-white/50 font-normal">ms</span>
            </span>
          </div>

          <div className="h-8 w-[1px] bg-white/10" />

          <div className="flex flex-col">
            <span className="text-[10px] text-white/50 font-mono uppercase">Confidence</span>
            <span className="text-base font-bold font-mono text-emerald-400 mt-0.5">
              {target.schemaConfidence}%
            </span>
          </div>
        </div>
      </div>

      {/* Target Description */}
      <p className="text-xs text-white/70 font-sans leading-relaxed line-clamp-2">
        {target.tagline}
      </p>

      {/* CTA Button */}
      <button
        type="button"
        onClick={onInspectClick}
        className="w-full py-3.5 px-6 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-sans font-semibold text-sm transition-all duration-200 flex items-center justify-center gap-2 shadow-[0_0_25px_rgba(97,220,163,0.35)] hover:shadow-[0_0_35px_rgba(97,220,163,0.55)] cursor-pointer group"
      >
        <span>Inspect & Export OpenAPI Spec</span>
        <BootstrapIcon
          name="arrow-right"
          size={14}
          className="transition-transform duration-200 group-hover:translate-x-1 text-zinc-950"
        />
      </button>
    </div>
  );
}
