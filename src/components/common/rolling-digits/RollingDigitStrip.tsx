import { memo } from "react";
import "../../../styles/primitives/rolling-digits.css";

export interface DigitStripToken {
  kind: "static" | "digit";
  key: string;
  char: string;
}

interface RollingDigitStripProps {
  text: string;
  tokens: readonly DigitStripToken[];
  changed: ReadonlyMap<string, string>;
  direction: "up" | "down";
  tickId: number;
  motionAllowed: boolean;
  className?: string;
}

/**
 * Shared clipped vertical digit strip renderer used by both playback timers
 * and volume/speed readouts while preserving static separators and `tnum` alignment.
 */
export const RollingDigitStrip = memo(function RollingDigitStrip({
  text,
  tokens,
  changed,
  direction,
  tickId,
  motionAllowed,
  className = "",
}: RollingDigitStripProps) {
  return (
    <span className={`rolling-digits ${className}`.trim()} aria-label={text}>
      {tokens.map((token) => {
        if (token.kind === "static") {
          return (
            <span key={token.key} className="rolling-digits__static" aria-hidden="true">
              {token.char}
            </span>
          );
        }

        const prevChar = changed.get(token.key);
        const animateRoll = motionAllowed && prevChar !== undefined;

        return (
          <span key={token.key} className="rolling-digit-slot" aria-hidden="true">
            {animateRoll && (
              <span
                key={`prev-${tickId}-${token.key}`}
                className={`rolling-digit-slot__glyph rolling-digit-slot__glyph--prev rolling-digit-slot__glyph--exit-${direction}`}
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
                  ? `rolling-digit-slot__glyph rolling-digit-slot__glyph--enter-${direction}`
                  : "rolling-digit-slot__glyph"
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
