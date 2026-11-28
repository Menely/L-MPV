import React from "react";

export interface WatchedCheckIconProps {
  /** Размер квадратного SVG-контейнера в пикселях. По умолчанию 15. */
  size?: number;
  /** Толщина штриха линии галочки. По умолчанию 2.2. */
  strokeWidth?: number;
  /** Дополнительные CSS-классы. */
  className?: string;
}

/**
 * Иконка отметки просмотренного медиафайла («галочка»).
 * В отличие от Lucide Check обладает сбалансированными пропорциями высоты и ширины,
 * не выглядит приплюснутой и органично вписывается в строку плейлиста рядом с номером.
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
