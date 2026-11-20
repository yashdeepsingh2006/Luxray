"use client";

import { LuxrayNav } from "./LuxrayNav";
import { PlatformBanner } from "./PlatformBanner";
import { HeroTypography } from "./HeroTypography";
import { TargetConsoleCard } from "./TargetConsoleCard";
import { LetterGlitchBackground } from "./LetterGlitchBackground";
import { BootstrapIcon } from "@/components/common/BootstrapIcon";
import type { ApiTarget } from "@/utils/luxrayConstants";

interface LuxrayHeroProps {
  target: ApiTarget;
  onTargetChange: (target: ApiTarget) => void;
  onInspectClick: () => void;
  progress: number;
  isLoaded: boolean;
  onReplayIntro: () => void;
}

export function LuxrayHero({
  target,
  onTargetChange,
  onInspectClick,
  progress,
  isLoaded,
  onReplayIntro,
}: LuxrayHeroProps) {
  return (
    <section className="relative w-full h-screen min-h-175 max-h-300 p-3 sm:p-5 lg:p-7 flex flex-col items-center justify-center overflow-hidden bg-[#050907] select-none">
      {/* Interactive LetterGlitch WebGL2 shader background */}
      <LetterGlitchBackground />


      {/* Preloader State Overlay */}
      {!isLoaded ? (
        <div className="absolute inset-0 flex flex-col justify-between p-8 sm:p-12 lg:p-16 z-30 pointer-events-none">
          {/* Top Loading Progress Line */}
          <div className="w-full flex items-center justify-between">
            <div className="h-0.5 w-24 sm:w-32 bg-white/20 rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-400 transition-all duration-150 ease-out shadow-[0_0_10px_#61dca3]"
                style={{ width: `${progress}%` }}
              />
            </div>
            <span className="text-xs font-mono text-emerald-400/80 tracking-widest uppercase">
              Luxray CDP Interceptor
            </span>
          </div>

          {/* Bottom-Left Percentage Counter */}
          <div className="flex flex-col">
            <span className="text-6xl sm:text-7xl lg:text-8xl font-normal text-white/90 font-mono tracking-tight">
              {progress}%
            </span>
            <span className="text-xs sm:text-sm text-white/60 font-mono tracking-wider mt-1">
              Attaching Chrome DevTools Protocol & compiling schema models...
            </span>
          </div>
        </div>
      ) : (
        /* Loaded UI Presentation */
        <div className="relative w-full h-full flex flex-col justify-between">
          {/* Top Navigation */}
          <div className="animate-in fade-in slide-in-from-top-4 duration-700">
            <LuxrayNav onStartCapture={onInspectClick} />
            <PlatformBanner />
          </div>

          {/* Center & Lower Viewport Layout */}
          <div className="flex-1 w-full flex flex-col lg:flex-row items-start lg:items-end justify-between px-6 sm:px-10 lg:px-14 pb-8 sm:pb-12 gap-8 z-20">
            {/* Left Column: Headline + Paragraph + Rating */}
            <div className="animate-in fade-in slide-in-from-left-6 duration-700 delay-100 flex-1">
              <HeroTypography
                confidence={target.schemaConfidence}
                totalCaptured={124800}
              />
            </div>

            {/* Right Column: Floating Target Console Card */}
            <div className="animate-in fade-in slide-in-from-right-6 duration-700 delay-200">
              <TargetConsoleCard
                target={target}
                onTargetChange={onTargetChange}
                onInspectClick={onInspectClick}
              />
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
