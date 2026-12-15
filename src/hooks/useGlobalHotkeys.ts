import { useEffect, useState } from "react";
import {
  getCustomHotkeys,
  isKeyboardEventMatch,
} from "../utils/hotkeyUtils";

export type ExecuteAction = (
  actionId: string,
  coords?: { x: number; y: number },
) => Promise<void>;

/** Minimal slice of App state read by the global keydown dispatcher. */
export interface KeydownLatest {
  showSettings: boolean;
  hotkeys: Record<string, string[]>;
  isFullscreen: boolean;
  toggleFullscreen: () => unknown;
}

/**
 * Owns the customizable hotkeys map and keeps it synced with settings.
 * Pure relocation of App logic.
 */
export function useHotkeysState(): Record<string, string[]> {
  const [hotkeys, setHotkeys] = useState(getCustomHotkeys());

  useEffect(() => {
    const updateHotkeys = () => setHotkeys(getCustomHotkeys());
    window.addEventListener("l-mpv-settings-changed", updateHotkeys);
    return () => window.removeEventListener("l-mpv-settings-changed", updateHotkeys);
  }, []);

  return hotkeys;
}

/**
 * Global keydown dispatcher: settings-aware guards, Escape handling and
 * custom hotkey matching. Pure relocation of App logic.
 */
export function useKeydownDispatcher(
  executeAction: ExecuteAction,
  latestRef: { readonly current: KeydownLatest },
) {
  useEffect(() => {
    const handleKeyDown = async (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.closest(".color-picker-modal")) return;
      if (target?.closest(".navigation-popover, .saved-playlists__source-trigger")) return;

      const isSlider = target?.getAttribute("role") === "slider" && !target?.closest(".timeline");
      const isEditing = target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || target instanceof HTMLSelectElement
        || target?.isContentEditable
        || isSlider;
      if (isEditing) return;

      // If an interactive button is focused, let its local handler process Space and Enter
      const isButton = target instanceof HTMLButtonElement
        || target?.getAttribute("role") === "button";
      if (isButton && (e.code === "Space" || e.code === "Enter" || e.key === " " || e.key === "Enter")) {
        return;
      }

      const inSettings = latestRef.current.showSettings
        && Boolean(target?.closest(".settings-side-panel, .modal--settings"));
      const curHotkeys = latestRef.current.hotkeys;
      if (inSettings) {
        if (e.key === "Escape") return;
        const settingsCodes = curHotkeys.settings || [];
        if (!settingsCodes.some((code) => isKeyboardEventMatch(e, code))) {
          return;
        }
        e.preventDefault();
        executeAction("settings");
        return;
      }

      if (document.querySelector(".screenshots-modal-overlay")) {
        if (e.key === "Escape") return;
        const galleryCodes = curHotkeys.screenshotsGallery || [];
        if (!galleryCodes.some((code) => isKeyboardEventMatch(e, code))) {
          return;
        }
        e.preventDefault();
        executeAction("screenshotsGallery");
        return;
      }

      if (e.code === "Escape" && latestRef.current.isFullscreen) {
        e.preventDefault();
        latestRef.current.toggleFullscreen();
        return;
      }

      for (const actionId of Object.keys(curHotkeys)) {
        const customCodes = curHotkeys[actionId] || [];
        const isMatch = customCodes.some(c => isKeyboardEventMatch(e, c));

        if (isMatch) {
          e.preventDefault();
          executeAction(actionId);
          return;
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [executeAction]);
}
