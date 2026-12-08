import React, { useEffect, useRef, useState } from "react";
import { useAnimationControls, type Transition } from "motion/react";

/** Instant transition when animations are disabled (`html.no-animations`). */
export const INSTANT_TRANSITION: Transition = { duration: 0 };

/** Standard curve for smooth vector icon morphing. */
export const MORPH_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

/** Exact rotation and scaling center inside a 24x24 SVG regardless of element bbox. */
export const SVG_CENTER_ORIGIN: React.CSSProperties = {
  transformOrigin: "12px 12px",
  transformBox: "view-box",
};

/**
 * Returns the requested transition if animations are enabled, or an instant transition.
 */
export function resolveMorphTransition(
  motionAllowed: boolean,
  transition: Transition,
): Transition {
  return motionAllowed ? transition : INSTANT_TRANSITION;
}

const DEFAULT_SHOULD_COUNT = <T,>(prev: T, next: T) => prev !== next;

/**
 * Counts meaningful value changes without firing on initial render.
 * Used by rotating icons that require a continuous angle (`turns * stepDeg`).
 */
export function useStepCounter<T>(
  value: T,
  shouldCount: (prev: T, next: T) => boolean = DEFAULT_SHOULD_COUNT,
): number {
  const [steps, setSteps] = useState(0);
  const prevRef = useRef<T>(value);
  const shouldCountRef = useRef(shouldCount);
  shouldCountRef.current = shouldCount;

  useEffect(() => {
    if (shouldCountRef.current(prevRef.current, value)) {
      setSteps((prev) => prev + 1);
    }
    prevRef.current = value;
  }, [value]);

  return steps;
}

/**
 * Triggers a synchronized `"pulse"` variant animation whenever `triggerKey` increments
 * (> 0), resetting cleanly to `"rest"` first so rapid consecutive clicks always replay
 * without `setTimeout` timers or extra React re-renders.
 */
export function useImpulseVariantControls(
  triggerKey: number,
  motionAllowed: boolean,
) {
  const controls = useAnimationControls();
  const prevRef = useRef(triggerKey);

  useEffect(() => {
    if (triggerKey <= 0 || triggerKey === prevRef.current) {
      prevRef.current = triggerKey;
      return;
    }
    prevRef.current = triggerKey;
    controls.stop();
    if (!motionAllowed) {
      controls.set("rest");
      return;
    }
    controls.set("rest");
    void controls.start("pulse");
  }, [triggerKey, motionAllowed, controls]);

  useEffect(() => {
    return () => {
      controls.stop();
    };
  }, [controls]);

  return controls;
}

/**
 * Props for the universal SVG container for stroked morphing icons.
 */
export interface MorphStrokeSvgProps {
  /** SVG element size in pixels. */
  size: number;
  /** Contour stroke width. */
  strokeWidth?: number;
  /** SVG coordinate viewport (default `0 0 24 24`). */
  viewBox?: string;
  /** Optional extra CSS class. */
  className?: string;
  /** Inline styles for the SVG element. */
  style?: React.CSSProperties;
  /** Child vector nodes. */
  children: React.ReactNode;
}

/**
 * Shared geometric wrapper for stroked morph icons with rounded linecaps
 * and unified `shapeRendering="geometricPrecision"`.
 */
export const MorphStrokeSvg: React.FC<MorphStrokeSvgProps> = ({
  size,
  strokeWidth = 2.15,
  viewBox = "0 0 24 24",
  className,
  style,
  children,
}) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width={size}
    height={size}
    viewBox={viewBox}
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    shapeRendering="geometricPrecision"
    className={className}
    aria-hidden="true"
    style={{ overflow: "visible", ...style }}
  >
    {children}
  </svg>
);
