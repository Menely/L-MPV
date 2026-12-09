import { memo } from "react";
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
    <span className="time-digits" aria-label={text}>
      {tokens.map((token) => {
        if (token.kind === "static") {
          return (
            <span key={token.key} className="time-digits__static" aria-hidden="true">
              {token.char}
            </span>
          );
        }

        const prevChar = changed.get(token.key);
        const animateRoll = motionAllowed && prevChar !== undefined;

        return (
          <span key={token.key} className="time-digit-slot" aria-hidden="true">
            {animateRoll && (
              <span
                key={`prev-${tickId}-${token.key}`}
                className={`time-digit-slot__glyph time-digit-slot__glyph--prev time-digit-slot__glyph--exit-${direction}`}
                onAnimationEnd={(e) => {
                  e.currentTarget.hidden = true;
                }}
              >
                {prevChar}
              </span>
            )}
            <span
              key={animateRoll ? `next-${tickId}-${token.key}` : `rest-${token.key}`}
              className={
                animateRoll
                  ? `time-digit-slot__glyph time-digit-slot__glyph--enter-${direction}`
                  : "time-digit-slot__glyph"
              }
            >
              {token.char}
            </span>
          </span>
        );
      })}
    </span>
  );
});
