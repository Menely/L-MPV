import { useEffect, useState } from "react";
import {
  getSavedTimePosition,
  type TimeDisplayPosition,
} from "../utils/timePositionUtils";
import {
  getSavedTimeFormat,
  type TimeFormatMode,
} from "../utils/timeFormatUtils";
import {
  getSavedControlBarStyle,
  type ControlBarStyle,
} from "../theme/controlBarStyle";
import { getPlayerTheme } from "../theme/liquidGlass/preferences";

const TRACK_NAMES_KEY = "l-mpv-show-track-names";
const VISIBLE_BUTTONS_KEY = "l-mpv-visible-buttons";

/** Events that may change control-bar settings written by any surface. */
const SYNC_EVENTS = [
  "l-mpv-settings-changed",
  "l-mpv-interface-theme-changed",
  "l-mpv-player-theme-changed",
  "l-mpv-time-format-changed",
  "l-mpv-control-bar-style-changed",
] as const;

export interface ControlBarSettingsOptions {
  /** Fallback when nothing is stored yet (PlayerControls ships a full default set). */
  defaultVisibleButtons?: Record<string, boolean>;
}

/**
 * Shared control-bar settings state (track names, button visibility, time
 * position/format, bar style) with cross-surface auto-sync. Replaces the
 * duplicated localStorage blocks in PlayerControls and ContextMenu.
 * Components keep calling save*() themselves before/after local updates,
 * exactly as before — the hook only mirrors persisted values.
 */
export function useControlBarSettings(options?: ControlBarSettingsOptions) {
  const [showTrackNames, setShowTrackNames] = useState<boolean>(() => {
    const saved = localStorage.getItem(TRACK_NAMES_KEY);
    return saved !== null ? saved === "true" : true;
  });

  const [visibleButtons, setVisibleButtons] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(VISIBLE_BUTTONS_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      /* fall through to defaults */
    }
    return options?.defaultVisibleButtons ?? {};
  });

  const [timePosition, setTimePosition] = useState<TimeDisplayPosition>(() => getSavedTimePosition());
  const [timeFormat, setTimeFormat] = useState<TimeFormatMode>(() => getSavedTimeFormat());
  const [controlBarStyle, setControlBarStyle] = useState<ControlBarStyle>(() =>
    getSavedControlBarStyle(getPlayerTheme()),
  );

  useEffect(() => {
    const updateSetting = () => {
      const saved = localStorage.getItem(TRACK_NAMES_KEY);
      setShowTrackNames(saved !== null ? saved === "true" : true);
      try {
        const savedBtns = localStorage.getItem(VISIBLE_BUTTONS_KEY);
        if (savedBtns) setVisibleButtons(JSON.parse(savedBtns));
      } catch {
        /* keep current on malformed JSON */
      }
      setTimePosition(getSavedTimePosition());
      setTimeFormat(getSavedTimeFormat());
      setControlBarStyle(getSavedControlBarStyle(getPlayerTheme()));
    };
    for (const name of SYNC_EVENTS) window.addEventListener(name, updateSetting);
    return () => {
      for (const name of SYNC_EVENTS) window.removeEventListener(name, updateSetting);
    };
  }, []);

  return {
    showTrackNames,
    setShowTrackNames,
    visibleButtons,
    setVisibleButtons,
    timePosition,
    setTimePosition,
    timeFormat,
    setTimeFormat,
    controlBarStyle,
    setControlBarStyle,
  };
}
