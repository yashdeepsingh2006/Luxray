import type { CSSProperties, HTMLAttributes } from "react";

export interface MoltenMetalProps extends HTMLAttributes<HTMLDivElement> {
  colors?: string[];
  coreColor?: string;
  speed?: number;
  scale?: number;
  detail?: number;
  glow?: number;
  thickness?: number;
  haze?: number;
  mouseInteraction?: boolean;
  flareOnClick?: boolean;
  lightMode?: boolean;
  swirl?: number;
  turbulence?: number;
  brightness?: number;
  colorMode?: string;
  rotation?: number;
  offsetX?: number;
  offsetY?: number;
  grain?: number;
  opacity?: number;
  drift?: number;
  intro?: boolean;
  mouseStrength?: number;
  paused?: boolean;
  className?: string;
  style?: CSSProperties;
}

declare const MoltenMetal: React.FC<MoltenMetalProps>;

export default MoltenMetal;
