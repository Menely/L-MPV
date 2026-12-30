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

export interface ChevronMorphIconProps {
  /** Whether the section is currently collapsed (for `down-right` / `down-up` sections). */
  collapsed?: boolean;
  /** Semantic alias for dropdowns/popovers where `true` flips the chevron upward. */
  flipped?: boolean;
  /** Orientation mode when rotated: `"down-right"` (-90°) or `"down-up"` (180°). */
  mode?: "down-right" | "down-up";
  /** SVG icon size in pixels (default 16). */
  size?: number;
  /** Stroke width (default 2.15). */
  strokeWidth?: number;
  /** Optional extra CSS class. */
  className?: string;
}

const CHEVRON_TRANSITION: Transition = {
  duration: 0.2,
  ease: MORPH_EASE,
};

/**
 * Smooth rotating chevron for collapsible sections and lists,
 * automatically respecting the global `html.no-animations` flag.
 */
export const ChevronMorphIcon: React.FC<ChevronMorphIconProps> = React.memo(({
  collapsed,
  flipped,
  mode = "down-right",
  size = 16,
  strokeWidth = 2.15,
  className,
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");
  const isRotated = flipped ?? collapsed ?? false;
  const rotate = isRotated ? (mode === "down-up" ? 180 : -90) : 0;

  return (
    <MorphStrokeSvg
      size={size}
      strokeWidth={strokeWidth}
      className={className}
      style={{ display: "block" }}
    >
      <m.g
        initial={false}
        animate={{ rotate }}
        transition={resolveMorphTransition(motionAllowed, CHEVRON_TRANSITION)}
        style={SVG_CENTER_ORIGIN}
      >
        <path d="m6 9 6 6 6-6" />
      </m.g>
    </MorphStrokeSvg>
  );
});

ChevronMorphIcon.displayName = "ChevronMorphIcon";
