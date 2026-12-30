import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useFeatureMotionAllowed } from "../../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  resolveMorphTransition,
  SVG_CENTER_ORIGIN,
  useStepCounter,
} from "../../common/morphIconPrimitives";

export interface RepeatMorphIconProps {
  /** Repeat mode: `0` — off, `1` — repeat single file, `2` — repeat entire playlist. */
  mode: 0 | 1 | 2;
  /** SVG icon size in pixels (default 18). */
  size?: number;
  /** Optional extra CSS class. */
  className?: string;
}

const CYCLE_SPIN_TRANSITION: Transition = {
  duration: 0.38,
  ease: MORPH_EASE,
};
const BADGE_SPRING_TRANSITION: Transition = {
  type: "spring",
  stiffness: 460,
  damping: 24,
  mass: 0.65,
};

const REPEAT_CYCLE_PATHS = [
  "M17 2l4 4-4 4",
  "M3 11v-2a4 4 0 0 1 4-4h14",
  "M7 22l-4-4 4-4",
  "M21 13v2a4 4 0 0 1-4 4H3",
] as const;

/**
 * Animated repeat mode icon (`Off -> Repeat One -> Repeat All`):
 * - On each toggle, symmetric cycle arrows smoothly rotate 180°.
 * - For `mode === 1`, an elastic digit `1` appears in the center.
 * - For `mode === 2`, a neat center dot appears indicating full-list repeat.
 */
export const RepeatMorphIcon: React.FC<RepeatMorphIconProps> = React.memo(({
  mode,
  size = 18,
  className,
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");
  const cycleTurns = useStepCounter(mode);
  const spinTransition = resolveMorphTransition(motionAllowed, CYCLE_SPIN_TRANSITION);
  const badgeTransition = resolveMorphTransition(motionAllowed, BADGE_SPRING_TRANSITION);

  return (
    <MorphStrokeSvg size={size} strokeWidth={2.05} viewBox="-1 -1 26 26" className={className}>
      {/* Symmetric cycle arrows */}
      <m.g
        initial={false}
        animate={{
          rotate: cycleTurns * 180,
        }}
        transition={spinTransition}
        style={SVG_CENTER_ORIGIN}
      >
        {REPEAT_CYCLE_PATHS.map((d, idx) => (
          <path key={idx} d={d} />
        ))}
      </m.g>

      {/* Digit "1" for repeat-one mode */}
      <m.g
        initial={false}
        animate={{
          opacity: mode === 1 ? 1 : 0,
          scale: mode === 1 ? 1 : 0.35,
        }}
        transition={badgeTransition}
        style={SVG_CENTER_ORIGIN}
      >
        <path d="M10.7 10.1L12.3 8.8v6.4" />
        <path d="M10.6 15.2h3.1" />
      </m.g>

      {/* Center dot indicator for repeat-all playlist mode */}
      <m.circle
        cx={12}
        cy={12}
        r={1.45}
        fill="currentColor"
        stroke="none"
        initial={false}
        animate={{
          opacity: mode === 2 ? 1 : 0,
          scale: mode === 2 ? 1 : 0.2,
        }}
        transition={badgeTransition}
        style={SVG_CENTER_ORIGIN}
      />
    </MorphStrokeSvg>
  );
});

RepeatMorphIcon.displayName = "RepeatMorphIcon";
