import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useMotionAllowed } from "../../motion/useMotionAllowed";
import {
  MorphStrokeSvg,
  resolveMorphTransition,
  SVG_CENTER_ORIGIN,
  useStepCounter,
} from "../../common/morphIconPrimitives";

export interface ShuffleMorphIconProps {
  /** Счётчик запусков перемешивания для срабатывания перекрёстного переплетения стрелок. */
  triggerKey?: number;
  /** Размер SVG-иконки в пикселях (по умолчанию 18). */
  size?: number;
  /** Дополнительный CSS-класс. */
  className?: string;
}

const SHUFFLE_SPRING: Transition = {
  type: "spring",
  stiffness: 380,
  damping: 22,
  mass: 0.72,
};

const SHUFFLE_PATHS = [
  "M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22",
  "m18 2 4 4-4 4",
  "M2 6h1.9c1.5 0 2.9.9 3.6 2.2",
  "M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8",
  "m18 14 4 4-4 4",
] as const;

const shouldCountShuffle = (prev: number, next: number) =>
  next > 0 && next !== prev;

/**
 * Анимированная иконка перемешивания (`Shuffle`):
 * при каждом клике переплетённые стрелки зеркально меняются местами
 * сквозь центральную ось симметрии с упругим пружинным импульсом.
 */
export const ShuffleMorphIcon: React.FC<ShuffleMorphIconProps> = React.memo(({
  triggerKey = 0,
  size = 18,
  className,
}) => {
  const motionAllowed = useMotionAllowed();
  const steps = useStepCounter(triggerKey, shouldCountShuffle);
  const flipped = steps % 2 === 1;

  return (
    <MorphStrokeSvg size={size} strokeWidth={2.05} className={className}>
      <m.g
        initial={false}
        animate={{ scaleY: flipped ? -1 : 1 }}
        transition={resolveMorphTransition(motionAllowed, SHUFFLE_SPRING)}
        style={SVG_CENTER_ORIGIN}
      >
        {SHUFFLE_PATHS.map((d, idx) => (
          <path key={idx} d={d} />
        ))}
      </m.g>
    </MorphStrokeSvg>
  );
});

ShuffleMorphIcon.displayName = "ShuffleMorphIcon";
