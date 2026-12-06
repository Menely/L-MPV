import { useRef, useCallback, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Minimum interval between seek_preview calls in ms. */
const SCRUB_THROTTLE_MS = 120;

export interface UseLiveScrubbing {
  /** Schedule a preview seek to position (ms-throttled). */
  scheduleScrub: (seconds: number, exact?: boolean) => void;
  /** Immediately cancel all pending preview seeks. */
  cancelScrub: () => void;
}

/**
 * Hook for throttled live video frame preview while dragging
 * the timeline thumb. Uses rAF + 120 ms time throttling.
 *
 * Key properties:
 * - Reschedules rAF if throttle hasn't elapsed yet (prevents dropping positions);
 * - Creates no state — all updates go via refs without re-renders;
 * - Automatically cleans up rAF on component unmount.
 */
export function useLiveScrubbing(): UseLiveScrubbing {
  const lastMs = useRef(0);
  const rafId = useRef<number | null>(null);
  const pendingPos = useRef<{ seconds: number; exact: boolean } | null>(null);

  // Use ref for recursion so the function is always fresh
  const flushRef = useRef<() => void>(() => {});

  flushRef.current = () => {
    rafId.current = null;
    const item = pendingPos.current;
    if (item === null) return;

    const now = performance.now();
    if (now - lastMs.current >= SCRUB_THROTTLE_MS) {
      pendingPos.current = null;
      lastMs.current = now;
      invoke("seek_preview", { seconds: item.seconds, exact: item.exact }).catch(() => {});
    } else {
      // Throttle hasn't elapsed yet — reschedule next frame
      // (position stays in pendingPos until next attempt)
      rafId.current = requestAnimationFrame(flushRef.current);
    }
  };

  const scheduleScrub = useCallback((seconds: number, exact: boolean = false) => {
    pendingPos.current = { seconds, exact };
    if (rafId.current === null) {
      rafId.current = requestAnimationFrame(flushRef.current);
    }
  }, []); // stable reference — does not depend on stale closure

  const cancelScrub = useCallback(() => {
    if (rafId.current !== null) {
      cancelAnimationFrame(rafId.current);
      rafId.current = null;
    }
    pendingPos.current = null;
  }, []);

  // Cleanup on unmount
  useEffect(() => cancelScrub, [cancelScrub]);

  return { scheduleScrub, cancelScrub };
}
