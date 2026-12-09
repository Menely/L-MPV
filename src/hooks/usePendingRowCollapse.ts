import { useCallback, useEffect, useRef, useState } from "react";
import { useMotionAllowed } from "../components/motion/useMotionAllowed";

const DEFAULT_COLLAPSE_MS = 185;

/**
 * Coordinates a timed visual row collapse before committing the underlying data deletion,
 * keeping list reflow smooth while guarding against double commits and stale timers.
 */
export function usePendingRowCollapse(collapseMs = DEFAULT_COLLAPSE_MS) {
  const motionAllowed = useMotionAllowed();
  const [collapsingKey, setCollapsingKey] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingCommitRef = useRef<(() => void) | null>(null);

  const clearPending = useCallback((flush: boolean) => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const commit = pendingCommitRef.current;
    pendingCommitRef.current = null;
    setCollapsingKey(null);
    if (flush && commit) {
      commit();
    }
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const commit = pendingCommitRef.current;
      pendingCommitRef.current = null;
      commit?.();
    };
  }, []);

  const beginCollapse = useCallback(
    (key: string, onCommit: () => void) => {
      if (!motionAllowed) {
        onCommit();
        return;
      }
      if (pendingCommitRef.current) {
        return;
      }
      pendingCommitRef.current = onCommit;
      setCollapsingKey(key);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        const commit = pendingCommitRef.current;
        pendingCommitRef.current = null;
        setCollapsingKey(null);
        commit?.();
      }, collapseMs);
    },
    [collapseMs, motionAllowed],
  );

  return { collapsingKey, beginCollapse, clearPending };
}
