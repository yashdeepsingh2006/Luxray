"use client";

import LetterGlitch from "@/components/LetterGlitch";

export function LetterGlitchBackground() {
  return (
    <div className="absolute inset-0 z-0 overflow-hidden pointer-events-auto select-none bg-[#050907]">
      {/* Interactive LetterGlitch WebGL2 Shader Canvas */}
      <div className="absolute inset-0 w-full h-full">
        <LetterGlitch
          glitchColors={["#ffffff", "#61dca3"]}
          glitchAmount={0.5}
          speed={1}
          flow={0.5}
          clickEffect="tear"
          baseColor="#ffffff"
          fontSize={14}
          spacing={0.6}
          density={0.9}
          baseOpacity={0.16}
          smooth
          edgeFade={0}
          centerFade={0}
          interactive
          cursorRadius={140}
          intro
          lightMode={false}
        />
      </div>

      {/* Atmospheric Vignette Gradients for contrast and visual depth */}
      <div
        className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-black/55 pointer-events-none"
        aria-hidden="true"
      />
      <div
        className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_20%,rgba(5,9,7,0.75)_90%)] pointer-events-none"
        aria-hidden="true"
      />
    </div>
  );
}
