import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let stopWatching: (() => void) | undefined;

/**
 * Returns whether the mpv Liquid Glass GLSL shader pass is currently active
 * (or warming up) on the root element rather than using synchronous CSS blur.
 */
export function isLiquidGlassShaderActive(): boolean {
  if (typeof document === "undefined") return false;
  const status = document.documentElement.getAttribute("data-liquid-glass-active");
  return status === "true" || status === "pending";
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!stopWatching && typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
    const notify = () => listeners.forEach((update) => update());
    const observer = new MutationObserver(notify);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-liquid-glass-active"],
    });
    stopWatching = () => {
      observer.disconnect();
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

/** Subscribes to active Liquid Glass GLSL shader state on `documentElement`. */
export function useLiquidGlassShaderActive(): boolean {
  return useSyncExternalStore(subscribe, isLiquidGlassShaderActive, () => false);
}
