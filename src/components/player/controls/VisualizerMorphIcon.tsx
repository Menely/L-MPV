import React from "react";
import * as m from "motion/react-m";
import type { Transition, Variants } from "motion/react";
import { useFeatureMotionAllowed } from "../../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  resolveMorphTransition,
  SVG_CENTER_ORIGIN,
  useImpulseVariantControls,
} from "../../common/morphIconPrimitives";

export interface VisualizerMorphIconProps {
  /** Whether the audio visualizer is enabled. */
  active: boolean;
  /** Counter incremented when visualizer mode cycles via right-click. */
  triggerKey?: number;
  /** SVG icon size in pixels (default 18). */
  size?: number;
  /** Optional extra CSS class. */
  className?: string;
}

const WAVE_PATHS = {
  idle: "M2 13a2 2 0 0 0 2-2V8.5a2 2 0 0 1 4 0v7a2 2 0 0 0 4 0V7.5a2 2 0 0 1 4 0v8.5a2 2 0 0 0 4 0v-3a2 2 0 0 1 2-2",
  active: "M2 13a2 2 0 0 0 2-2V7a2 2 0 0 1 4 0v13a2 2 0 0 0 4 0V4a2 2 0 0 1 4 0v13a2 2 0 0 0 4 0v-4a2 2 0 0 1 2-2",
} as const;

const WAVE_MORPH: Transition = {
  duration: 0.28,
  ease: MORPH_EASE,
};

const cycleVariants: Variants = {
  rest: { scaleY: 1 },
  pulse: {
    scaleY: [1, 1.18, 0.92, 1],
    transition: {
      duration: 0.36,
      times: [0, 0.32, 0.68, 1],
      ease: MORPH_EASE,
    },
  },
};

/**
 * Animated visualizer waveform icon (`AudioWaveform`):
 * morphs between calm low-amplitude resting waves and tall active peaks
 * when toggled, plus pulses smoothly when cycling visualizer styles.
 */
export const VisualizerMorphIcon: React.FC<VisualizerMorphIconProps> = React.memo(({
  active,
  triggerKey = 0,
  size = 18,
  className,
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");
  const controls = useImpulseVariantControls(triggerKey, motionAllowed);
  const morphTransition = resolveMorphTransition(motionAllowed, WAVE_MORPH);

  return (
    <MorphStrokeSvg size={size} strokeWidth={2.15} viewBox="-0.5 -0.5 25 25" className={className}>
      <m.g
        initial="rest"
        animate={controls}
        variants={cycleVariants}
        style={SVG_CENTER_ORIGIN}
      >
        <m.path
          initial={false}
          animate={{
            d: active ? WAVE_PATHS.active : WAVE_PATHS.idle,
            opacity: active ? 1 : 0.72,
          }}
          transition={morphTransition}
        />
      </m.g>
    </MorphStrokeSvg>
  );
});

VisualizerMorphIcon.displayName = "VisualizerMorphIcon";
