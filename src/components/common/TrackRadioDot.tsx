import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useFeatureMotionAllowed } from "../motion/useMotionAllowed";
import { resolveMorphTransition } from "./morphIconPrimitives";

export interface TrackRadioDotProps {
  /** Whether the list item is currently active. */
  active: boolean;
  /** Optional extra CSS class. */
  className?: string;
}

const RADIO_DOT_SPRING: Transition = {
  type: "spring",
  stiffness: 520,
  damping: 24,
  mass: 0.55,
};

/**
 * Neon radio dot for an active track / choice item with an elastic spring entrance.
 */
export const TrackRadioDot: React.FC<TrackRadioDotProps> = React.memo(({
  active,
  className,
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");

  return (
    <m.i
      aria-hidden="true"
      className={`track-radio-dot ${className || ""}`.trim()}
      initial={false}
      animate={{
        scale: active ? 1 : 0,
        opacity: active ? 1 : 0,
      }}
      transition={resolveMorphTransition(motionAllowed, RADIO_DOT_SPRING)}
      style={{ flex: "0 0 auto", pointerEvents: "none" }}
    />
  );
});

TrackRadioDot.displayName = "TrackRadioDot";
