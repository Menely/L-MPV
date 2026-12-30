import { useSyncExternalStore } from "react";
import {
  ANIMATION_PREFERENCES_CHANGED_EVENT,
  DEFAULT_ANIMATION_PREFERENCES,
  DEFAULT_SURFACE_ANIMATION_STYLE,
  TAB_ANIMATION_STYLE_CHANGED_EVENT,
  getAnimationPreferences,
  getSurfaceAnimationStyle,
  type AnimationPreferences,
  type SurfaceAnimationStyle,
} from "../../utils/animationPreferences";

const listeners = new Set<() => void>();
let stopWatching: (() => void) | undefined;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!stopWatching && typeof window !== "undefined") {
    let lastPrefs = getAnimationPreferences();
    const notify = () => {
      const nextPrefs = getAnimationPreferences();
      if (nextPrefs === lastPrefs) return;
      lastPrefs = nextPrefs;
      listeners.forEach((update) => update());
    };
    window.addEventListener(ANIMATION_PREFERENCES_CHANGED_EVENT, notify);
    window.addEventListener(TAB_ANIMATION_STYLE_CHANGED_EVENT, notify);
    window.addEventListener("storage", notify);
    stopWatching = () => {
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

/** Subscribes to the full granular `AnimationPreferences` snapshot. */
export function useAnimationPreferences(): Readonly<AnimationPreferences> {
  return useSyncExternalStore(
    subscribe,
    getAnimationPreferences,
    () => DEFAULT_ANIMATION_PREFERENCES,
  );
}

/** Subscribes specifically to the selected surface animation style (`off`, `slide`, `fade`). */
export function useSurfaceAnimationStyle(): SurfaceAnimationStyle {
  return useSyncExternalStore(
    subscribe,
    getSurfaceAnimationStyle,
    () => DEFAULT_SURFACE_ANIMATION_STYLE,
  );
}
