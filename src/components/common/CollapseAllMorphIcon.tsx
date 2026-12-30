import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useFeatureMotionAllowed } from "../motion/useMotionAllowed";
import {
  MorphStrokeSvg,
  resolveMorphTransition,
} from "./morphIconPrimitives";

export interface CollapseAllMorphIconProps {
  /** Whether all sections are collapsed (`true` = chevrons point outward to expand, `false` = inward to collapse). */
  collapsed: boolean;
  /** SVG icon size in pixels (default 12). */
  size?: number;
  /** Stroke width (default 2.25). */
  strokeWidth?: number;
  /** Optional extra CSS class. */
  className?: string;
}

const CHEVRON_SPRING: Transition = {
  type: "spring",
  stiffness: 420,
  damping: 26,
  mass: 0.65,
};

/**
 * Animated expand-all / collapse-all chevrons (`ChevronsUpDown`):
 * arrows smoothly invert inward when expanded ("collapse") and outward when collapsed ("expand").
 */
export const CollapseAllMorphIcon: React.FC<CollapseAllMorphIconProps> = React.memo(({
  collapsed,
  size = 12,
  strokeWidth = 2.25,
  className,
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");
  const transition = resolveMorphTransition(motionAllowed, CHEVRON_SPRING);

  return (
    <MorphStrokeSvg
      size={size}
      strokeWidth={strokeWidth}
      className={className}
      style={{ display: "block" }}
    >
      {/* Top chevron: points down (180°) when expanded, up (0°) when collapsed */}
      <m.g
        initial={false}
        animate={{
          rotate: collapsed ? 0 : 180,
          y: collapsed ? 0 : 0.8,
        }}
        transition={transition}
        style={{ transformOrigin: "12px 6.5px", transformBox: "view-box" }}
      >
        <path d="m7 9 5-5 5 5" />
      </m.g>

      {/* Bottom chevron: points up (180°) when expanded, down (0°) when collapsed */}
      <m.g
        initial={false}
        animate={{
          rotate: collapsed ? 0 : 180,
          y: collapsed ? 0 : -0.8,
        }}
        transition={transition}
        style={{ transformOrigin: "12px 17.5px", transformBox: "view-box" }}
      >
        <path d="m7 15 5 5 5-5" />
      </m.g>
    </MorphStrokeSvg>
  );
});

CollapseAllMorphIcon.displayName = "CollapseAllMorphIcon";
