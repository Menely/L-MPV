import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useMotionAllowed } from "../motion/useMotionAllowed";
import { resolveMorphTransition } from "./morphIconPrimitives";

export interface TrackRadioDotProps {
  /** Активен ли пункт списка в данный момент. */
  active: boolean;
  /** Дополнительный CSS-класс. */
  className?: string;
}

const RADIO_DOT_SPRING: Transition = {
  type: "spring",
  stiffness: 520,
  damping: 24,
  mass: 0.55,
};

/**
 * Неоновая радио-точка активной дорожки / пункта выбора с упругим пружинным появлением.
 */
export const TrackRadioDot: React.FC<TrackRadioDotProps> = React.memo(({
  active,
  className,
}) => {
  const motionAllowed = useMotionAllowed();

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
