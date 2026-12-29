import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useFeatureMotionAllowed } from "../../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  resolveMorphTransition,
  SVG_CENTER_ORIGIN,
} from "../../common/morphIconPrimitives";

export interface SubtitlesMorphIconProps {
  /** Whether subtitles are currently enabled. */
  active: boolean;
  /** SVG icon size in pixels (default 18). */
  size?: number;
  /** Optional extra CSS class. */
  className?: string;
}

const FRAME_SPRING_TRANSITION: Transition = {
  type: "spring",
  stiffness: 460,
  damping: 24,
  mass: 0.65,
};
const LINE_MORPH_TRANSITION: Transition = {
  duration: 0.26,
  ease: MORPH_EASE,
};

/** Morphable text line coordinate table inside the subtitles frame (`active` / `disabled`). */
const SUBTITLE_LINES: ReadonlyArray<{ activeD: string; idleD: string }> = [
  { activeD: "M6.5 11.2H10.5", idleD: "M7.5 11.2H10.2" },
  { activeD: "M13.5 11.2H17.5", idleD: "M13.8 11.2H16.5" },
  { activeD: "M6.5 15H13.8", idleD: "M7.5 15H12.5" },
  { activeD: "M16.4 15H17.5", idleD: "M15.4 15H16.5" },
];

/**
 * Animated subtitles icon:
 * - When subtitles are active, the frame fills with semi-transparent accent and lines smoothly expand.
 * - When subtitles are off, the fill fades away and lines contract and dim.
 */
export const SubtitlesMorphIcon: React.FC<SubtitlesMorphIconProps> = React.memo(({
  active,
  size = 18,
  className,
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");
  const springTransition = resolveMorphTransition(motionAllowed, FRAME_SPRING_TRANSITION);
  const lineTransition = resolveMorphTransition(motionAllowed, LINE_MORPH_TRANSITION);

  return (
    <MorphStrokeSvg size={size} strokeWidth={2.05} className={className}>
      <m.g
        initial={false}
        animate={{ scale: 1 }}
        transition={springTransition}
        style={SVG_CENTER_ORIGIN}
      >
        <m.rect
          x={2.5}
          y={4.5}
          width={19}
          height={15}
          rx={2.5}
          fill="currentColor"
          initial={false}
          animate={{ fillOpacity: active ? 0.16 : 0 }}
          transition={lineTransition}
        />

        {SUBTITLE_LINES.map(({ activeD, idleD }, idx) => (
          <m.path
            key={idx}
            initial={false}
            animate={{
              d: active ? activeD : idleD,
              opacity: active ? 1 : 0.55,
            }}
            transition={lineTransition}
          />
        ))}
      </m.g>
    </MorphStrokeSvg>
  );
});

SubtitlesMorphIcon.displayName = "SubtitlesMorphIcon";
