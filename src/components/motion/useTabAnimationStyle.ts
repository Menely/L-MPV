import { useSyncExternalStore } from "react";
import {
  DEFAULT_TAB_ANIMATION_STYLE,
  TAB_ANIMATION_STYLE_CHANGED_EVENT,
  getTabAnimationStyle,
  type TabAnimationStyle,
} from "../../utils/animationUtils";

const listeners = new Set<() => void>();
let stopWatching: (() => void) | undefined;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!stopWatching && typeof window !== "undefined") {
    const notify = () => listeners.forEach((update) => update());
    window.addEventListener(TAB_ANIMATION_STYLE_CHANGED_EVENT, notify);
    window.addEventListener("storage", notify);
    stopWatching = () => {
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

/** Subscribes to the user's selected tab switching animation style (`slide` or `gooey`). */
export function useTabAnimationStyle(): TabAnimationStyle {
  return useSyncExternalStore(
    subscribe,
    getTabAnimationStyle,
    () => DEFAULT_TAB_ANIMATION_STYLE,
  );
}
