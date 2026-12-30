import React from "react";
import * as m from "motion/react-m";
import type { Transition } from "motion/react";
import { useFeatureMotionAllowed } from "../../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  resolveMorphTransition,
} from "../../common/morphIconPrimitives";

export interface PlaylistMorphIconProps {
  /** Whether the playlist/navigation drawer is currently open. */
  open: boolean;
  /** SVG icon size in pixels (default 18). */
  size?: number;
  /** Optional extra CSS class. */
  className?: string;
}

const PLAYLIST_SPRING: Transition = {
  type: "spring",
  stiffness: 440,
  damping: 24,
  mass: 0.68,
};

const LINE_MORPH: Transition = {
  duration: 0.22,
  ease: MORPH_EASE,
};

/**
 * Animated playlist icon (`ListVideo`):
 * when the drawer opens, the play indicator fills softly and shifts in,
 * while list bars frame the active queue cleanly.
 */
export const PlaylistMorphIcon: React.FC<PlaylistMorphIconProps> = React.memo(({
  open,
  size = 18,
  className,
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");
  const springTransition = resolveMorphTransition(motionAllowed, PLAYLIST_SPRING);
  const lineTransition = resolveMorphTransition(motionAllowed, LINE_MORPH);

  return (
    <MorphStrokeSvg size={size} strokeWidth={2.15} className={className}>
      <m.path
        initial={false}
        animate={{ d: open ? "M11 12H3" : "M12 12H3" }}
        transition={lineTransition}
      />
      <m.path
        initial={false}
        animate={{ d: open ? "M18.5 5H3" : "M16.5 5H3" }}
        transition={lineTransition}
      />
      <m.path
        initial={false}
        animate={{ d: open ? "M11 19H3" : "M12 19H3" }}
        transition={lineTransition}
      />
      <m.path
        d="M15.8 11.6l5.2 3.4-5.2 3.4v-6.8z"
        fill="currentColor"
        initial={false}
        animate={{
          x: open ? 0.7 : 0,
          fillOpacity: open ? 0.28 : 0,
        }}
        transition={springTransition}
      />
    </MorphStrokeSvg>
  );
});

PlaylistMorphIcon.displayName = "PlaylistMorphIcon";
