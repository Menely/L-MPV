import React, { useEffect, useRef, useState } from "react";
import * as m from "motion/react-m";
import type { Transition, Variants } from "motion/react";
import { useFeatureMotionAllowed } from "../../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  resolveMorphTransition,
  useImpulseVariantControls,
} from "../../common/morphIconPrimitives";

export interface AudioLinesMorphIconProps {
  /** Whether the audio tracks popover is open. */
  open?: boolean;
  /** Active audio track identifier — triggers a wave ripple when cycling tracks. */
  trackKey?: number | string | null;
  /** SVG icon size in pixels (default 18). */
  size?: number;
  /** Optional extra CSS class. */
  className?: string;
}

const BAR_MORPH_BASE: Transition = {
  duration: 0.24,
  ease: MORPH_EASE,
};

const RIPPLE_TIMING = {
  duration: 0.36,
  times: [0, 0.38, 1],
  ease: MORPH_EASE,
};

/** Paired resting and active-popover equalizer bar coordinates (`x = 2, 6, 10, 14, 18, 22`). */
const AUDIO_BARS: ReadonlyArray<{ x: number; idleD: string; openD: string }> = [
  { x: 2, idleD: "M2 10v3", openD: "M2 8v8" },
  { x: 6, idleD: "M6 6v11", openD: "M6 4v15" },
  { x: 10, idleD: "M10 3v18", openD: "M10 7v10" },
  { x: 14, idleD: "M14 8v7", openD: "M14 3v17" },
  { x: 18, idleD: "M18 5v13", openD: "M18 8v8" },
  { x: 22, idleD: "M22 10v3", openD: "M22 6v11" },
];

/**
 * Animated audio tracks icon (`AudioLines`):
 * - Rearranges equalizer bar heights when the audio popover opens.
 * - Ripples harmoniously across the bars whenever the active audio track switches.
 */
export const AudioLinesMorphIcon: React.FC<AudioLinesMorphIconProps> = React.memo(({
  open = false,
  trackKey = null,
  size = 18,
  className,
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");
  const [trackSteps, setTrackSteps] = useState(0);
  const prevTrackRef = useRef(trackKey);

  useEffect(() => {
    if (trackKey !== prevTrackRef.current) {
      if (prevTrackRef.current !== null && trackKey !== null) {
        setTrackSteps((prev) => prev + 1);
      }
      prevTrackRef.current = trackKey;
    }
  }, [trackKey]);

  const controls = useImpulseVariantControls(trackSteps, motionAllowed);

  return (
    <MorphStrokeSvg size={size} strokeWidth={2.15} className={className}>
      <m.g initial="rest" animate={controls}>
        {AUDIO_BARS.map(({ x, idleD, openD }, idx) => {
          const barVariants: Variants = {
            rest: { scaleY: 1 },
            pulse: {
              scaleY: [1, idx % 2 === 0 ? 1.24 : 0.64, 1],
              transition: {
                ...RIPPLE_TIMING,
                delay: idx * 0.025,
              },
            },
          };

          return (
            <m.path
              key={idx}
              initial={false}
              animate={{ d: open ? openD : idleD }}
              variants={barVariants}
              transition={resolveMorphTransition(motionAllowed, {
                ...BAR_MORPH_BASE,
                delay: motionAllowed ? idx * 0.018 : 0,
              })}
              style={{ transformOrigin: `${x}px 12px`, transformBox: "view-box" }}
            />
          );
        })}
      </m.g>
    </MorphStrokeSvg>
  );
});

AudioLinesMorphIcon.displayName = "AudioLinesMorphIcon";
