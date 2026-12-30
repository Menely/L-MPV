import { useEffect, useRef, useState } from "react";
import { useFeatureMotionAllowed } from "./useMotionAllowed";

export interface UseCountUpOptions {
  /** Animation duration in milliseconds. Default 540. */
  durationMs?: number;
  /** Number of decimal places to preserve during interpolation. Default 0 (integers). */
  decimals?: number;
  /** Restart count-up from 0 when this key changes (e.g., period switch). */
  resetKey?: unknown;
  /** Disable animation temporarily (e.g., while placeholder loading state is shown). */
  enabled?: boolean;
}

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

function roundToDecimals(value: number, decimals: number): number {
  if (decimals <= 0) return Math.round(value);
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function runEasedRaf(
  durationMs: number,
  onProgress: (eased: number) => void,
  onComplete: () => void,
): () => void {
  let rafId: number | null = null;
  const startTime = typeof performance !== "undefined" ? performance.now() : Date.now();

  const step = (now: number) => {
    const elapsed = now - startTime;
    const raw = durationMs > 0 ? Math.min(1, elapsed / durationMs) : 1;
    const eased = easeOutCubic(raw);
    onProgress(eased);

    if (raw < 1) {
      rafId = requestAnimationFrame(step);
    } else {
      rafId = null;
      onComplete();
    }
  };

  rafId = requestAnimationFrame(step);
  return () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
    }
  };
}

/**
 * Shared single-loop 0->1 progress driver for multi-metric cards (such as KPI grids),
 * restarting only when `resetKey` changes and ignoring live polling refreshes.
 */
export function useCountUpProgress(
  resetKey: unknown,
  durationMs = 540,
  enabled = true,
): number {
  const motionAllowed = useFeatureMotionAllowed("dataCharts");
  const [progress, setProgress] = useState<number>(() =>
    motionAllowed && enabled ? 0 : 1,
  );

  useEffect(() => {
    if (!motionAllowed || !enabled) {
      setProgress(1);
      return;
    }

    setProgress(0);
    return runEasedRaf(
      durationMs,
      (eased) => setProgress(eased),
      () => setProgress(1),
    );
  }, [resetKey, durationMs, enabled, motionAllowed]);

  return progress;
}

/**
 * Smooth cubic ease-out numeric interpolation hook powered by `requestAnimationFrame`.
 * Animates from 0 on initial activation or `resetKey` change, smoothly tweens live
 * updates, and respects `useMotionAllowed()`.
 */
export function useCountUpValue(
  target: number,
  options: UseCountUpOptions = {},
): number {
  const {
    durationMs = 540,
    decimals = 0,
    resetKey,
    enabled = true,
  } = options;
  const motionAllowed = useFeatureMotionAllowed("dataCharts");
  const safeTarget = Number.isFinite(target) ? target : 0;

  const [displayValue, setDisplayValue] = useState<number>(() =>
    motionAllowed && enabled && safeTarget !== 0 ? 0 : safeTarget,
  );
  const currentRef = useRef<number>(
    motionAllowed && enabled && safeTarget !== 0 ? 0 : safeTarget,
  );
  const prevResetKeyRef = useRef<unknown>(resetKey);

  useEffect(() => {
    const resetChanged = prevResetKeyRef.current !== resetKey;
    prevResetKeyRef.current = resetKey;

    if (!motionAllowed || !enabled) {
      currentRef.current = safeTarget;
      setDisplayValue(safeTarget);
      return;
    }

    const from = resetChanged ? 0 : currentRef.current;
    if (Math.abs(safeTarget - from) < (decimals > 0 ? 10 ** -(decimals + 1) : 0.5)) {
      currentRef.current = safeTarget;
      setDisplayValue(safeTarget);
      return;
    }

    return runEasedRaf(
      durationMs,
      (eased) => {
        const next = roundToDecimals(from + (safeTarget - from) * eased, decimals);
        currentRef.current = next;
        setDisplayValue(next);
      },
      () => {
        currentRef.current = safeTarget;
        setDisplayValue(safeTarget);
      },
    );
  }, [safeTarget, durationMs, decimals, resetKey, enabled, motionAllowed]);

  return displayValue;
}
