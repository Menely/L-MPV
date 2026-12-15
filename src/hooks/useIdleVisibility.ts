import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** DOM selectors that keep the UI awake while overlays are open. */
const IDLE_BLOCKING_SELECTORS =
  "[data-liquid-glass-menu], .track-popover, .controls-overflow, .modal, .settings-side-panel, .context-menu, .playlist-drawer, .chapters-modal-overlay, .subtitles-modal-overlay, .screenshots-modal-overlay";
const DRAG_SELECTORS = "[data-liquid-glass-drag], .timeline--dragging";

/**
 * Mouse-inactivity tracking: hides player chrome after 3 s of stillness,
 * keeps it awake while overlays/menus are open or timeline is dragged.
 * Pure relocation of PlayerStateContext logic; context API is unchanged.
 */
export function useIdleVisibility() {
  const [isIdle, setIsIdle] = useState(false);

  // Idle handling (mouse inactivity)
  const lastActivityTimeRef = useRef<number>(0);
  const isIdleRef = useRef<boolean>(false);
  const idleTimer = useRef<number | null>(null);

  useEffect(() => {
    isIdleRef.current = isIdle;
  }, [isIdle]);

  /**
   * Extends UI visibility only if it is already visible right now.
   * Does nothing if UI is hidden (isIdle === true), avoiding waking controls.
   * Used during interactive keyboard arrow seeking.
   */
  const prolongControlsIfActive = useCallback(() => {
    if (isIdleRef.current) {
      return;
    }

    if (idleTimer.current) window.clearTimeout(idleTimer.current);

    idleTimer.current = window.setTimeout(() => {
      const currentUIOpen = !!document.querySelector(IDLE_BLOCKING_SELECTORS);
      const isDragging = !!document.querySelector(DRAG_SELECTORS);
      if (!currentUIOpen && !isDragging) {
        isIdleRef.current = true;
        setIsIdle(true);
      } else {
        // The overlay may close after this callback. Keep a pending check alive.
        window.dispatchEvent(new Event("l-mpv-idle-recheck"));
      }
    }, 3000);
  }, []);

  useEffect(() => {
    const startIdleTimer = (delayMs: number = 3000) => {
      if (idleTimer.current) window.clearTimeout(idleTimer.current);

      idleTimer.current = window.setTimeout(() => {
        const currentUIOpen = !!document.querySelector(IDLE_BLOCKING_SELECTORS);
        const isDragging = !!document.querySelector(DRAG_SELECTORS);
        if (!currentUIOpen && !isDragging) {
          isIdleRef.current = true;
          setIsIdle(true);
        } else {
          startIdleTimer(300);
        }
      }, delayMs);
    };

    const handleActivity = (e?: Event) => {
      const now = Date.now();
      if (e?.type === "mousemove" && now - lastActivityTimeRef.current < 120) {
        return;
      }
      lastActivityTimeRef.current = now;

      isIdleRef.current = false;
      setIsIdle(false);

      // Check whether any modals or popups are open
      const isAnyUIOpen = !!document.querySelector(IDLE_BLOCKING_SELECTORS);

      // Keep checking after overlay closes, even without mouse movement.
      if (isAnyUIOpen) {
        startIdleTimer(3000);
        return;
      }

      // Blur clicked buttons asynchronously so click events are preserved without sticky focus
      if (e?.type === "mousedown") {
        const el = e.target as HTMLElement | null;
        if (el?.tagName === "BUTTON" || el?.closest("button")) {
          const btn = (el.closest("button") || el) as HTMLElement;
          requestAnimationFrame(() => {
            btn.blur();
          });
        }
      }

      startIdleTimer(3000);
    };

    const handleMouseLeave = () => {
      startIdleTimer(1200);
    };

    const handleRecheck = () => startIdleTimer(300);

    window.addEventListener("mousemove", handleActivity);
    window.addEventListener("mousedown", handleActivity);
    window.addEventListener("wheel", handleActivity);
    document.addEventListener("mouseleave", handleMouseLeave);
    window.addEventListener("blur", handleMouseLeave);
    window.addEventListener("l-mpv-idle-recheck", handleRecheck);
    const unlistenFocus = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (!focused) handleMouseLeave();
    }).catch(() => () => {});

    return () => {
      window.removeEventListener("mousemove", handleActivity);
      window.removeEventListener("mousedown", handleActivity);
      window.removeEventListener("wheel", handleActivity);
      document.removeEventListener("mouseleave", handleMouseLeave);
      window.removeEventListener("blur", handleMouseLeave);
      window.removeEventListener("l-mpv-idle-recheck", handleRecheck);
      void unlistenFocus.then(unlisten => unlisten());
      if (idleTimer.current) window.clearTimeout(idleTimer.current);
    };
  }, []);

  return { isIdle, setIsIdle, prolongControlsIfActive };
}
