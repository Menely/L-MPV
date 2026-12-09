import { memo } from "react";
import { RollingDigitStrip } from "./rolling-digits/RollingDigitStrip";
import { useNumericDigitRoll } from "./rolling-digits/useNumericDigitRoll";

interface RollingDigitsProps {
  /** Formatted readout text (e.g., `"85%"`, `"1.25x"`). */
  text: string;
  /** Numeric value used to determine upward vs. downward roll direction. */
  value: number;
  /** Optional extra CSS class on the outer container. */
  className?: string;
}

/**
 * Renders a numeric readout with clipped vertical digit transitions on value changes
 * while keeping punctuation, decimal separators, and units aligned.
 */
export const RollingDigits = memo(function RollingDigits({
  text,
  value,
  className = "",
}: RollingDigitsProps) {
  const { tokens, changed, direction, tickId, motionAllowed } = useNumericDigitRoll(
    text,
    value,
  );

  return (
    <RollingDigitStrip
      text={text}
      tokens={tokens}
      changed={changed}
      direction={direction}
      tickId={tickId}
      motionAllowed={motionAllowed}
      className={className}
    />
  );
});
