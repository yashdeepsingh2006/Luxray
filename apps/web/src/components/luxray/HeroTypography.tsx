import { BootstrapIcon } from "@/components/common/BootstrapIcon";

interface HeroTypographyProps {
  confidence?: number;
  totalCaptured?: number;
}

export function HeroTypography({
  confidence = 99.8,
  totalCaptured = 124800,
}: HeroTypographyProps) {
  return (
    <div className="flex flex-col justify-between h-full max-w-xl z-20 pointer-events-auto">
      {/* Display Headline */}
      <div className="flex flex-col">
        <h1 className="text-5xl sm:text-6xl md:text-7xl lg:text-[88px] font-normal tracking-tight text-white leading-[0.94] select-none drop-shadow-md">
          <span className="block font-sans text-white/95">Reverse-Engineer</span>
          <span className="block font-sans text-white/95">Web Traffic</span>
          <span className="block font-sans bg-clip-text text-transparent bg-gradient-to-r from-emerald-400 via-teal-300 to-cyan-400">
            Into Pure APIs.
          </span>
        </h1>
      </div>

      {/* Bottom Sub-Copy & Social Proof Rating */}
      <div className="flex flex-col sm:flex-row sm:items-end gap-6 sm:gap-10 pt-10 sm:pt-16">
        <p className="text-xs sm:text-sm text-white/70 max-w-[300px] leading-relaxed font-sans font-light">
          Instrument headless Chromium via CDP. Intercept raw browser packets, normalize dynamic endpoints, and synthesize production-ready OpenAPI 3.1 specifications.
        </p>

        <div className="flex items-center gap-3 bg-black/40 backdrop-blur-md px-4 py-2.5 rounded-2xl border border-emerald-500/20 w-fit shadow-[0_4px_20px_rgba(0,0,0,0.5)]">
          <div className="w-8 h-8 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center border border-emerald-400/30">
            <BootstrapIcon
              name="shield-check"
              size={18}
              className="text-emerald-400 drop-shadow-[0_0_8px_rgba(97,220,163,0.6)]"
            />
          </div>
          <div className="flex flex-col leading-tight">
            <span className="text-lg font-bold text-white font-mono tracking-tight">
              {confidence.toFixed(1)}%
            </span>
            <span className="text-[11px] text-white/60 font-sans whitespace-nowrap">
              from {totalCaptured.toLocaleString()}+ transactions
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
