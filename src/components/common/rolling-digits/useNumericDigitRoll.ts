import { useMemo, useRef } from "react";
import { useFeatureMotionAllowed } from "../../motion/useMotionAllowed";
import {
  collectChangedNumericDigits,
  tokenizeNumericText,
  type NumericDigitToken,
} from "./numericDigitTokens";

interface NumericRollSnapshot {
  text: string;
  value: number;
  tokens: NumericDigitToken[];
  timestampMs: number;
  tickId: number;
  changed: Map<string, string>;
  direction: "up" | "down";
}

export interface NumericDigitRollState {
  tokens: NumericDigitToken[];
  changed: ReadonlyMap<string, string>;
  direction: "up" | "down";
  tickId: number;
  motionAllowed: boolean;
}

const RAPID_DRAG_INTERVAL_MS = 32;

/**
 * Tracks digit-level changes and roll direction (`"up"` / `"down"`) for numeric
 * indicators like volume percentage and playback speed while remaining idempotent
 * under React StrictMode and suppressing micro-jitter during 60Hz slider drags.
 */
export function useNumericDigitRoll(
  text: string,
  numericValue: number,
): NumericDigitRollState {
  const motionAllowed = useFeatureMotionAllowed("rollingDigits");
  const tokens = useMemo(() => tokenizeNumericText(text), [text]);
  const snapshotRef = useRef<NumericRollSnapshot | null>(null);

  const prev = snapshotRef.current;
  let current: NumericRollSnapshot;

  if (!prev || prev.text !== text) {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    let changed = new Map<string, string>();
    let direction: "up" | "down" = "up";
    let tickId = prev?.tickId ?? 0;

    if (prev && motionAllowed) {
      const dtMs = now - prev.timestampMs;
      const delta = numericValue - prev.value;
      const isFineSliderDrag = dtMs < RAPID_DRAG_INTERVAL_MS && Math.abs(delta) <= 2;

      if (!isFineSliderDrag) {
        changed = collectChangedNumericDigits(prev.tokens, tokens);
        if (changed.size > 0) {
          tickId += 1;
          direction = delta >= 0 ? "up" : "down";
        }
      }
    }

    current = {
      text,
      value: numericValue,
      tokens,
      timestampMs: now,
      tickId,
      changed,
      direction,
    };
    snapshotRef.current = current;
  } else {
    current = prev;
  }

  return {
    tokens: current.tokens,
    changed: current.changed,
    direction: current.direction,
    tickId: current.tickId,
    motionAllowed,
  };
}
