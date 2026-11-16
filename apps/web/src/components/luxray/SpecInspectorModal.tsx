"use client";

import { useState } from "react";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import type { ApiTarget } from "@/utils/luxrayConstants";

interface SpecInspectorModalProps {
  isOpen: boolean;
  onClose: () => void;
  target: ApiTarget;
  onConfirm: () => void;
}

export function SpecInspectorModal({
  isOpen,
  onClose,
  target,
  onConfirm,
}: SpecInspectorModalProps) {
  const [activeTab, setActiveTab] = useState<"endpoints" | "schema" | "export">("endpoints");
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const handleCopySchema = () => {
    navigator.clipboard?.writeText(target.schemaSnippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-black/80 backdrop-blur-md animate-in fade-in duration-200"
    >
      <div
        className="relative w-full max-w-2xl rounded-3xl border border-emerald-500/30 bg-zinc-950 p-6 sm:p-8 shadow-[0_25px_60px_rgba(0,0,0,0.9)] text-white flex flex-col gap-6 animate-in zoom-in-95 duration-200 max-h-[90vh] overflow-y-auto"
      >
        {/* Header */}
        <div className="flex items-start justify-between border-b border-white/10 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span className="text-[11px] uppercase font-mono tracking-wider text-emerald-400">
                OpenAPI 3.1 Spec Inspector
              </span>
            </div>
            <h3 id="modal-title" className="text-2xl font-normal font-sans text-white mt-1">
              {target.name}
            </h3>
            <span className="text-xs text-zinc-400 font-mono">{target.baseUrl}</span>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 border border-white/10 flex items-center justify-center text-white/80 hover:text-white transition-colors cursor-pointer"
          >
            <BootstrapIcon name="x-lg" size={12} />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center gap-2 border-b border-white/10 pb-2">
          <button
            type="button"
            onClick={() => setActiveTab("endpoints")}
            className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-all cursor-pointer ${
              activeTab === "endpoints"
                ? "bg-emerald-500/20 text-emerald-300 border border-emerald-400/40"
                : "text-zinc-400 hover:text-white"
            }`}
          >
            Endpoints ({target.sampleEndpoints.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("schema")}
            className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-all cursor-pointer ${
              activeTab === "schema"
                ? "bg-emerald-500/20 text-emerald-300 border border-emerald-400/40"
                : "text-zinc-400 hover:text-white"
            }`}
          >
            Synthesized JSON Schema
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("export")}
            className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-all cursor-pointer ${
              activeTab === "export"
                ? "bg-emerald-500/20 text-emerald-300 border border-emerald-400/40"
                : "text-zinc-400 hover:text-white"
            }`}
          >
            Export Spec
          </button>
        </div>

        {/* Tab 1: Endpoints */}
        {activeTab === "endpoints" && (
          <div className="flex flex-col gap-2">
            <span className="text-xs font-mono text-zinc-400">
              Normalized Dynamic Endpoints (Clustered & Parameterized)
            </span>
            <div className="flex flex-col gap-2">
              {target.sampleEndpoints.map((ep, idx) => (
                <div
                  key={`${ep.method}-${ep.path}-${idx}`}
                  className="flex items-center justify-between p-3 rounded-xl bg-white/5 border border-white/10 font-mono text-xs"
                >
                  <div className="flex items-center gap-3">
                    <span
                      className={`px-2 py-0.5 rounded font-bold text-[10px] ${
                        ep.method === "GET"
                          ? "bg-blue-500/20 text-blue-400 border border-blue-400/30"
                          : ep.method === "POST"
                          ? "bg-emerald-500/20 text-emerald-400 border border-emerald-400/30"
                          : ep.method === "PUT"
                          ? "bg-amber-500/20 text-amber-400 border border-amber-400/30"
                          : "bg-red-500/20 text-red-400 border border-red-400/30"
                      }`}
                    >
                      {ep.method}
                    </span>
                    <span className="text-white/90">{ep.path}</span>
                  </div>
                  <div className="flex items-center gap-3 text-zinc-400 text-[11px]">
                    <span className="text-emerald-400">{ep.status} OK</span>
                    <span>{ep.latencyMs}ms</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Tab 2: Synthesized Schema */}
        {activeTab === "schema" && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-mono text-zinc-400">
                JSON Schema Draft 2020-12 (Inferred across multi-observations)
              </span>
              <button
                type="button"
                onClick={handleCopySchema}
                className="px-2.5 py-1 rounded bg-white/10 hover:bg-white/20 text-xs font-mono text-white/80 flex items-center gap-1.5 cursor-pointer"
              >
                <BootstrapIcon name={copied ? "check" : "clipboard"} size={12} />
                <span>{copied ? "Copied" : "Copy"}</span>
              </button>
            </div>
            <pre className="p-4 rounded-xl bg-black/80 border border-white/10 font-mono text-[11px] text-emerald-300 overflow-x-auto leading-relaxed">
              <code>{target.schemaSnippet}</code>
            </pre>
          </div>
        )}

        {/* Tab 3: Export */}
        {activeTab === "export" && (
          <div className="flex flex-col gap-4">
            <span className="text-xs font-mono text-zinc-400">
              Select Output Target Format:
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3.5 rounded-xl bg-white/5 border border-white/10 flex flex-col gap-1">
                <span className="font-mono text-xs text-white font-medium">openapi.yaml</span>
                <span className="text-[10px] text-zinc-400">OpenAPI 3.1.0 Strict Spec</span>
              </div>
              <div className="p-3.5 rounded-xl bg-white/5 border border-white/10 flex flex-col gap-1">
                <span className="font-mono text-xs text-white font-medium">client-sdk.ts</span>
                <span className="text-[10px] text-zinc-400">TypeBox & Zod Typed Client</span>
              </div>
              <div className="p-3.5 rounded-xl bg-white/5 border border-white/10 flex flex-col gap-1">
                <span className="font-mono text-xs text-white font-medium">postman.json</span>
                <span className="text-[10px] text-zinc-400">Collection v2.1 with Envs</span>
              </div>
            </div>
          </div>
        )}

        {/* Summary Telemetry */}
        <div className="flex items-center justify-between p-3.5 rounded-2xl bg-white/5 border border-white/10 text-xs font-mono text-zinc-400">
          <span>Confidence: <strong className="text-emerald-400">{target.schemaConfidence}%</strong></span>
          <span>Buffer: <strong className="text-white">2MB Bounded LRU</strong></span>
          <span>Redirects: <strong className="text-white">Correlated</strong></span>
        </div>

        {/* Confirm Action Button */}
        <div className="flex gap-3">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-3 px-4 rounded-xl bg-white/10 hover:bg-white/20 text-white font-sans text-sm transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="flex-1 py-3 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-sans font-semibold text-sm transition-all shadow-[0_0_20px_rgba(97,220,163,0.3)] cursor-pointer"
          >
            Download OpenAPI Spec
          </button>
        </div>
      </div>
    </div>
  );
}
