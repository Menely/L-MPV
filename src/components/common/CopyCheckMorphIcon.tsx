import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useFeatureMotionAllowed } from "../motion/useMotionAllowed";
import { MORPH_EASE, resolveMorphTransition } from "./morphIconPrimitives";

export interface CopyCheckMorphIconProps {
  /** Copy success state (true = green Check, false = two Copy sheets). */
  copied: boolean;
  /** SVG icon size in pixels (default 14). */
  size?: number;
  /** Color in the check state (default var(--success-text)). */
  copiedColor?: string;
  /** Optional extra CSS class. */
  className?: string;
}

const FOLD_TRANSITION: Transition = {
  duration: 0.32,
  ease: MORPH_EASE,
};
const POP_SPRING: Transition = {
  type: "spring",
  stiffness: 460,
  damping: 22,
  mass: 0.65,
};

/**
 * Contours of the back and front Copy sheets that fold together on click
 * and morph into a unified Check geometry, then smoothly unfold back
 * into two sheets after 2 seconds.
 */
const COPY_CHECK_PATHS = {
  /** Back sheet (2 C segments) <-> main Check arc. */
  backSheetCopy:
    "M 4.20 15.20 C 4.20 9.00 4.20 4.80 4.80 4.20 C 5.40 4.20 9.60 4.20 15.20 4.20",
  backSheetCheck:
    "M 4.40 12.50 C 6.20 14.30 8.00 16.10 9.80 17.90 C 13.15 14.25 16.50 10.60 19.80 6.90",

  /** Front sheet (4 C segments) <-> folds diagonally directly into the Check contour. */
  frontSheetCopy:
    "M 8.60 14.30 C 8.60 9.00 8.60 8.60 14.30 8.60 C 20.00 8.60 20.00 9.00 20.00 14.30 C 20.00 19.60 20.00 20.00 14.30 20.00 C 8.60 20.00 8.60 19.60 8.60 14.30",
  frontSheetCheck:
    "M 4.40 12.50 C 6.20 14.30 8.00 16.10 9.80 17.90 C 13.15 14.25 16.50 10.60 19.80 6.90 C 16.50 10.60 13.15 14.25 9.80 17.90 C 8.00 16.10 6.20 14.30 4.40 12.50",
} as const;

/**
 * Animated Copy <-> Check icon:
 * on click, the two Copy sheets fold together and morph into a green
 * Check mark, then smoothly unfold back once the timer expires.
 */
export const CopyCheckMorphIcon: React.FC<CopyCheckMorphIconProps> = React.memo(({
  copied,
  size = 14,
  copiedColor = "var(--success-text)",
  className,
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");
  const foldTransition = resolveMorphTransition(motionAllowed, FOLD_TRANSITION);
  const popTransition = resolveMorphTransition(motionAllowed, POP_SPRING);

  return (
    <m.svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={copied ? 2.65 : 2.35}
      strokeLinecap="round"
      strokeLinejoin="round"
      shapeRendering="geometricPrecision"
      className={className}
      aria-hidden="true"
      initial={false}
      animate={{
        scale: copied ? 1.08 : 1,
      }}
      style={{
        color: copied ? copiedColor : "currentColor",
        overflow: "visible",
        transformOrigin: "center",
        transition: "color 0.22s ease",
      }}
      transition={popTransition}
    >
      {/* Back Copy sheet <-> Check mark */}
      <m.path
        initial={false}
        animate={{
          d: copied
            ? COPY_CHECK_PATHS.backSheetCheck
            : COPY_CHECK_PATHS.backSheetCopy,
        }}
        transition={foldTransition}
      />

      {/* Front Copy sheet <-> Folds into Check mark */}
      <m.path
        initial={false}
        animate={{
          d: copied
            ? COPY_CHECK_PATHS.frontSheetCheck
            : COPY_CHECK_PATHS.frontSheetCopy,
        }}
        transition={foldTransition}
      />
    </m.svg>
  );
});

CopyCheckMorphIcon.displayName = "CopyCheckMorphIcon";
