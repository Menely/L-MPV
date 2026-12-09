import { memo } from "react";
import { RollingDigitStrip } from "../../common/rolling-digits/RollingDigitStrip";
import { useTimeDigitRoll } from "./useTimeDigitRoll";
import type { TimeFormatMode } from "../../../utils/timeFormatUtils";

interface AnimatedTimeDigitsProps {
  text: string;
  positionSeconds: number;
  timeFormat: TimeFormatMode;
  speed?: number;
}

/**
 * Renders a formatted playback timer with clipped vertical digit transitions
 * on natural second/minute/hour rollovers while keeping static delimiters fixed.
 */
export const AnimatedTimeDigits = memo(function AnimatedTimeDigits({
  text,
  positionSeconds,
  timeFormat,
  speed = 1.0,
}: AnimatedTimeDigitsProps) {
  const { tokens, changed, direction, tickId, motionAllowed } = useTimeDigitRoll(
    text,
    positionSeconds,
    timeFormat,
    speed,
  );

  return (
    <RollingDigitStrip
      text={text}
      tokens={tokens}
      changed={changed}
      direction={direction}
      tickId={tickId}
      motionAllowed={motionAllowed}
    />
  );
});
