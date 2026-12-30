/**
 * Utilities for managing the control bar style ("Player Style") in L-MPV:
 * - "capsule": Floating bar with button groups, separate timeline and time islands.
 * - "modern": Unified floating capsule with an embedded timeline (formerly "floating").
 * - "docked": Classic full-width bottom bar with no gaps.
 */

import { dispatchSettingsChanged } from "./events";
import { getPlayerTheme, readGlassLayout, writeGlassLayout, type PlayerTheme } from "./liquidGlass/preferences";

export type ControlBarStyle = "capsule" | "modern" | "docked";

export const CONTROL_BAR_STYLE_STORAGE_KEY = "l-mpv-control-bar-style";
export const DEFAULT_CONTROL_BAR_STYLE: ControlBarStyle = "modern";

export interface ControlBarStyleOption {
  id: ControlBarStyle;
  label: string;
  desc: string;
  badge: string;
}

export const CONTROL_BAR_STYLE_OPTIONS: ControlBarStyleOption[] = [
  {
    id: "capsule",
    label: "Капсула",
    desc: "Парящая панель с группами кнопок, отдельным таймлайном и временем",
    badge: "Новинка",
  },
  {
    id: "modern",
    label: "Модерн",
    desc: "Единая парящая капсула со встроенным таймлайном",
    badge: "Современный",
  },
  {
    id: "docked",
    label: "Классический",
    desc: "Сплошная панель во всю ширину окна без зазоров",
    badge: "Классический",
  },
];

/**
 * Reads the saved control bar style from localStorage with validation
 * and automatic migration of the legacy "floating" value -> "modern".
 */
export function getSavedControlBarStyle(theme: PlayerTheme = getPlayerTheme()): ControlBarStyle {
  try {
    const saved = theme === "glass" ? readGlassLayout() : localStorage.getItem(CONTROL_BAR_STYLE_STORAGE_KEY);
    if (saved === "floating" || saved === "modern") {
      return "modern";
    }
    if (saved === "capsule" || saved === "docked") {
      return saved;
    }
  } catch (e) {
    console.error("Ошибка чтения стиля плеера из localStorage:", e);
  }
  return DEFAULT_CONTROL_BAR_STYLE;
}

/**
 * Saves the control bar style to localStorage and dispatches a global event.
 */
export function saveControlBarStyle(style: ControlBarStyle | "floating", theme: PlayerTheme = getPlayerTheme()): void {
  try {
    const normalizedStyle: ControlBarStyle = style === "floating" ? "modern" : style;
    if (theme === "glass") {
      writeGlassLayout(normalizedStyle);
    } else {
      localStorage.setItem(CONTROL_BAR_STYLE_STORAGE_KEY, normalizedStyle);
    }
  } catch (e) {
    console.error("Ошибка сохранения стиля плеера в localStorage:", e);
  }
  dispatchSettingsChanged();
}
