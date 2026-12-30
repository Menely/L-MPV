import { glassSurface } from "../../theme/liquidGlass/surfaceRoles";
import { useLayoutEffect, useRef } from "react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { formatTimeByMode, TimeFormatMode } from "../../utils/timeFormatUtils";
import { usePlayerProgress } from "../../contexts/PlayerStateContext";
import { useTranslation } from "../../i18n/LanguageContext";
import { useMotionAllowed } from "../motion/useMotionAllowed";
import { notifyLiquidGlassSync } from "../../theme/liquidGlass/LiquidGlassSync";
import { AnimatedTimeDigits } from "./time-display/AnimatedTimeDigits";
import "../../styles/player/controls/time-display.css";

export interface TimeDisplayProps {
  /** Additional CSS styling classes */
  className?: string;
  /** Active time display mode */
  timeFormat: TimeFormatMode;
  /** Handler to toggle time format on click */
  onCycleFormat: () => void;
  /** Current playback speed for calculating end time */
  speed?: number;
  /** Interactivity flag (if false, renders as a passive span without button role or tabIndex) */
  isInteractive?: boolean;
  glassLayout?: "capsule" | "classic";
}

const MODE_SWAP_DURATION = 0.18;
const MODE_SWAP_OFFSET_PX = 6;
const MODE_SWAP_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

/**
 * Interactive video playback time display component supporting click-to-cycle formats
 * and smooth per-digit roll transitions on time updates.
 */
export function TimeDisplay({
  className = "",
  timeFormat,
  onCycleFormat,
  speed = 1.0,
  isInteractive = true,
  glassLayout,
}: TimeDisplayProps) {
  const { dict, locale } = useTranslation();
  const { position, duration } = usePlayerProgress();
  const motionAllowed = useMotionAllowed();
  const formatted = formatTimeByMode(position, duration, timeFormat, speed, locale);
  const lastFormatRef = useRef<TimeFormatMode>(timeFormat);

  useLayoutEffect(() => {
    if (lastFormatRef.current === timeFormat) return;
    lastFormatRef.current = timeFormat;
    notifyLiquidGlassSync();
    return () => {
      queueMicrotask(notifyLiquidGlassSync);
    };
  }, [timeFormat]);

  const enterOffset = motionAllowed ? MODE_SWAP_OFFSET_PX : 0;
  const exitOffset = motionAllowed ? -MODE_SWAP_OFFSET_PX : 0;
  const swapDuration = motionAllowed ? MODE_SWAP_DURATION : 0;

  const content = (
    <span className="time-display__viewport">
      <AnimatePresence mode="popLayout" initial={false}>
        <m.span
          key={timeFormat}
          className="time-display__mode-slot"
          initial={{ opacity: 0, y: enterOffset }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: exitOffset }}
          transition={{ duration: swapDuration, ease: MODE_SWAP_EASE }}
        >
          <span className="time-display__full">
            <AnimatedTimeDigits
              text={formatted.full}
              positionSeconds={position}
              timeFormat={timeFormat}
              speed={speed}
            />
          </span>
          <span className="time-display__compact">
            <AnimatedTimeDigits
              text={formatted.compact}
              positionSeconds={position}
              timeFormat={timeFormat}
              speed={speed}
            />
          </span>
        </m.span>
      </AnimatePresence>
    </span>
  );

  const glass = glassSurface(glassLayout === "capsule" ? "bar-clock-capsule" : glassLayout === "classic" && "bar-clock-classic");
  if (!isInteractive) {
    return (
      <span {...glass} data-lg-mutation="text" className={`time-display ${className}`}>
        {content}
      </span>
    );
  }

  return (
    <span
      {...glass} data-lg-mutation="text" className={`time-display ${className}`}
      role="button"
      tabIndex={0}
      onClick={(e) => {
        e.stopPropagation();
        onCycleFormat();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          onCycleFormat();
        }
      }}
      title={dict.controls.timeFormatHint}
    >
      {content}
    </span>
  );
}
