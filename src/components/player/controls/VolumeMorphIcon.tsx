import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useFeatureMotionAllowed } from "../../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  resolveMorphTransition,
} from "../../common/morphIconPrimitives";

export interface VolumeMorphIconProps {
  /** Current volume level (0..150). At 0 — Mute state. */
  volume: number;
  /** SVG icon size in pixels (default 19). */
  size?: number;
  /** Optional extra CSS class. */
  className?: string;
}

const MORPH_SPRING: Transition = {
  type: "spring",
  stiffness: 420,
  damping: 26,
  mass: 0.7,
};
const WAVE_TRANSITION: Transition = {
  duration: 0.28,
  ease: MORPH_EASE,
};

/**
 * Contour of the monolithic speaker horn.
 * Remains a stationary anchor of the composition, subtly gaining density during active sound.
 */
const SPEAKER_HORN_PATH =
  "M 11.2 4.8 L 6.2 8.8 H 2.8 C 2.14 8.8 1.6 9.34 1.6 10.0 V 14.0 C 1.6 14.66 2.14 15.2 2.8 15.2 H 6.2 L 11.2 19.2 Z";

/**
 * Computes a pair of cubic Bezier curves for the right side of the sound icon:
 * - At `volume === 0` (Mute): the two sound arcs cross in midair and straighten into a crisp `×` cross.
 * - At `volume > 0`: the cross unweaves into elastic sound waves whose radius and aperture
 *   grow smoothly as volume increases (up to 150% Boost mode).
 */
function computeVolumeWavePaths(volume: number): {
  innerPath: string;
  outerPath: string;
  outerOpacity: number;
} {
  const clamped = Math.max(0, Math.min(150, volume));

  if (clamped <= 0) {
    return {
      innerPath: "M 15.80 9.10 C 17.80 11.03 19.80 12.97 21.80 14.90",
      outerPath: "M 21.80 9.10 C 19.80 11.03 17.80 12.97 15.80 14.90",
      outerOpacity: 1,
    };
  }

  const tInner = Math.min(1, Math.max(0, (clamped - 1) / 64));
  const ix = (14.8 + tInner * 0.7).toFixed(2);
  const iyTop = (9.5 - tInner * 1.1).toFixed(2);
  const iyBot = (14.5 + tInner * 1.1).toFixed(2);
  const icx = (16.5 + tInner * 1.6).toFixed(2);
  const icyTop = (10.7 - tInner * 0.45).toFixed(2);
  const icyBot = (13.3 + tInner * 0.45).toFixed(2);

  const innerPath = `M ${ix} ${iyTop} C ${icx} ${icyTop} ${icx} ${icyBot} ${ix} ${iyBot}`;

  const tOuter = Math.min(1.22, Math.max(0, (clamped - 22) / 78));
  const ox = (17.2 + tOuter * 1.65).toFixed(2);
  const oyTop = (7.2 - tOuter * 2.0).toFixed(2);
  const oyBot = (16.8 + tOuter * 2.0).toFixed(2);
  const ocx = (19.6 + tOuter * 3.1).toFixed(2);
  const ocyTop = (9.6 - tOuter * 0.9).toFixed(2);
  const ocyBot = (14.4 + tOuter * 0.9).toFixed(2);

  const outerPath = `M ${ox} ${oyTop} C ${ocx} ${ocyTop} ${ocx} ${ocyBot} ${ox} ${oyBot}`;
  const outerOpacity =
    clamped < 25 ? 0 : Math.min(1, 0.25 + ((clamped - 25) / 40) * 0.75);

  return { innerPath, outerPath, outerOpacity };
}

/**
 * Animated sound and Mute icon:
 * - Monolithic speaker horn stays in place with a light elastic response.
 * - To the right of the horn, sound waves smoothly grow as volume increases.
 * - When muted, two sound arcs cross and morph into an `×`.
 */
export const VolumeMorphIcon: React.FC<VolumeMorphIconProps> = React.memo(({
  volume,
  size = 19,
  className,
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");
  const isMuted = volume <= 0;
  const isBoosted = volume > 100;

  const { innerPath, outerPath, outerOpacity } = computeVolumeWavePaths(volume);

  const pathTransition = resolveMorphTransition(motionAllowed, WAVE_TRANSITION);
  const hornTransition = resolveMorphTransition(motionAllowed, MORPH_SPRING);

  return (
    <MorphStrokeSvg size={size} strokeWidth={2.35} className={className}>
      {/* Monolithic speaker horn */}
      <m.path
        d={SPEAKER_HORN_PATH}
        fill="currentColor"
        initial={false}
        animate={{
          fillOpacity: isMuted ? 0.1 : isBoosted ? 0.32 : 0.22,
          x: isMuted ? -0.35 : 0,
          scale: isBoosted ? 1.04 : 1,
        }}
        style={{ transformOrigin: "6.5px 12px", transformBox: "view-box" }}
        transition={hornTransition}
      />

      {/* Inner sound arc <-> First cross diagonal (\) */}
      <m.path
        initial={false}
        animate={{ d: innerPath }}
        transition={pathTransition}
      />

      {/* Outer sound arc <-> Second cross diagonal (/) */}
      <m.path
        initial={false}
        animate={{
          d: outerPath,
          opacity: outerOpacity,
        }}
        transition={pathTransition}
      />
    </MorphStrokeSvg>
  );
});

VolumeMorphIcon.displayName = "VolumeMorphIcon";
