"use client";

import { useState, useEffect, useCallback } from "react";

export function useLuxrayPreloader() {
  const [progress, setProgress] = useState(0);
  const [isLoaded, setIsLoaded] = useState(false);
  const [animCycle, setAnimCycle] = useState(0);

  useEffect(() => {
    const startTime = performance.now();
    const duration = 2200;
    let rafId: number;
    let timeoutId: NodeJS.Timeout;

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const pct = Math.min(100, Math.floor((elapsed / duration) * 100));
      setProgress(pct);

      if (pct < 100) {
        rafId = requestAnimationFrame(tick);
      } else {
        timeoutId = setTimeout(() => {
          setIsLoaded(true);
        }, 300);
      }
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(timeoutId);
    };
  }, [animCycle]);

  const replayIntro = useCallback(() => {
    setProgress(0);
    setIsLoaded(false);
    setAnimCycle((prev) => prev + 1);
  }, []);

  return {
    progress,
    isLoaded,
    replayIntro,
  };
}
