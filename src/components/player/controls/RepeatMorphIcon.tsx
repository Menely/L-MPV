import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useMotionAllowed } from "../../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  resolveMorphTransition,
  SVG_CENTER_ORIGIN,
  useStepCounter,
} from "../../common/morphIconPrimitives";

export interface RepeatMorphIconProps {
  /** Режим повтора: `0` — выключен, `1` — повтор одного файла, `2` — повтор всего плейлиста. */
  mode: 0 | 1 | 2;
  /** Размер SVG-иконки в пикселях (по умолчанию 18). */
  size?: number;
  /** Дополнительный CSS-класс. */
  className?: string;
}

const CYCLE_SPIN_TRANSITION: Transition = {
  duration: 0.38,
  ease: MORPH_EASE,
};
const BADGE_SPRING_TRANSITION: Transition = {
  type: "spring",
  stiffness: 460,
  damping: 24,
  mass: 0.65,
};

const REPEAT_CYCLE_PATHS = [
  "M17 2l4 4-4 4",
  "M3 11v-2a4 4 0 0 1 4-4h14",
  "M7 22l-4-4 4-4",
  "M21 13v2a4 4 0 0 1-4 4H3",
] as const;

/**
 * Анимированная иконка режима повтора (`Off -> Repeat One -> Repeat All`):
 * - При каждом переключении симметричные стрелки цикла плавно проворачиваются на 180°.
 * - Для `mode === 1` в центре проявляется упругая цифра `1`.
 * - Для `mode === 2` в центре появляется аккуратная точка индикации повтора всего списка.
 */
export const RepeatMorphIcon: React.FC<RepeatMorphIconProps> = React.memo(({
  mode,
  size = 18,
  className,
}) => {
  const motionAllowed = useMotionAllowed();
  const cycleTurns = useStepCounter(mode);
  const spinTransition = resolveMorphTransition(motionAllowed, CYCLE_SPIN_TRANSITION);
  const badgeTransition = resolveMorphTransition(motionAllowed, BADGE_SPRING_TRANSITION);

  return (
    <MorphStrokeSvg size={size} strokeWidth={2.05} className={className}>
      {/* Симметричные стрелки цикла */}
      <m.g
        initial={false}
        animate={{
          rotate: cycleTurns * 180,
          scale: mode !== 0 ? 1 : 0.96,
        }}
        transition={spinTransition}
        style={SVG_CENTER_ORIGIN}
      >
        {REPEAT_CYCLE_PATHS.map((d, idx) => (
          <path key={idx} d={d} />
        ))}
      </m.g>

      {/* Цифра "1" для режима повтора одного файла */}
      <m.g
        initial={false}
        animate={{
          opacity: mode === 1 ? 1 : 0,
          scale: mode === 1 ? 1 : 0.35,
        }}
        transition={badgeTransition}
        style={SVG_CENTER_ORIGIN}
      >
        <path d="M10.7 10.1L12.3 8.8v6.4" />
        <path d="M10.6 15.2h3.1" />
      </m.g>

      {/* Центральный индикатор для режима повтора всего плейлиста */}
      <m.circle
        cx={12}
        cy={12}
        r={1.45}
        fill="currentColor"
        stroke="none"
        initial={false}
        animate={{
          opacity: mode === 2 ? 1 : 0,
          scale: mode === 2 ? 1 : 0.2,
        }}
        transition={badgeTransition}
        style={SVG_CENTER_ORIGIN}
      />
    </MorphStrokeSvg>
  );
});

RepeatMorphIcon.displayName = "RepeatMorphIcon";
