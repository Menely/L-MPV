import React, { useEffect, useRef } from "react";
import * as m from "motion/react-m";
import { useAnimationControls, type Variants } from "motion/react";
import { useFeatureMotionAllowed } from "../../motion/useMotionAllowed";
import {
  MORPH_EASE,
  MorphStrokeSvg,
  SVG_CENTER_ORIGIN,
} from "../../common/morphIconPrimitives";

export interface CameraShutterMorphIconProps {
  /** Counter incremented when a screenshot capture starts. */
  triggerKey?: number;
  /** Counter incremented when the captured frame arrives and enters the camera lens. */
  receiveKey?: number;
  /** SVG icon size in pixels (default 18). */
  size?: number;
  /** Optional extra CSS class. */
  className?: string;
}

const SHUTTER_TIMING = {
  duration: 0.34,
  times: [0, 0.3, 1],
  ease: MORPH_EASE,
};

const RECEIVE_TIMING = {
  duration: 0.38,
  times: [0, 0.35, 0.72, 1],
  ease: MORPH_EASE,
};

const bodyVariants: Variants = {
  rest: { scale: 1, y: 0 },
  pulse: {
    scale: [1, 0.87, 1],
    y: 0,
    transition: SHUTTER_TIMING,
  },
  receive: {
    scale: [1, 1.24, 0.94, 1],
    y: [0, 1.6, -0.5, 0],
    transition: RECEIVE_TIMING,
  },
};

const lensVariants: Variants = {
  rest: { scale: 1, fillOpacity: 0 },
  pulse: {
    scale: [1, 0.45, 1],
    fillOpacity: [0, 0.5, 0],
    transition: SHUTTER_TIMING,
  },
  receive: {
    scale: [1, 1.55, 0.72, 1],
    fillOpacity: [0, 0.78, 0.32, 0],
    transition: RECEIVE_TIMING,
  },
};

const flashVariants: Variants = {
  rest: { opacity: 0, scale: 0.4 },
  pulse: {
    opacity: [0, 1, 0],
    scale: [0.4, 1.35, 0.4],
    transition: SHUTTER_TIMING,
  },
  receive: {
    opacity: [0, 1, 0.4, 0],
    scale: [0.5, 1.5, 1.0, 0.4],
    transition: RECEIVE_TIMING,
  },
};

/**
 * Animated screenshot icon (`Camera`):
 * - `pulse` (capture start): camera chassis recoils while the diaphragm contracts;
 * - `receive` (frame lands in the icon): lens dilates to absorb the frame with a spring cushion.
 */
export const CameraShutterMorphIcon: React.FC<CameraShutterMorphIconProps> = React.memo(({
  triggerKey = 0,
  receiveKey = 0,
  size = 18,
  className,
}) => {
  const motionAllowed = useFeatureMotionAllowed("iconMorph");
  const controls = useAnimationControls();
  const prevTriggerRef = useRef(triggerKey);
  const prevReceiveRef = useRef(receiveKey);

  useEffect(() => {
    if (triggerKey <= 0 || triggerKey === prevTriggerRef.current) {
      prevTriggerRef.current = triggerKey;
      return;
    }
    prevTriggerRef.current = triggerKey;
    controls.stop();
    controls.set("rest");
    if (motionAllowed) void controls.start("pulse");
  }, [triggerKey, motionAllowed, controls]);

  useEffect(() => {
    if (receiveKey <= 0 || receiveKey === prevReceiveRef.current) {
      prevReceiveRef.current = receiveKey;
      return;
    }
    prevReceiveRef.current = receiveKey;
    controls.stop();
    controls.set("rest");
    if (motionAllowed) void controls.start("receive");
  }, [receiveKey, motionAllowed, controls]);

  useEffect(() => () => controls.stop(), [controls]);

  return (
    <MorphStrokeSvg size={size} strokeWidth={2.15} viewBox="-0.5 -0.5 25 25" className={className}>
      <m.g
        initial="rest"
        animate={controls}
        variants={bodyVariants}
        style={SVG_CENTER_ORIGIN}
      >
        <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
        <m.circle
          cx={12}
          cy={13}
          r={3}
          fill="currentColor"
          variants={lensVariants}
          style={{ transformOrigin: "12px 13px", transformBox: "view-box" }}
        />
        <m.circle
          cx={18.2}
          cy={9.8}
          r={1.15}
          fill="currentColor"
          stroke="none"
          variants={flashVariants}
          style={{ transformOrigin: "18.2px 9.8px", transformBox: "view-box" }}
        />
      </m.g>
    </MorphStrokeSvg>
  );
});

CameraShutterMorphIcon.displayName = "CameraShutterMorphIcon";
