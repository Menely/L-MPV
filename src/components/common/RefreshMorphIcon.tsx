import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useMotionAllowed } from "../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  resolveMorphTransition,
  SVG_CENTER_ORIGIN,
  useStepCounter,
} from "./morphIconPrimitives";

export interface RefreshMorphIconProps {
  /** Выполняется ли фоновое обновление/анализ прямо сейчас. */
  spinning?: boolean;
  /** Счётчик кликов для гарантированного запуска полного оборота 360° даже при мгновенном обновлении. */
  triggerKey?: number;
  /** Размер SVG-иконки в пикселях (по умолчанию 16). */
  size?: number;
  /** Дополнительный CSS-класс. */
  className?: string;
  /** Дополнительные инлайн-стили SVG-элемента. */
  style?: React.CSSProperties;
  /** Толщина обводки (по умолчанию 2.15). */
  strokeWidth?: number;
}

const SPIN_CLICK_TRANSITION: Transition = {
  duration: 0.55,
  ease: MORPH_EASE,
};

const REFRESH_ARCS = [
  "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8",
  "M21 3v5h-5",
  "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16",
  "M8 16H3v5",
] as const;

const shouldCountTrigger = (prev: number, next: number) =>
  next > 0 && next !== prev;

/**
 * Анимированная иконка обновления / пересканирования (`RefreshCw`):
 * - При одиночном клике совершает один плавный соосный оборот на 360°.
 * - При `spinning === true` непрерывно вращается через CSS-класс и мгновенно останавливается при сбросе.
 */
export const RefreshMorphIcon: React.FC<RefreshMorphIconProps> = React.memo(({
  spinning = false,
  triggerKey = 0,
  size = 16,
  className,
  style,
  strokeWidth = 2.15,
}) => {
  const motionAllowed = useMotionAllowed();
  const clickTurns = useStepCounter(triggerKey, shouldCountTrigger);
  const isSpinning = spinning && motionAllowed;

  return (
    <MorphStrokeSvg
      size={size}
      strokeWidth={strokeWidth}
      className={`${className || ""} ${isSpinning ? "refresh-morph-icon--spinning" : ""}`.trim()}
      style={{ display: "block", ...style }}
    >
      <m.g
        initial={false}
        animate={{ rotate: clickTurns * 360 }}
        transition={resolveMorphTransition(motionAllowed, SPIN_CLICK_TRANSITION)}
        style={SVG_CENTER_ORIGIN}
      >
        {REFRESH_ARCS.map((d, idx) => (
          <path key={idx} d={d} />
        ))}
      </m.g>
    </MorphStrokeSvg>
  );
});

RefreshMorphIcon.displayName = "RefreshMorphIcon";
