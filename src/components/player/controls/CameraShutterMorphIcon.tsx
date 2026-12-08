import React from "react";
import * as m from "motion/react-m";
import type { Variants } from "motion/react";
import { useMotionAllowed } from "../../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  SVG_CENTER_ORIGIN,
  useImpulseVariantControls,
} from "../../common/morphIconPrimitives";

export interface CameraShutterMorphIconProps {
  /** Click counter incremented when a screenshot is captured. */
  triggerKey?: number;
  /** SVG icon size in pixels (default 18). */
  size?: number;
  /** Optional extra CSS class. */
  className?: string;
}

const SHUTTER_TIMING = {
  duration: 0.34,
  times: [0, 0.3, 1],
  ease: MORPH_EASE,
};

const bodyVariants: Variants = {
  rest: { scale: 1 },
  pulse: {
    scale: [1, 0.87, 1],
    transition: SHUTTER_TIMING,
  },
};

const lensVariants: Variants = {
  rest: { scale: 1, fillOpacity: 0 },
  pulse: {
    scale: [1, 0.45, 1],
    fillOpacity: [0, 0.5, 0],
    transition: SHUTTER_TIMING,
  },
};

const flashVariants: Variants = {
  rest: { opacity: 0, scale: 0.4 },
  pulse: {
    opacity: [0, 1, 0],
    scale: [0.4, 1.35, 0.4],
    transition: SHUTTER_TIMING,
  },
};

/**
 * Animated screenshot icon (`Camera`):
 * on capture, the camera chassis recoils smoothly while the lens diaphragm
 * contracts and the top-right viewfinder glints.
 */
export const CameraShutterMorphIcon: React.FC<CameraShutterMorphIconProps> = React.memo(({
  triggerKey = 0,
  size = 18,
  className,
}) => {
  const motionAllowed = useMotionAllowed();
  const controls = useImpulseVariantControls(triggerKey, motionAllowed);

  return (
    <MorphStrokeSvg size={size} strokeWidth={2.15} viewBox="-0.5 -0.5 25 25" className={className}>
      <m.g
        initial="rest"
        animate={controls}
        variants={bodyVariants}
        style={SVG_CENTER_ORIGIN}
      >
        <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
        <m.circle
          cx={12}
          cy={13}
          r={3}
          fill="currentColor"
          variants={lensVariants}
          style={{ transformOrigin: "12px 13px", transformBox: "view-box" }}
        />
        <m.circle
          cx={18.2}
          cy={9.8}
          r={1.15}
          fill="currentColor"
          stroke="none"
          variants={flashVariants}
          style={{ transformOrigin: "18.2px 9.8px", transformBox: "view-box" }}
        />
      </m.g>
    </MorphStrokeSvg>
  );
});

CameraShutterMorphIcon.displayName = "CameraShutterMorphIcon";
