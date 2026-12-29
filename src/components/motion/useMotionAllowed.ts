import { useCallback, useSyncExternalStore } from "react";
import {
  ANIMATION_PREFERENCES_CHANGED_EVENT,
  TAB_ANIMATION_STYLE_CHANGED_EVENT,
  getAnimationPreferences,
  isFeatureMotionAllowed,
  isMotionAllowed,
  type AnimationFeatureKey,
} from "../../utils/animationUtils";

const listeners = new Set<() => void>();
let stopWatching: (() => void) | undefined;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!stopWatching && typeof window !== "undefined") {
    let lastMotion = isMotionAllowed();
    let lastPrefs = getAnimationPreferences();
    const notify = () => {
      const nextMotion = isMotionAllowed();
      const nextPrefs = getAnimationPreferences();
      if (nextMotion === lastMotion && nextPrefs === lastPrefs) return;
      lastMotion = nextMotion;
      lastPrefs = nextPrefs;
      listeners.forEach((update) => update());
    };
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const observer = new MutationObserver(notify);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    media.addEventListener("change", notify);
    window.addEventListener("l-mpv-settings-changed", notify);
    window.addEventListener(ANIMATION_PREFERENCES_CHANGED_EVENT, notify);
    window.addEventListener(TAB_ANIMATION_STYLE_CHANGED_EVENT, notify);
    window.addEventListener("storage", notify);
    stopWatching = () => {
      observer.disconnect();
      media.removeEventListener("change", notify);
      window.removeEventListener("l-mpv-settings-changed", notify);
      window.removeEventListener(ANIMATION_PREFERENCES_CHANGED_EVENT, notify);
      window.removeEventListener(TAB_ANIMATION_STYLE_CHANGED_EVENT, notify);
      window.removeEventListener("storage", notify);
    };
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopWatching?.();
      stopWatching = undefined;
    }
  };
}

const getServerSnapshot = (): boolean => false;

/** Reacts to OS `prefers-reduced-motion` and the global application animation switch. */
export function useMotionAllowed(): boolean {
  return useSyncExternalStore(subscribe, isMotionAllowed, getServerSnapshot);
}

/**
 * Reacts to OS reduced-motion, global switch, AND an optional granular animation toggle.
 * When `feature` is omitted, behaves identically to `useMotionAllowed()`.
 */
export function useFeatureMotionAllowed(feature?: AnimationFeatureKey): boolean {
  const getSnapshot = useCallback(
    () => (feature ? isFeatureMotionAllowed(feature) : isMotionAllowed()),
    [feature],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
