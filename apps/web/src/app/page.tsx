"use client";

import { useLuxrayPreloader } from "@/hooks/useLuxrayPreloader";
import { useApiInspection } from "@/hooks/useApiInspection";
import {
  LuxrayHero,
  EnginesSection,
  WorkflowsSection,
  AgentManagementSection,
  LuxrayFooter,
  SpecInspectorModal,
} from "@/components/luxray";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";

export default function Home() {
  const { progress, isLoaded, replayIntro } = useLuxrayPreloader();

  const {
    selectedTarget,
    setSelectedTarget,
    isModalOpen,
    setIsModalOpen,
    isSuccessToast,
    toastMessage,
    handleStartCapture,
    handleExportSpec,
  } = useApiInspection();

  return (
    <div className="min-h-screen bg-[#050907] text-[#f4f4f5] font-sans antialiased overflow-x-hidden selection:bg-emerald-500/30 selection:text-white">
      {/* Toast Notification for Exported Spec */}
      {isSuccessToast && (
        <div className="fixed top-6 right-6 z-50 animate-in slide-in-from-top-4 duration-300">
          <div className="px-5 py-3.5 rounded-2xl bg-zinc-950/95 border border-emerald-400/40 text-white backdrop-blur-xl shadow-2xl flex items-center gap-3 font-sans text-xs">
            <div className="w-6 h-6 rounded-full bg-emerald-400/20 text-emerald-400 flex items-center justify-center border border-emerald-400/30">
              <BootstrapIcon name="check" size={14} />
            </div>
            <div>
              <span className="font-semibold block text-emerald-300">OpenAPI Spec Generated</span>
              <span className="text-zinc-400 font-mono text-[11px]">
                {toastMessage || `${selectedTarget.name} - openapi.yaml compiled`}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Main Viewport Tall Hero with interactive LetterGlitch background and animated preloader */}
      <LuxrayHero
        target={selectedTarget}
        onTargetChange={setSelectedTarget}
        onInspectClick={handleStartCapture}
        progress={progress}
        isLoaded={isLoaded}
        onReplayIntro={replayIntro}
      />

      {/* Extended Architectural Modules & Engineering Workflows */}
      <main className="w-full flex flex-col bg-linear-to-b from-[#050907] via-[#08120d] to-[#040705]">
        <EnginesSection
          selectedEngineId="capture-worker"
          onInspectEngine={() => handleStartCapture()}
        />

        <AgentManagementSection />

        <WorkflowsSection />
      </main>

      {/* Footer */}
      <LuxrayFooter />

      {/* Interactive API Spec Inspector & Exporter Dialog */}
      <SpecInspectorModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        target={selectedTarget}
        onConfirm={handleExportSpec}
      />
    </div>
  );
}
