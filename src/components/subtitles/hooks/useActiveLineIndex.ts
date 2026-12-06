import { useMemo, useRef } from "react";
import { createSubtitleTimeIndex } from "../lib/subtitleTimeIndex";
import type { SubtitleLine } from "../subtitleTypes";

interface UseActiveLineIndexParams {
  lines: SubtitleLine[];
  position: number;
  clickedLineIndex: number | null;
}

/**
 * Computes the active subtitle cue index for the current playback position.
 *
 * Determinism and stability principles:
 * 1. User priority: explicit click or arrow-key navigation (`clickedLineIndex`).
 * 2. Active cues: when one or more cues are audible at `position`:
 *    - Prefer the cue that started later (fresher speech).
 *    - When start timings are close (<= 0.2 s), prefer the cue with shorter
 *      duration (dialogue lines are shorter than multi-second signs/lyrics).
 *    - Hysteresis: as long as the currently active cue has not ended, do not switch
 *      back to older background tracks.
 * 3. Pauses between cues (silence):
 *    - Keep holding the last spoken cue until the next one starts.
 *    - Prevents premature forward jumps during pauses or Euclidean distance oscillation.
 */
export function useActiveLineIndex({
  lines,
  position,
  clickedLineIndex,
}: UseActiveLineIndexParams): number {
  const lastActiveIndexRef = useRef<number>(-1);
  const timeIndex = useMemo(() => createSubtitleTimeIndex(lines), [lines]);

  return useMemo(() => {
    if (lines.length === 0) return -1;

    // Priority 1: explicit user selection
    if (clickedLineIndex !== null) {
      const clicked = timeIndex.get(clickedLineIndex);
      if (clicked) {
        lastActiveIndexRef.current = clicked.index;
        return clicked.index;
      }
    }

    // 1. Find cues actively audible at `position`
    const activeMatches = timeIndex.active(position);

    let chosenIndex = -1;

    if (activeMatches.length > 0) {
      // Sort overlapping cues:
      // 1) By start time (later-starting cues take higher priority)
      // 2) For close starts (diff <= 0.2s) — shorter duration wins (dialogue over signs)
      activeMatches.sort((a, b) => {
        const startDiff = b.start - a.start;
        if (Math.abs(startDiff) > 0.2) return startDiff;
        return (a.end - a.start) - (b.end - b.start);
      });

      // Hysteresis: if the previous cue is still playing and started no earlier than the new one — keep it
      const prevActive = timeIndex.get(lastActiveIndexRef.current);
      if (
        prevActive &&
        position >= prevActive.start &&
        position < prevActive.end &&
        activeMatches[0].start <= prevActive.start + 0.15
      ) {
        chosenIndex = prevActive.index;
      } else {
        chosenIndex = activeMatches[0].index;
      }
    } else {
      // During silence between cues:
      // Hold on the last spoken cue (do not jump ahead before the next cue starts)
      const lastSpokenIndex = timeIndex.lastStarted(position);

      if (lastSpokenIndex !== -1) {
        chosenIndex = lastSpokenIndex;
      } else {
        // Position is before the first cue in the file
        chosenIndex = lines[0].index;
      }
    }

    lastActiveIndexRef.current = chosenIndex;
    return chosenIndex;
  }, [lines, timeIndex, position, clickedLineIndex]);
}
