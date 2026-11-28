import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useMotionAllowed } from "../../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  resolveMorphTransition,
  SVG_CENTER_ORIGIN,
} from "../../common/morphIconPrimitives";

export interface FullscreenMorphIconProps {
  /** Активен ли полноэкранный режим (true = скобки вывернуты внутрь, false = наружу). */
  isFullscreen: boolean;
  /** Размер SVG-иконки в пикселях (по умолчанию 20). */
  size?: number;
  /** Дополнительный CSS-класс. */
  className?: string;
}

const BRACKET_MORPH_TRANSITION: Transition = {
  duration: 0.3,
  ease: MORPH_EASE,
};
const FRAME_SPRING_TRANSITION: Transition = {
  type: "spring",
  stiffness: 440,
  damping: 22,
  mass: 0.7,
};

/** Таблица координат четырёх угловых скобок для состояний «внутрь» и «наружу». */
const BRACKET_CORNERS: ReadonlyArray<{ inside: string; outside: string }> = [
  { inside: "M 3.40 9.10 L 9.10 9.10 L 9.10 3.40", outside: "M 3.20 8.80 L 3.20 3.20 L 8.80 3.20" },
  { inside: "M 14.90 3.40 L 14.90 9.10 L 20.60 9.10", outside: "M 15.20 3.20 L 20.80 3.20 L 20.80 8.80" },
  { inside: "M 20.60 14.90 L 14.90 14.90 L 14.90 20.60", outside: "M 20.80 15.20 L 20.80 20.80 L 15.20 20.80" },
  { inside: "M 9.10 20.60 L 9.10 14.90 L 3.40 14.90", outside: "M 8.80 20.80 L 3.20 20.80 L 3.20 15.20" },
];

/**
 * Анимированная иконка полноэкранного режима:
 * четыре угловые скобки рамки экрана плавно выворачиваются наружу/внутрь (на 180°)
 * с упругим пружинным смыканием при входе и выходе из Fullscreen.
 */
export const FullscreenMorphIcon: React.FC<FullscreenMorphIconProps> = React.memo(({
  isFullscreen,
  size = 20,
  className = "control-btn__fullscreen-icon",
}) => {
  const motionAllowed = useMotionAllowed();
  const morphTransition = resolveMorphTransition(motionAllowed, BRACKET_MORPH_TRANSITION);
  const springTransition = resolveMorphTransition(motionAllowed, FRAME_SPRING_TRANSITION);

  return (
    <MorphStrokeSvg size={size} strokeWidth={2.45} className={className}>
      <m.g
        initial={false}
        animate={{ scale: isFullscreen ? 0.95 : 1 }}
        style={SVG_CENTER_ORIGIN}
        transition={springTransition}
      >
        {BRACKET_CORNERS.map(({ inside, outside }, idx) => (
          <m.path
            key={idx}
            initial={false}
            animate={{ d: isFullscreen ? inside : outside }}
            transition={morphTransition}
          />
        ))}
      </m.g>
    </MorphStrokeSvg>
  );
});

FullscreenMorphIcon.displayName = "FullscreenMorphIcon";
