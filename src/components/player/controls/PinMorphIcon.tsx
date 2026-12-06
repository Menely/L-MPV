import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useMotionAllowed } from "../../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  resolveMorphTransition,
  SVG_CENTER_ORIGIN,
} from "../../common/morphIconPrimitives";

export interface PinMorphIconProps {
  /** Whether pin is active (true = pushpin vertically pins window, false = tilted at 45°). */
  pinned: boolean;
  /** SVG icon size in pixels (default 18). */
  size?: number;
  /** Optional extra CSS class. */
  className?: string;
}

const PIN_SPRING_TRANSITION: Transition = {
  type: "spring",
  stiffness: 500,
  damping: 20,
  mass: 0.65,
};
const PIN_MORPH_TRANSITION: Transition = {
  duration: 0.24,
  ease: MORPH_EASE,
};

/**
 * Animated pin icon ("Always on Top" / pin bar):
 * - When inactive, the pushpin is tilted at a 45° angle.
 * - When enabled, rotates strictly vertical downward (0°), gains solid fill,
 *   and "pins" the window with an elastic spring impulse.
 */
export const PinMorphIcon: React.FC<PinMorphIconProps> = React.memo(({
  pinned,
  size = 18,
  className,
}) => {
  const motionAllowed = useMotionAllowed();
  const springTransition = resolveMorphTransition(motionAllowed, PIN_SPRING_TRANSITION);
  const morphTransition = resolveMorphTransition(motionAllowed, PIN_MORPH_TRANSITION);

  return (
    <MorphStrokeSvg size={size} strokeWidth={2.35} className={className}>
      <m.g
        initial={false}
        animate={{
          rotate: pinned ? 0 : 45,
          y: pinned ? 0.9 : -0.4,
          scale: pinned ? 1.05 : 1,
        }}
        style={SVG_CENTER_ORIGIN}
        transition={springTransition}
      >
        {/* Pushpin cap */}
        <path d="M 8.8 3.2 H 15.2" />

        {/* Pushpin body and collar */}
        <m.path
          d="M 9.8 3.2 V 8.5 L 6.3 12.2 V 14.0 H 17.7 V 12.2 L 14.2 8.5 V 3.2 Z"
          fill="currentColor"
          initial={false}
          animate={{
            fillOpacity: pinned ? 0.3 : 0.04,
          }}
          transition={morphTransition}
        />

        {/* Pushpin needle: sinks deeper into the surface when pinned */}
        <m.path
          initial={false}
          animate={{
            d: pinned ? "M 12.0 14.0 L 12.0 21.2" : "M 12.0 14.0 L 12.0 20.2",
          }}
          transition={morphTransition}
        />
      </m.g>

      {/* Anchor tick mark at the pin point below (appears when vertically locked) */}
      <m.path
        initial={false}
        animate={{
          d: pinned ? "M 9.0 21.6 L 15.0 21.6" : "M 12.0 21.6 L 12.0 21.6",
          opacity: pinned ? 0.85 : 0,
        }}
        transition={morphTransition}
      />
    </MorphStrokeSvg>
  );
});

PinMorphIcon.displayName = "PinMorphIcon";
