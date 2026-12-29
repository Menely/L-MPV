import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useFeatureMotionAllowed } from "../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  resolveMorphTransition,
} from "./morphIconPrimitives";

export interface WindowMaximizeMorphIconProps {
  /** Whether the window is maximized (`true` = cascade restore mode, `false` = single square). */
  maximized: boolean;
  /** SVG icon size in pixels (default 14). */
  size?: number;
  /** Stroke width (default 2.8). */
  strokeWidth?: number;
  /** Optional extra CSS class. */
  className?: string;
}

const WINDOW_FRONT_SPRING: Transition = {
  type: "spring",
  stiffness: 480,
  damping: 32,
  mass: 0.65,
};

const WINDOW_REAR_TRANSITION: Transition = {
  duration: 0.22,
  ease: MORPH_EASE,
};

/**
 * Animated "Maximize / Restore" icon for window titlebars:
 * - In normal state, displays a crisp single window outline.
 * - When maximized, the front window shifts down-left while a cascading
 *   restore frame slides out behind it without a gap at the seam.
 */
export const WindowMaximizeMorphIcon: React.FC<WindowMaximizeMorphIconProps> = React.memo(({
  maximized,
  size = 14,
  strokeWidth = 2.8,
  className,
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");
  const frontTransition = resolveMorphTransition(motionAllowed, WINDOW_FRONT_SPRING);
  const rearTransition = resolveMorphTransition(motionAllowed, WINDOW_REAR_TRANSITION);

  return (
    <MorphStrokeSvg
      size={size}
      strokeWidth={strokeWidth}
      className={className}
      style={{ display: "block" }}
    >
      {/* Rear cascade window for restore mode (no overshoot for a tight seam) */}
      <m.path
        d="M 8.5 7.5 V 5.0 C 8.5 4.0 9.0 3.5 10.0 3.5 H 19.0 C 20.0 3.5 20.5 4.0 20.5 5.0 V 14.0 C 20.5 15.0 20.0 15.5 19.0 15.5 H 16.5"
        initial={false}
        animate={{
          opacity: maximized ? 1 : 0,
          x: maximized ? 0 : -2.5,
          y: maximized ? 0 : 2.5,
        }}
        transition={rearTransition}
      />

      {/* Front window rectangle */}
      <m.rect
        fill="none"
        initial={false}
        animate={{
          x: maximized ? 3.5 : 4.2,
          y: maximized ? 7.5 : 4.2,
          width: maximized ? 13 : 15.6,
          height: maximized ? 13 : 15.6,
          rx: maximized ? 2.0 : 2.2,
        }}
        transition={frontTransition}
      />
    </MorphStrokeSvg>
  );
});

WindowMaximizeMorphIcon.displayName = "WindowMaximizeMorphIcon";
