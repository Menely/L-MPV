import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useMotionAllowed } from "../../motion/useMotionAllowed";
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
  ...props
}) => {
  const motionAllowed = useMotionAllowed();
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
    >
      {/* Even tachometer dial hemisphere and base line */}
      <path d="M3.8 17.2a8.8 8.8 0 1 1 16.4 0" />
      <path d="M3.8 17.2h16.4" />
      {/* Perimeter scale ticks (slow, 1.0x nominal, fast) separated from needle tip */}
      <line x1="12" y1="6.9" x2="12" y2="8.4" />
      <line x1="5.8" y1="10.7" x2="7.0" y2="11.6" />
      <line x1="18.2" y1="10.7" x2="17.0" y2="11.6" />
      {/* Central gauge axis pivot */}
      <circle cx="12" cy="15.1" r="1.75" />
      {/* Dynamic speedometer needle rotating cleanly around pivot (12, 15.1) */}
      <m.line
        x1={12}
        y1={13.35}
        x2={12}
        y2={9.7}
        initial={false}
        animate={{ rotate: needleAngle }}
        transition={needleTransition}
        style={{ transformOrigin: "12px 15.1px", transformBox: "view-box" }}
      />
    </svg>
  );
};
