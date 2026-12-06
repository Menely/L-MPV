import React from "react";

export interface WatchedCheckIconProps {
  /** Square SVG container size in pixels. Default 15. */
  size?: number;
  /** Checkmark line stroke width. Default 2.2. */
  strokeWidth?: number;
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
      className={`watched-check-icon ${className || ""}`.trim()}
      style={{ display: "block", flexShrink: 0 }}
    >
      <path
        d="M2.75 8.5L6.25 12.25L13.5 4"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
});

WatchedCheckIcon.displayName = "WatchedCheckIcon";
