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

export interface SeekStepMorphIconProps {
  /** Seek direction: `"back"` (`Undo`) or `"forward"` (`Redo`). */
  direction: "back" | "forward";
  /** Counter incremented when triggered via click or hotkey. */
  triggerKey?: number;
  /** SVG icon size in pixels (default 18). */
  size?: number;
  /** Optional extra CSS class. */
  className?: string;
}

const SEEK_TIMING = {
  duration: 0.34,
  times: [0, 0.32, 1],
  ease: MORPH_EASE,
};

/**
 * Animated jump-seek icon (`Undo` / `Redo`):
 * performs a smooth rotational impulse in the seek direction on click or hotkey.
 */
export const SeekStepMorphIcon: React.FC<SeekStepMorphIconProps> = React.memo(({
  direction,
  triggerKey = 0,
  size = 18,
  className,
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");
  const controls = useImpulseVariantControls(triggerKey, motionAllowed);
  const kickAngle = direction === "back" ? -28 : 28;

  const groupVariants: Variants = {
    rest: { rotate: 0, scale: 1 },
    pulse: {
      rotate: [0, kickAngle, 0],
      scale: [1, 0.92, 1],
      transition: SEEK_TIMING,
    },
  };

  return (
    <MorphStrokeSvg size={size} strokeWidth={2.15} className={className}>
      <m.g
        initial="rest"
        animate={controls}
        variants={groupVariants}
        style={SVG_CENTER_ORIGIN}
      >
        {direction === "back" ? (
          <>
            <path d="M3 7v6h6" />
            <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
          </>
        ) : (
          <>
            <path d="M21 7v6h-6" />
            <path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7" />
          </>
        )}
      </m.g>
    </MorphStrokeSvg>
  );
});

SeekStepMorphIcon.displayName = "SeekStepMorphIcon";
