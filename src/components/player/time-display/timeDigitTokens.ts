export interface TimeTextToken {
  kind: "static" | "digit";
  key: string;
  char: string;
  /** Monotonic digit-cluster index (e.g., 0 for elapsed time, 1 for total/remaining). */
  groupIndex: number;
  /** 0-based position from the right edge of the digit cluster (seconds-ones = 0, etc.). */
  placeFromRight: number;
}

const DIGIT_CHAR_RE = /^[0-9]$/;
const TIME_CLUSTER_DELIMITERS = new Set(["/", "|"]);

/**
 * Splits a formatted time string into stable positional digit tokens and static punctuation/prefix runs.
 * Digits are indexed from right to left within each timestamp cluster (`"0:59"` -> `"1:00"` keeps lower
 * seconds/minutes places aligned to identical keys).
 */
export function tokenizeTimeText(text: string): TimeTextToken[] {
  if (!text) return [];

  // Identify cluster segments separated by `/` or whitespace-separated clock expressions
  const rawTokens: Array<{ char: string; isDigit: boolean; clusterId: number }> = [];
  let clusterId = 0;
  let seenDigitInCluster = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (DIGIT_CHAR_RE.test(ch)) {
      rawTokens.push({ char: ch, isDigit: true, clusterId });
      seenDigitInCluster = true;
    } else {
      rawTokens.push({ char: ch, isDigit: false, clusterId });
      if (seenDigitInCluster && (TIME_CLUSTER_DELIMITERS.has(ch) || ch === " ")) {
        clusterId += 1;
        seenDigitInCluster = false;
      }
    }
  }

  // Count how many digits live in each cluster so we can assign right-to-left place indices
  const clusterDigitTotals = new Map<number, number>();
  for (const item of rawTokens) {
    if (item.isDigit) {
      clusterDigitTotals.set(item.clusterId, (clusterDigitTotals.get(item.clusterId) ?? 0) + 1);
    }
  }

  const clusterDigitSeen = new Map<number, number>();
  const result: TimeTextToken[] = [];
  let staticIndex = 0;

  for (const item of rawTokens) {
    if (!item.isDigit) {
      result.push({
        kind: "static",
        key: `s-${staticIndex}`,
        char: item.char,
        groupIndex: item.clusterId,
        placeFromRight: -1,
      });
      staticIndex += 1;
      continue;
    }

    const total = clusterDigitTotals.get(item.clusterId) ?? 1;
    const seen = clusterDigitSeen.get(item.clusterId) ?? 0;
    const placeFromRight = total - 1 - seen;
    clusterDigitSeen.set(item.clusterId, seen + 1);

    result.push({
      kind: "digit",
      key: `g${item.clusterId}-p${placeFromRight}`,
      char: item.char,
      groupIndex: item.clusterId,
      placeFromRight,
    });
  }

  return result;
}

/**
 * Computes which digit keys changed between two token lists and returns a map
 * from `token.key` to its previous digit character.
 */
export function collectChangedDigits(
  prevTokens: readonly TimeTextToken[],
  nextTokens: readonly TimeTextToken[],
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
