import { useState, useCallback, useEffect, useRef } from "react";

import { isFeatureMotionAllowed, CLOSE_OSD_MS } from "../utils/animationUtils";

/**
 * Explicit icon type for Glass HUD, independent of notification text language.
 */
export type HudIconType =
  | "error"
  | "audio"
  | "subtitles"
  | "speed"
  | "screenshot"
  | "frame"
  | "rotate"
  | "zoom"
  | "repeat"
  | "visualizer"
  | "ambient"
  | "language"
  | "sparkles"
  | "info";

/**
 * Return value interface for the useOsd hook.
 */
export interface UseOsdReturn {
  /** Currently displayed OSD text, or null if none */
  osdText: string | null;
  /** Explicit icon type for the active OSD notification */
  osdIcon: HudIconType | null;
  /** Fade-out animation flag before hiding OSD completely */
  isOsdClosing: boolean;
  /** Whether the current OSD message is an error (red banner and longer delay) */
  isOsdError: boolean;
  /**
   * Triggers showing an OSD message with the given duration.
   *
   * @param text Message text to display.
   * @param durationMs Display duration in milliseconds (defaults to 1400 ms).
   * @param isError Error flag (defaults to false).
   * @param icon Explicit icon type (optional, for language-independent display).
   */
  triggerOsd: (
    text: string,
    durationMs?: number,
    isError?: boolean,
    icon?: HudIconType
  ) => void;
  /** Immediately clears and closes the active OSD message */
  clearOsd: () => void;
  /** Reads the current OSD text without subscribing to re-renders */
  getOsdText: () => string | null;
}

/**
 * Global utility to dispatch an on-screen OSD message from anywhere in the codebase
 * without prop drilling or React context.
 *
 * @param text Message text.
 * @param options Options: isError, durationMs, and explicit icon.
 */
export function showOsd(
  text: string,
  options?: { isError?: boolean; durationMs?: number; icon?: HudIconType }
): void {
  const isError = options?.isError ?? false;
  const durationMs = options?.durationMs ?? (isError ? 3000 : 1400);
  const icon = options?.icon;
  window.dispatchEvent(
    new CustomEvent("show-osd", {
      detail: { text, isError, durationMs, icon },
    })
  );
}

/**
 * Custom hook for centralized on-screen display (OSD) notification management.
 *
 * Encapsulates:
 * - OSD text, error state, and fade-out animation state.
 * - Active display and fade-out timer management.
 * - Listening for the global "show-osd" window event.
 * - Proper resource cleanup on component unmount.
 *
 * @returns {UseOsdReturn} Object with OSD state and control methods.
 */
export function useOsd(): UseOsdReturn {
  // Currently displayed OSD text state
  const [osdText, setOsdText] = useState<string | null>(null);
  // Explicit OSD icon type
  const [osdIcon, setOsdIcon] = useState<HudIconType | null>(null);
  // OSD fade-out animation state
  const [isOsdClosing, setIsOsdClosing] = useState<boolean>(false);
  // OSD error state
  const [isOsdError, setIsOsdError] = useState<boolean>(false);

  // Ref holding the latest OSD text (accessible from stable callbacks)
  const osdTextRef = useRef<string | null>(null);
  // Display duration timer
  const osdTimerRef = useRef<number | null>(null);
  // Smooth fade-out timer
  const osdFadeTimerRef = useRef<number | null>(null);

  /** Clears active timers to prevent memory leaks and overlapping messages. */
  const clearTimers = useCallback(() => {
    if (osdTimerRef.current !== null) {
      window.clearTimeout(osdTimerRef.current);
      osdTimerRef.current = null;
    }
    if (osdFadeTimerRef.current !== null) {
      window.clearTimeout(osdFadeTimerRef.current);
      osdFadeTimerRef.current = null;
    }
  }, []);

  /** Full reset of OSD state. */
  const resetOsdState = useCallback(() => {
    osdTextRef.current = null;
    setOsdText(null);
    setOsdIcon(null);
    setIsOsdClosing(false);
    setIsOsdError(false);
  }, []);

  /** Immediately clears all OSD timers and hides the message. */
  const clearOsd = useCallback(() => {
    clearTimers();
    resetOsdState();
  }, [clearTimers, resetOsdState]);

  /** Displays an OSD message with automatic fade-out after durationMs. */
  const triggerOsd = useCallback(
    (
      text: string,
      durationMs: number = 1400,
      isError: boolean = false,
      icon?: HudIconType
    ) => {
      clearTimers();

      setIsOsdClosing(false);
      setIsOsdError(isError);
      setOsdIcon(icon ?? null);
      osdTextRef.current = text;
      setOsdText(text);

      osdTimerRef.current = window.setTimeout(() => {
        const fadeDuration = isFeatureMotionAllowed("hudToast") ? CLOSE_OSD_MS : 0;
        if (fadeDuration > 0) {
          setIsOsdClosing(true);
          osdFadeTimerRef.current = window.setTimeout(() => {
            resetOsdState();
            clearTimers();
          }, fadeDuration);
        } else {
          resetOsdState();
          clearTimers();
        }
      }, durationMs);
    },
    [clearTimers, resetOsdState]
  );

  /** Reads current OSD text from ref to avoid stale closures. */
  const getOsdText = useCallback((): string | null => {
    return osdTextRef.current;
  }, []);

  // Global "show-osd" event listener to show notifications from anywhere in the app
  useEffect(() => {
    const handleOsd = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (typeof detail === "string") {
        triggerOsd(detail, 1400, false);
      } else if (detail && typeof detail === "object" && typeof detail.text === "string") {
        const isErr = Boolean(detail.isError);
        const icon = typeof detail.icon === "string" ? (detail.icon as HudIconType) : undefined;
        triggerOsd(detail.text, detail.durationMs ?? (isErr ? 3000 : 1400), isErr, icon);
      }
    };

    window.addEventListener("show-osd", handleOsd);
    return () => {
      window.removeEventListener("show-osd", handleOsd);
      clearTimers();
    };
  }, [triggerOsd, clearTimers]);

  return {
    osdText,
    osdIcon,
    isOsdClosing,
    isOsdError,
    triggerOsd,
    clearOsd,
    getOsdText,
  };
}
