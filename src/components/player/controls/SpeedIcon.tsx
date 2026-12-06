import React from "react";

export interface SpeedIconProps extends React.SVGProps<SVGSVGElement> {
  /** Icon size in pixels (default 16) */
  size?: number;
  /** Custom CSS class */
  className?: string;
  /** Stroke width (default 2) */
  strokeWidth?: number;
}

/**
 * Harmonious vector playback speed icon (tachometer / speedometer),
 * crafted in the same visual language as the Lucide icon system.
 *
 * Geometry details:
 * - Even hemispherical dial with stable base
 * - Crisp central pivot hinge
 * - Calibrated scale tick (nominal 1.0x)
 * - Dynamic gauge needle at an acceleration angle
 * - Balanced optical center relative to text baseline
 */
export const SpeedIcon: React.FC<SpeedIconProps> = ({
  size = 16,
  className,
  strokeWidth = 2,
  ...props
}) => {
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
      className={className}
      aria-hidden="true"
      {...props}
    >
      {/* Even tachometer dial hemisphere and base line */}
      <path d="M4 17a9 9 0 1 1 16 0" />
      <path d="M4 17h16" />
      {/* Center nominal scale tick (1.0x) */}
      <line x1="12" y1="8" x2="12" y2="10" />
      {/* Central gauge axis pivot */}
      <circle cx="12" cy="14" r="2" />
      {/* Speedometer needle at acceleration position */}
      <path d="m13.4 12.6 3.6-3.6" />
    </svg>
  );
};

