import { useState, useCallback, useRef, useEffect } from "react";

export interface PulseOrigin {
  /** Wave position in % of track width (0-100). */
  pct: number;
  /** Unique key: guarantees animation restart on repeated clicks. */
  key: number;
}

export interface UseNeonPulse {
  pulse: PulseOrigin | null;
  /** Trigger wave from the specified position (0-100%). */
  firePulse: (pct: number) => void;
  /** Clear wave (called from onAnimationEnd). */
  dismissPulse: () => void;
}

/**
 * Hook for managing Neon Pulse Wave state on the timeline.
 * Uses Date.now() as key to guarantee CSS animation restart
 * on repeated clicks at the exact same position.
 */
export function useNeonPulse(): UseNeonPulse {
  const [pulse, setPulse] = useState<PulseOrigin | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const firePulse = useCallback(
    (pct: number) => {
      clearTimer();
      setPulse({ pct, key: Date.now() });
      // Safety fallback: without CSS animation, onAnimationEnd won't fire and the ring would stick.
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setPulse(null);
      }, 600);
    },
    [clearTimer]
  );

  const dismissPulse = useCallback(() => {
    clearTimer();
    setPulse(null);
  }, [clearTimer]);

  useEffect(() => clearTimer, [clearTimer]);
  return { pulse, firePulse, dismissPulse };
}
