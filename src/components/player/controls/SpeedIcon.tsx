import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useFeatureMotionAllowed } from "../../motion/useMotionAllowed";
import { resolveMorphTransition } from "../../common/morphIconPrimitives";

export interface SpeedIconProps extends React.SVGProps<SVGSVGElement> {
  /** Current playback speed (used to sweep the gauge needle cleanly). */
  speed?: number;
  /** Icon size in pixels (default 16). */
  size?: number;
  /** Custom CSS class */
  className?: string;
  /** Stroke width (default 2) */
  strokeWidth?: number;
}

const NEEDLE_SPRING: Transition = {
  type: "spring",
  stiffness: 340,
  damping: 22,
  mass: 0.7,
};

function computeNeedleAngle(speed: number): number {
  const safeSpeed = Math.max(0.125, Number.isFinite(speed) ? speed : 1.0);
  // 1.0x points straight toward the top nominal tick (0°); 0.25x sweeps left, 2.0x+ sweeps right.
  return Math.max(-62, Math.min(68, Math.log2(safeSpeed) * 32));
}

/**
 * Harmonious vector playback speed icon (tachometer / speedometer),
 * crafted in the same visual language as the Lucide icon system.
 * Needle sweeps smoothly with the active playback speed.
 */
export const SpeedIcon: React.FC<SpeedIconProps> = ({
  speed = 1.0,
  size = 16,
  className,
  strokeWidth = 2,
  style,
  ...props
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");
  const needleTransition = resolveMorphTransition(motionAllowed, NEEDLE_SPRING);
  const needleAngle = computeNeedleAngle(speed);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      shapeRendering="geometricPrecision"
      className={className}
      aria-hidden="true"
      {...props}
      style={{ overflow: "visible", ...style }}
    >
      {/* Even tachometer dial hemisphere and base line */}
      <path d="M3 18.2a9 9 0 1 1 18 0" />
      <path d="M3 18.2h18" />
      {/* Perimeter scale ticks (slow, 1.0x nominal, fast) separated from needle tip */}
      <line x1="12" y1="6.4" x2="12" y2="8.1" />
      <line x1="5.4" y1="10.8" x2="6.8" y2="11.8" />
      <line x1="18.6" y1="10.8" x2="17.2" y2="11.8" />
      {/* Central gauge axis pivot */}
      <circle cx="12" cy="15.8" r="1.85" />
      {/* Dynamic speedometer needle rotating cleanly around pivot (12, 15.8) */}
      <m.line
        x1={12}
        y1={13.95}
        x2={12}
        y2={9.7}
        initial={false}
        animate={{ rotate: needleAngle }}
        transition={needleTransition}
        style={{ transformOrigin: "12px 15.8px", transformBox: "view-box" }}
      />
    </svg>
  );
};
