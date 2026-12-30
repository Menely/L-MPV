import { useMemo, useRef } from "react";
import { useFeatureMotionAllowed } from "../../motion/useMotionAllowed";
import { collectChangedDigits, tokenizeTimeText, type TimeTextToken } from "./timeDigitTokens";
import type { TimeFormatMode } from "../../../utils/timeFormatUtils";

interface RollSnapshot {
  text: string;
  position: number;
  timeFormat: TimeFormatMode;
  tokens: TimeTextToken[];
  timestampMs: number;
  tickId: number;
  changed: Map<string, string>;
  direction: "up" | "down";
}

export interface TimeDigitRollState {
  tokens: TimeTextToken[];
  changed: ReadonlyMap<string, string>;
  direction: "up" | "down";
  tickId: number;
  motionAllowed: boolean;
}

const RAPID_SCRUB_INTERVAL_MS = 100;
const NATURAL_TICK_TOLERANCE_SEC = 2.4;

/**
 * Computes which digits changed on the current render and the vertical roll direction,
 * suppressing queued digit animations during rapid timeline scrubbing while keeping
 * React StrictMode renders idempotent.
 */
export function useTimeDigitRoll(
  text: string,
  positionSeconds: number,
  timeFormat: TimeFormatMode,
  speed = 1.0,
): TimeDigitRollState {
  const motionAllowed = useFeatureMotionAllowed("rollingDigits");
  const tokens = useMemo(() => tokenizeTimeText(text), [text]);
  const snapshotRef = useRef<RollSnapshot | null>(null);

  const prev = snapshotRef.current;
  let current: RollSnapshot;
  if (!prev || prev.text !== text || prev.timeFormat !== timeFormat) {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    let changed = new Map<string, string>();
    let direction: "up" | "down" = timeFormat === "remaining_only" ? "down" : "up";
    let tickId = prev?.tickId ?? 0;

    if (prev && prev.timeFormat === timeFormat && motionAllowed) {
      const dtMs = now - prev.timestampMs;
      const posDelta = positionSeconds - prev.position;
      const maxNaturalStep = Math.max(NATURAL_TICK_TOLERANCE_SEC, Math.abs(speed) * 1.8);
      const isRapidScrub = dtMs < RAPID_SCRUB_INTERVAL_MS && Math.abs(posDelta) > maxNaturalStep;

      if (!isRapidScrub) {
        changed = collectChangedDigits(prev.tokens, tokens);
        if (changed.size > 0) {
          tickId += 1;
          if (timeFormat === "remaining_only") {
            direction = posDelta >= 0 ? "down" : "up";
          } else {
            direction = posDelta < -0.25 ? "down" : "up";
          }
        }
      }
    }

    current = {
      text,
      position: positionSeconds,
      timeFormat,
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
