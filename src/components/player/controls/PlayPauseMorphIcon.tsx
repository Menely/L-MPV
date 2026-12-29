import React from "react";
import * as m from "motion/react-m";
import type { PlayerTheme } from "../../../theme/liquidGlass/preferences";
import { useFeatureMotionAllowed } from "../../motion/useMotionAllowed";
import { resolveMorphTransition } from "../../common/morphIconPrimitives";
import { PLAY_PAUSE_MORPH_PATHS } from "./playPauseMorphPaths";

/** Symmetrically organic curve for smooth Play <-> Pause vector contour morphing. */
const LIQUID_MORPH_EASE: [number, number, number, number] = [0.4, 0, 0.2, 1];

export interface PlayPauseMorphIconProps {
  /** Current paused state (true = Play logo shown, false = Pause). */
  paused: boolean;
  /** Active UI theme (unified "liquid metal" choreography across all themes). */
  theme?: PlayerTheme;
  /** SVG icon size in pixels (default 32). */
  size?: number;
  /** Optional extra CSS class. */
  className?: string;
}

/**
 * Animated Play <-> Pause icon button based on the signature L-MPV logo.
 *
 * Uses a unified "liquid metal" morphing choreography across all themes:
 * - Play -> Pause: outer wave and top lobe lead by flowing into the core of the left
 *   pause bar while the inner wave and triangle unfold into the two bars.
 * - Pause -> Play: main bars begin transforming into the wave and opening the center
 *   of the triangle, while the outer wave and lobe bloom outward with a micro-delay.
 */
export const PlayPauseMorphIcon: React.FC<PlayPauseMorphIconProps> = React.memo(({
  paused,
  size = 32,
  className = "control-btn__app-play-icon",
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");

  // Toward Pause, outer arc and top lobe retract slightly faster (0.24s)
  // to avoid edge jaggies; toward Play, slightly later (0.03s delay).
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
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="none"
      shapeRendering="auto"
      className={className}
      aria-hidden="true"
      style={{ overflow: "visible", shapeRendering: "auto" }}
    >
      {/* Outer arc flows into the core of the left pause bar */}
      <m.path
        initial={false}
        animate={{
          d: paused
            ? PLAY_PAUSE_MORPH_PATHS.outerWavePlay
            : PLAY_PAUSE_MORPH_PATHS.outerWavePause,
        }}
        transition={accentTransition}
      />

      {/* Top lobe softly merges into the upper region of the left pause bar */}
      <m.path
        initial={false}
        animate={{
          d: paused
            ? PLAY_PAUSE_MORPH_PATHS.topLobePlay
            : PLAY_PAUSE_MORPH_PATHS.topLobePause,
        }}
        transition={accentTransition}
      />

      {/* Inner arc straightens into the full contour of the left pause bar */}
      <m.path
        initial={false}
        animate={{
          d: paused
            ? PLAY_PAUSE_MORPH_PATHS.innerWavePlay
            : PLAY_PAUSE_MORPH_PATHS.innerWavePause,
        }}
        transition={bodyTransition}
      />

      {/* Hollow Play triangle opens/closes into the right pause bar */}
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
