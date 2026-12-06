import { formatTimeByMode, TimeFormatMode } from "../../utils/timeFormatUtils";
import { usePlayerProgress } from "../../contexts/PlayerStateContext";
import { useTranslation } from "../../i18n/LanguageContext";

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
}

/**
 * Interactive video playback time display component supporting click-to-cycle formats.
 */
export function TimeDisplay({
  className = "",
  timeFormat,
  onCycleFormat,
  speed = 1.0,
  isInteractive = true,
}: TimeDisplayProps) {
  const { dict, locale } = useTranslation();
  const { position, duration } = usePlayerProgress();
  const formatted = formatTimeByMode(position, duration, timeFormat, speed, locale);

  if (!isInteractive) {
    return (
      <span className={`time-display ${className}`}>
        <span className="time-display__full">
          {formatted.full}
        </span>
        <span className="time-display__compact">
          {formatted.compact}
        </span>
      </span>
    );
  }

  return (
    <span
      className={`time-display ${className}`}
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
      <span className="time-display__full">
        {formatted.full}
      </span>
      <span className="time-display__compact">
        {formatted.compact}
      </span>
    </span>
  );
}
