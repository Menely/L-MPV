import React from "react";

export interface WatchedCheckIconProps {
  /** Square SVG container size in pixels. Default 15. */
  size?: number;
  /** Checkmark line stroke width. Default 2.2. */
  strokeWidth?: number;
  /** Play stroke-draw entrance animation on mount. Default true. */
  animate?: boolean;
  /** Optional extra CSS classes. */
  className?: string;
}

/**
 * Watched media file checkmark icon.
 * Unlike Lucide Check, it has balanced height-to-width proportions,
 * does not look squashed, and fits naturally into a playlist row beside the number.
 */
export const WatchedCheckIcon: React.FC<WatchedCheckIconProps> = React.memo(({
  size = 15,
  strokeWidth = 2.2,
  animate = true,
  className,
}) => {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={`watched-check-icon${animate ? " watched-check-icon--draw" : ""} ${className || ""}`.trim()}
      style={{ display: "block", flexShrink: 0 }}
    >
      <path
        d="M2.75 8.5L6.25 12.25L13.5 4"
        pathLength={1}
        className={animate ? "watched-check-icon__stroke watched-check-icon__stroke--draw" : "watched-check-icon__stroke"}
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
});

WatchedCheckIcon.displayName = "WatchedCheckIcon";
