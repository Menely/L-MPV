import { useCallback, useEffect, useRef } from "react";
import {
  useFeatureMotionAllowed,
  useMotionAllowed,
} from "../components/motion/useMotionAllowed";
import {
  isFeatureMotionAllowed,
  isMotionAllowed,
  type AnimationFeatureKey,
} from "../utils/animationUtils";

interface FeedbackLifetimeOptions {
  holdMs: number;
  onFade: () => void;
  onRemove: () => void;
  feature?: AnimationFeatureKey;
}

/** Reading time is independent of motion; only the outgoing fade is optional. */
export function useFeedbackLifetime({
  holdMs,
  onFade,
  onRemove,
  feature,
}: FeedbackLifetimeOptions) {
  const globalAllowed = useMotionAllowed();
  const featureAllowed = useFeatureMotionAllowed(feature ?? "surfaces");
  const allowed = feature ? featureAllowed : globalAllowed;
  const featureRef = useRef(feature);
  featureRef.current = feature;

  const callbacks = useRef({ onFade, onRemove });
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fadeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fading = useRef(false);

  useEffect(() => {
    callbacks.current = { onFade, onRemove };
  }, [onFade, onRemove]);

  const cancel = useCallback(() => {
    if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    if (fadeTimer.current !== null) clearTimeout(fadeTimer.current);
    holdTimer.current = fadeTimer.current = null;
    fading.current = false;
  }, []);

  const remove = useCallback(() => {
    cancel();
    callbacks.current.onRemove();
  }, [cancel]);

  const restart = useCallback(() => {
    cancel();
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      const activeFeature = featureRef.current;
      const canFade = activeFeature
        ? isFeatureMotionAllowed(activeFeature)
        : isMotionAllowed();
      if (!canFade) {
        remove();
        return;
      }
      const token = getComputedStyle(document.documentElement)
        .getPropertyValue("--t-feedback-exit")
        .trim();
      const milliseconds =
        Number.parseFloat(token) * (token.endsWith("ms") ? 1 : 1000);
      if (!Number.isFinite(milliseconds) || milliseconds <= 0) {
        remove();
        return;
      }
      fading.current = true;
      callbacks.current.onFade();
      fadeTimer.current = setTimeout(remove, milliseconds);
    }, holdMs);
  }, [cancel, holdMs, remove]);

  useEffect(() => {
    if (!allowed && fading.current) remove();
  }, [allowed, remove]);
  useEffect(() => cancel, [cancel]);
  return { restart, cancel };
}
