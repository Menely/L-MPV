import React from "react";
import * as m from "motion/react-m";
import type { PlayerTheme } from "../../../theme/liquidGlass/preferences";
import { useMotionAllowed } from "../../motion/useMotionAllowed";
import { resolveMorphTransition } from "../../common/morphIconPrimitives";
import { PLAY_PAUSE_MORPH_PATHS } from "./playPauseMorphPaths";

/** Симметрично-органичная кривая для плавного перетекания векторных контуров Play <-> Pause. */
const LIQUID_MORPH_EASE: [number, number, number, number] = [0.4, 0, 0.2, 1];

export interface PlayPauseMorphIconProps {
  /** Текущее состояние паузы (true = отображается логотип Play, false = Пауза). */
  paused: boolean;
  /** Активная тема интерфейса (единый сценарий «жидкого металла» во всех темах). */
  theme?: PlayerTheme;
  /** Размер SVG-иконки в пикселях (по умолчанию 32). */
  size?: number;
  /** Дополнительный CSS-класс. */
  className?: string;
}

/**
 * Анимированная кнопка-иконка Play <-> Pause на основе фирменного логотипа L-MPV.
 *
 * Использует единый во всех темах сценарий перетекания «жидкого металла»:
 * - Play -> Pause: внешняя волна и верхний лепесток опережающе втекают в ядро левой
 *   полосы паузы, пока внутренняя волна и треугольник разворачиваются в две полосы.
 * - Pause -> Play: основные полосы начинают трансформацию в волну и раскрывают центр
 *   треугольника, а внешняя волна и лепесток с микрозадержкой расцветают наружу.
 */
export const PlayPauseMorphIcon: React.FC<PlayPauseMorphIconProps> = React.memo(({
  paused,
  size = 32,
  className = "control-btn__app-play-icon",
}) => {
  const motionAllowed = useMotionAllowed();

  // В сторону Pause дуга и верхний лепесток уходят чуть быстрее (0.24с),
  // чтобы не создавать зубцов по краю; в сторону Play — чуть позже (задержка 0.03с).
  const accentTransition = resolveMorphTransition(
    motionAllowed,
    paused
      ? { duration: 0.27, delay: 0.03, ease: LIQUID_MORPH_EASE }
      : { duration: 0.24, ease: LIQUID_MORPH_EASE },
  );
  const bodyTransition = resolveMorphTransition(motionAllowed, {
    duration: 0.3,
    ease: LIQUID_MORPH_EASE,
  });

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="-0.5 -0.5 25 25"
      fill="currentColor"
      stroke="none"
      shapeRendering="geometricPrecision"
      className={className}
      aria-hidden="true"
    >
      {/* Внешняя дуга втекает в ядро левой полосы паузы */}
      <m.path
        initial={false}
        animate={{
          d: paused
            ? PLAY_PAUSE_MORPH_PATHS.outerWavePlay
            : PLAY_PAUSE_MORPH_PATHS.outerWavePause,
        }}
        transition={accentTransition}
      />

      {/* Верхний лепесток мягко сливается в верхнюю область левой полосы паузы */}
      <m.path
        initial={false}
        animate={{
          d: paused
            ? PLAY_PAUSE_MORPH_PATHS.topLobePlay
            : PLAY_PAUSE_MORPH_PATHS.topLobePause,
        }}
        transition={accentTransition}
      />

      {/* Внутренняя дуга выпрямляется в полноразмерный контур левой полосы паузы */}
      <m.path
        initial={false}
        animate={{
          d: paused
            ? PLAY_PAUSE_MORPH_PATHS.innerWavePlay
            : PLAY_PAUSE_MORPH_PATHS.innerWavePause,
        }}
        transition={bodyTransition}
      />

      {/* Полый треугольник Play раскрывается/закрывается в правую полосу паузы */}
      <m.path
        initial={false}
        fillRule="evenodd"
        clipRule="evenodd"
        animate={{
          d: paused
            ? PLAY_PAUSE_MORPH_PATHS.triPlay
            : PLAY_PAUSE_MORPH_PATHS.triPause,
        }}
        transition={bodyTransition}
      />
    </svg>
  );
});

PlayPauseMorphIcon.displayName = "PlayPauseMorphIcon";
