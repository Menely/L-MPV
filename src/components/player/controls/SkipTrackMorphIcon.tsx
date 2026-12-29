import React from "react";
import * as m from "motion/react-m";
import type { Variants } from "motion/react";
import { useFeatureMotionAllowed } from "../../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  SVG_CENTER_ORIGIN,
  useImpulseVariantControls,
} from "../../common/morphIconPrimitives";

export interface SkipTrackMorphIconProps {
  /** Skip direction: `"prev"` or `"next"`. */
  direction: "prev" | "next";
  /** Counter incremented when triggered. */
  triggerKey?: number;
  /** SVG icon size in pixels (default 18). */
  size?: number;
  /** Optional extra CSS class. */
  className?: string;
}

const SKIP_PATHS = {
  prev: "M 19.5 6.6 Q 19.5 4.8, 17.98 5.77 L 9.46 11.19 Q 8.2 12.0, 9.46 12.81 L 17.98 18.23 Q 19.5 19.2, 19.5 17.4 Z",
  next: "M 4.5 6.6 Q 4.5 4.8, 6.02 5.77 L 14.54 11.19 Q 15.8 12.0, 14.54 12.81 L 6.02 18.23 Q 4.5 19.2, 4.5 17.4 Z",
} as const;

const IMPULSE_TIMING = {
  duration: 0.32,
  times: [0, 0.34, 1],
  ease: MORPH_EASE,
};

/**
 * Animated playlist skip icon (`SkipBack` / `SkipForward`):
 * crafted with soft rounded triangle corners matching `PlayPauseMorphIcon`
 * and `VolumeMorphIcon`; glides smoothly toward the stop bar on activation.
 */
export const SkipTrackMorphIcon: React.FC<SkipTrackMorphIconProps> = React.memo(({
  direction,
  triggerKey = 0,
  size = 18,
  className,
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");
  const controls = useImpulseVariantControls(triggerKey, motionAllowed);
  const shiftX = direction === "prev" ? -2.2 : 2.2;
  const barX = direction === "prev" ? 4.8 : 19.2;

  const triangleVariants: Variants = {
    rest: { x: 0, fillOpacity: 0.14 },
    pulse: {
      x: [0, shiftX, 0],
      fillOpacity: [0.14, 0.36, 0.14],
      transition: IMPULSE_TIMING,
    },
  };

  const barVariants: Variants = {
    rest: { scaleY: 1 },
    pulse: {
      scaleY: [1, 0.84, 1],
      transition: IMPULSE_TIMING,
    },
  };

  return (
    <MorphStrokeSvg size={size} strokeWidth={2.2} className={className}>
      <m.g initial="rest" animate={controls}>
        <m.path
          d={SKIP_PATHS[direction]}
          fill="currentColor"
          variants={triangleVariants}
        />
        <m.line
          x1={barX}
          y1={4.9}
          x2={barX}
          y2={19.1}
          variants={barVariants}
          style={SVG_CENTER_ORIGIN}
        />
      </m.g>
    </MorphStrokeSvg>
  );
});

SkipTrackMorphIcon.displayName = "SkipTrackMorphIcon";
