import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useMotionAllowed } from "../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  resolveMorphTransition,
  SVG_CENTER_ORIGIN,
} from "./morphIconPrimitives";

export interface ChevronMorphIconProps {
  /** Свёрнута ли секция в данный момент. */
  collapsed: boolean;
  /** Режим ориентации в свёрнутом состоянии: `"down-right"` (-90°) или `"down-up"` (180°). */
  mode?: "down-right" | "down-up";
  /** Размер SVG-иконки в пикселях (по умолчанию 16). */
  size?: number;
  /** Толщина линий обводки (по умолчанию 2.15). */
  strokeWidth?: number;
  /** Дополнительный CSS-класс. */
  className?: string;
}

const CHEVRON_TRANSITION: Transition = {
  duration: 0.2,
  ease: MORPH_EASE,
};

/**
 * Плавный поворотный шеврон для сворачиваемых секций и списков,
 * автоматически учитывающий глобальный флаг `html.no-animations`.
 */
export const ChevronMorphIcon: React.FC<ChevronMorphIconProps> = React.memo(({
  collapsed,
  mode = "down-right",
  size = 16,
  strokeWidth = 2.15,
  className,
}) => {
  const motionAllowed = useMotionAllowed();
  const rotate = collapsed ? (mode === "down-up" ? 180 : -90) : 0;

  return (
    <MorphStrokeSvg
      size={size}
      strokeWidth={strokeWidth}
      className={className}
      style={{ display: "block" }}
    >
      <m.g
        initial={false}
        animate={{ rotate }}
        transition={resolveMorphTransition(motionAllowed, CHEVRON_TRANSITION)}
        style={SVG_CENTER_ORIGIN}
      >
        <path d="m6 9 6 6 6-6" />
      </m.g>
    </MorphStrokeSvg>
  );
});

ChevronMorphIcon.displayName = "ChevronMorphIcon";
