export interface NumericDigitToken {
  kind: "static" | "digit";
  key: string;
  char: string;
}

const DIGIT_RE = /^[0-9]$/;
const DECIMAL_RE = /^[.,]$/;

/**
 * Splits a numeric readout (such as `"85%"`, `"100%"`, `"1.25x"`) into aligned
 * digit slots and static symbols.
 * Integer digits align right-to-left (`i0` = ones, `i1` = tens, ...) and
 * fractional digits after a decimal separator align left-to-right (`f0`, `f1`, ...)
 * so transitions like `"95%" -> "100%"` or `"1.25x" -> "1.5x"` only animate
 * places whose value actually changed.
 */
export function tokenizeNumericText(text: string): NumericDigitToken[] {
  if (!text) return [];

  let decimalPos = -1;
  for (let i = 0; i < text.length; i += 1) {
    if (DECIMAL_RE.test(text[i])) {
      decimalPos = i;
      break;
    }
  }

  let intDigitCount = 0;
  const intEnd = decimalPos >= 0 ? decimalPos : text.length;
  for (let i = 0; i < intEnd; i += 1) {
    if (DIGIT_RE.test(text[i])) {
      intDigitCount += 1;
    }
  }

  const tokens: NumericDigitToken[] = [];
  let seenIntDigits = 0;
  let seenFracDigits = 0;
  let staticIndex = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (!DIGIT_RE.test(ch)) {
      tokens.push({
        kind: "static",
        key: `s-${staticIndex}`,
        char: ch,
      });
      staticIndex += 1;
      continue;
    }

    if (decimalPos >= 0 && i > decimalPos) {
      tokens.push({
        kind: "digit",
        key: `f${seenFracDigits}`,
        char: ch,
      });
      seenFracDigits += 1;
    } else {
      const placeFromRight = intDigitCount - 1 - seenIntDigits;
      seenIntDigits += 1;
      tokens.push({
        kind: "digit",
        key: `i${placeFromRight}`,
        char: ch,
      });
    }
  }

  return tokens;
}

/**
 * Returns a map from `token.key` to the previous digit character for every
 * digit slot whose character changed between `prevTokens` and `nextTokens`.
 */
export function collectChangedNumericDigits(
  prevTokens: readonly NumericDigitToken[],
  nextTokens: readonly NumericDigitToken[],
): Map<string, string> {
  const prevByKey = new Map<string, string>();
  for (const token of prevTokens) {
    if (token.kind === "digit") {
      prevByKey.set(token.key, token.char);
    }
  }

  const changed = new Map<string, string>();
  for (const token of nextTokens) {
    if (token.kind !== "digit") continue;
    const prevChar = prevByKey.get(token.key);
    if (prevChar !== undefined && prevChar !== token.char) {
      changed.set(token.key, prevChar);
    }
  }
  return changed;
}
