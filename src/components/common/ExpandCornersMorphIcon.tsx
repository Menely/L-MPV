import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useFeatureMotionAllowed } from "../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  resolveMorphTransition,
  SVG_CENTER_ORIGIN,
} from "./morphIconPrimitives";

export interface ExpandCornersMorphIconProps {
  /** Whether the surface is expanded (`true` = Minimize2 inward arrows, `false` = Maximize2 outward arrows). */
  expanded: boolean;
  /** SVG icon size in pixels (default 16). */
  size?: number;
  /** Stroke width (default 2.15). */
  strokeWidth?: number;
  /** Optional extra CSS class. */
  className?: string;
}

const BRACKET_MORPH_TRANSITION: Transition = {
  duration: 0.26,
  ease: MORPH_EASE,
};

const STEM_SPRING_TRANSITION: Transition = {
  type: "spring",
  stiffness: 440,
  damping: 24,
  mass: 0.68,
};

/**
 * Animated expand / restore icon (`Maximize2` <-> `Minimize2`):
 * opposite corner brackets flip cleanly inward or outward while the diagonal shafts
 * recoil along the 45° diagonal axis.
 */
export const ExpandCornersMorphIcon: React.FC<ExpandCornersMorphIconProps> = React.memo(({
  expanded,
  size = 16,
  strokeWidth = 2.15,
  className,
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");
  const morphTransition = resolveMorphTransition(motionAllowed, BRACKET_MORPH_TRANSITION);
  const springTransition = resolveMorphTransition(motionAllowed, STEM_SPRING_TRANSITION);

  return (
    <MorphStrokeSvg
      size={size}
      strokeWidth={strokeWidth}
      className={className}
      style={{ display: "block" }}
    >
      <m.g
        initial={false}
        animate={{ scale: 1 }}
        transition={springTransition}
        style={SVG_CENTER_ORIGIN}
      >
        {/* Top-right corner elbow + stem */}
        <m.path
          initial={false}
          animate={{
            d: expanded ? "M 14 4 L 14 10 L 20 10" : "M 15 3 L 21 3 L 21 9",
          }}
          transition={morphTransition}
        />
        <m.path
          d="M 21 3 L 14 10"
          initial={false}
          animate={{
            x: expanded ? -0.4 : 0.3,
            y: expanded ? 0.4 : -0.3,
          }}
          transition={springTransition}
        />

        {/* Bottom-left corner elbow + stem */}
        <m.path
          initial={false}
          animate={{
            d: expanded ? "M 10 20 L 10 14 L 4 14" : "M 9 21 L 3 21 L 3 15",
          }}
          transition={morphTransition}
        />
        <m.path
          d="M 3 21 L 10 14"
          initial={false}
          animate={{
            x: expanded ? 0.4 : -0.3,
            y: expanded ? -0.4 : 0.3,
          }}
          transition={springTransition}
        />
      </m.g>
    </MorphStrokeSvg>
  );
});

ExpandCornersMorphIcon.displayName = "ExpandCornersMorphIcon";
