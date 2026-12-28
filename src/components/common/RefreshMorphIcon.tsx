import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useFeatureMotionAllowed } from "../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  resolveMorphTransition,
  SVG_CENTER_ORIGIN,
  useStepCounter,
} from "./morphIconPrimitives";

export interface RefreshMorphIconProps {
  /** Whether a background refresh/analysis is currently running. */
  spinning?: boolean;
  /** Click counter to guarantee a full 360° rotation even on instant refreshes. */
  triggerKey?: number;
  /** SVG icon size in pixels (default 16). */
  size?: number;
  /** Optional extra CSS class. */
  className?: string;
  /** Optional inline styles for the SVG element. */
  style?: React.CSSProperties;
  /** Stroke width (default 2.15). */
  strokeWidth?: number;
}

const SPIN_CLICK_TRANSITION: Transition = {
  duration: 0.55,
  ease: MORPH_EASE,
};

const REFRESH_ARCS = [
  "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8",
  "M21 3v5h-5",
  "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16",
  "M8 16H3v5",
] as const;

const shouldCountTrigger = (prev: number, next: number) =>
  next > 0 && next !== prev;

/**
 * Animated refresh / rescan icon (`RefreshCw`):
 * - On a single click, performs one smooth coaxial 360° rotation.
 * - When `spinning === true`, rotates continuously via CSS class and stops immediately on reset.
 */
export const RefreshMorphIcon: React.FC<RefreshMorphIconProps> = React.memo(({
  spinning = false,
  triggerKey = 0,
  size = 16,
  className,
  style,
  strokeWidth = 2.15,
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");
  const clickTurns = useStepCounter(triggerKey, shouldCountTrigger);
  const isSpinning = spinning && motionAllowed;

  return (
    <MorphStrokeSvg
      size={size}
      strokeWidth={strokeWidth}
      className={`${className || ""} ${isSpinning ? "refresh-morph-icon--spinning" : ""}`.trim()}
      style={{ display: "block", ...style }}
    >
      <m.g
        initial={false}
        animate={{ rotate: clickTurns * 360 }}
        transition={resolveMorphTransition(motionAllowed, SPIN_CLICK_TRANSITION)}
        style={SVG_CENTER_ORIGIN}
      >
        {REFRESH_ARCS.map((d, idx) => (
          <path key={idx} d={d} />
        ))}
      </m.g>
    </MorphStrokeSvg>
  );
});

RefreshMorphIcon.displayName = "RefreshMorphIcon";
