import { invoke } from "@tauri-apps/api/core";
import { saveLocale } from "../i18n/index";
import {
  applyAccentColor,
  saveCustomColors,
  saveGlowIntensity,
  savePlayerTheme,
} from "../theme/colors";
import { saveControlBarStyle } from "../theme/controlBarStyle";
import {
  beginSettingsBatch,
  dispatchSettingsChanged,
  endSettingsBatch,
} from "../theme/events";
import {
  getGlassTint,
  getGlassTintShaderParams,
  getPlayerTheme,
  saveGlassBlur,
  saveGlassDispersion,
  saveGlassRefraction,
  saveGlassTint,
  setPlayerTheme,
  type PlayerTheme,
} from "../theme/liquidGlass/preferences";
import {
  initActiveCustomFont,
  saveUiFont,
  saveUiOpacity,
  saveUiRadius,
  saveUiScale,
  saveUiSettingsStyle,
  type UiFontId,
} from "../theme/tokens";
import { saveAmbientSettings } from "../utils/ambientPreviewQueue";
import { normalizeAmbientSettings } from "../utils/ambientSettingsUtils";
import {
  isTabAnimationStyle,
  normalizeAnimationPreferences,
  setAnimationsEnabled,
  setTabAnimationStyle,
  updateAnimationPreferences,
} from "../utils/animationUtils";
import {
  UTILITY_CARDS_CHANGED_EVENT,
  saveUtilityCards,
} from "../utils/controlBarUtilityLayout";
import { saveHeatmapConfig } from "../utils/heatmapConfig";
import { saveCustomHotkeys } from "../utils/hotkeyUtils";
import {
  saveSeekStepSeconds,
  saveSkipOpeningSeconds,
} from "../utils/seekUtils";
import { saveTimeFormat } from "../utils/timeFormatUtils";
import { saveTimePosition } from "../utils/timePositionUtils";
import { saveVisualizerConfig } from "../utils/visualizerConfig";
import {
  isKnownGlassTintId,
  isKnownPlayerThemeId,
  normalizePresetBarStyle,
  resolvePresetInterfaceTheme,
  type SettingsPreset,
  type SettingsPresetData,
} from "./types";

export const ACTIVE_PRESET_STORAGE_KEY = "l-mpv-active-preset-id";

/**
 * Gets the ID of the last applied or saved preset.
 */
export function getSavedActivePresetId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_PRESET_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * Records the active preset ID in storage.
 */
export function saveActivePresetId(id: string | null): void {
  try {
    if (id) {
      localStorage.setItem(ACTIVE_PRESET_STORAGE_KEY, id);
    } else {
      localStorage.removeItem(ACTIVE_PRESET_STORAGE_KEY);
    }
  } catch (error) {
    console.error("Failed to save active preset ID:", error);
  }
}

function syncInterfaceThemeDomAttributes(targetInterfaceTheme: PlayerTheme): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  const root = document.documentElement;
  if (typeof root.setAttribute !== "function" || !root.style) return;

  if (targetInterfaceTheme === "glass") {
    const tintParams = getGlassTintShaderParams(getGlassTint());
    root.setAttribute("data-interface-theme", "glass");
    if (tintParams && typeof tintParams.fallbackRgb === "string") {
      root.style.setProperty("--glass-tint-rgb", tintParams.fallbackRgb);
    }
  } else {
    root.removeAttribute("data-interface-theme");
    root.removeAttribute("data-liquid-glass-active");
    root.style.removeProperty("--glass-tint-rgb");
  }
}

function applyThemeAndColors(
  data: SettingsPresetData,
  resolvedWindowsHex: string | null,
): PlayerTheme {
  const explicitInterfaceTheme = resolvePresetInterfaceTheme(data);
  const targetInterfaceTheme: PlayerTheme =
    explicitInterfaceTheme ?? (getPlayerTheme() === "glass" ? "glass" : "lmpv");

  if (explicitInterfaceTheme === "glass" || explicitInterfaceTheme === "lmpv") {
    setPlayerTheme(explicitInterfaceTheme);
  }
  if (typeof data.liquidGlassBlur === "number") {
    saveGlassBlur(data.liquidGlassBlur);
  }
  if (typeof data.liquidGlassRefraction === "number") {
    saveGlassRefraction(data.liquidGlassRefraction);
  }
  if (typeof data.liquidGlassDispersion === "number") {
    saveGlassDispersion(data.liquidGlassDispersion);
  }
  if (isKnownGlassTintId(data.liquidGlassTint)) {
    saveGlassTint(data.liquidGlassTint);
  }

  // Write accent and glow keys before palette/accent application so OKLCH roles
  // compute once against the target glow and accent without stale intermediate state.
  if (data.accentColor) {
    if (data.accentColor === "windows") {
      localStorage.setItem("l-mpv-accent-color", "windows");
      if (resolvedWindowsHex) {
        localStorage.setItem("l-mpv-accent-color-windows", resolvedWindowsHex);
      }
    } else {
      localStorage.setItem("l-mpv-accent-color", data.accentColor);
    }
  }

  if (isKnownPlayerThemeId(data.playerTheme)) {
    savePlayerTheme(data.playerTheme);
  }

  if (data.glowIntensity) {
    saveGlowIntensity(data.glowIntensity);
  }

  if (data.accentColor) {
    applyAccentColor(
      data.accentColor === "windows" ? resolvedWindowsHex || "#7fc7ff" : data.accentColor,
    );
  }

  if (typeof data.uiOpacity === "number") {
    saveUiOpacity(data.uiOpacity);
  }

  syncInterfaceThemeDomAttributes(targetInterfaceTheme);
  return targetInterfaceTheme;
}

function applyLayoutAndTypography(
  data: SettingsPresetData,
  targetInterfaceTheme: PlayerTheme,
): void {
  if (data.uiRadius) {
    if (typeof data.uiRadius === "string") {
      saveUiRadius(data.uiRadius);
    } else {
      saveUiRadius(data.uiRadius.level, data.uiRadius.value);
    }
  }

  if (data.uiScale) {
    saveUiScale(data.uiScale.mode, data.uiScale.value);
  }

  if (data.uiFont) {
    const nextFont = data.uiFont as UiFontId;
    saveUiFont(nextFont);
    if (typeof nextFont === "string" && nextFont.startsWith("custom:")) {
      const maybePromise = initActiveCustomFont(nextFont);
      if (maybePromise && typeof maybePromise.catch === "function") {
        maybePromise.catch((error) => {
          console.warn("Custom preset font unavailable, falling back to sans-serif:", error);
        });
      }
    }
  }

  if (data.timePosition) {
    saveTimePosition(data.timePosition);
  }

  if (data.timeFormat) {
    saveTimeFormat(data.timeFormat);
  }

  // Control bar style is persisted independently for L-MPV and Liquid Glass
  // so applying a single-theme preset never overwrites the other theme's layout.
  const nextLmpvStyle =
    normalizePresetBarStyle(data.lmpvControlBarStyle) ??
    (targetInterfaceTheme !== "glass"
      ? normalizePresetBarStyle(data.controlBarStyle)
      : undefined);
  const nextGlassStyle =
    normalizePresetBarStyle(data.liquidGlassStyle) ??
    (targetInterfaceTheme === "glass"
      ? normalizePresetBarStyle(data.controlBarStyle)
      : undefined);

  if (nextLmpvStyle) {
    saveControlBarStyle(nextLmpvStyle, "lmpv");
  }
  if (nextGlassStyle) {
    saveControlBarStyle(nextGlassStyle, "glass");
  }
  const activeStyle = targetInterfaceTheme === "glass" ? nextGlassStyle : nextLmpvStyle;
  if (activeStyle) {
    window.dispatchEvent(
      new CustomEvent("l-mpv-control-bar-style-changed", {
        detail: activeStyle,
      }),
    );
  }

  if (data.settingsStyle === "modal" || data.settingsStyle === "sidebar") {
    saveUiSettingsStyle(data.settingsStyle);
  }

  if (data.language === "ru" || data.language === "en") {
    saveLocale(data.language);
  }
}

function applyBehaviorAndWidgets(data: SettingsPresetData): void {
  if (typeof data.animationsEnabled === "boolean") {
    setAnimationsEnabled(data.animationsEnabled);
  }
  if (data.animationPreferences && typeof data.animationPreferences === "object") {
    updateAnimationPreferences(
      normalizeAnimationPreferences(data.animationPreferences, data.tabAnimationStyle),
    );
  } else if (isTabAnimationStyle(data.tabAnimationStyle)) {
    setTabAnimationStyle(data.tabAnimationStyle);
  }

  if (typeof data.showTrackNames === "boolean") {
    localStorage.setItem("l-mpv-show-track-names", data.showTrackNames ? "true" : "false");
  }

  if (data.visibleButtons && Object.keys(data.visibleButtons).length > 0) {
    localStorage.setItem("l-mpv-visible-buttons", JSON.stringify(data.visibleButtons));
  }
  if (Array.isArray(data.utilityButtonCards)) {
    saveUtilityCards(data.utilityButtonCards, { notify: false });
    window.dispatchEvent(new Event(UTILITY_CARDS_CHANGED_EVENT));
  }

  if (data.customColors && Array.isArray(data.customColors)) {
    saveCustomColors(data.customColors);
  }

  if (data.visualizer) {
    saveVisualizerConfig(data.visualizer);
  }

  if (data.heatmap) {
    saveHeatmapConfig(data.heatmap);
  }

  if (typeof data.saveTracksToVideoDir === "boolean") {
    localStorage.setItem(
      "l-mpv-save-tracks-to-video-dir",
      data.saveTracksToVideoDir ? "true" : "false",
    );
  }
  if (typeof data.hotloadEnabled === "boolean") {
    localStorage.setItem("l-mpv-hotload-enabled", data.hotloadEnabled ? "true" : "false");
  }
  if (typeof data.skipOpeningSeconds === "number") {
    saveSkipOpeningSeconds(data.skipOpeningSeconds, false);
  }
  if (typeof data.seekStepSeconds === "number") {
    saveSeekStepSeconds(data.seekStepSeconds, false);
  }

  if (data.customHotkeys && Object.keys(data.customHotkeys).length > 0) {
    saveCustomHotkeys(data.customHotkeys);
  }
}

/**
 * Options controlling active-preset persistence when applying a preset.
 */
export interface ApplyPresetOptions {
  /** Whether to record `preset.id` as the active preset ID (defaults to `true`). */
  persistActiveId?: boolean;
}

/**
 * Immediately applies all parameters of the selected preset across both L-MPV and Liquid Glass themes.
 */
export async function applySettingsPreset(
  preset: SettingsPreset,
  options: ApplyPresetOptions = {},
): Promise<void> {
  const { persistActiveId = true } = options;
  const { data } = preset;

  if (data.ambient) {
    const ambient = normalizeAmbientSettings(data.ambient);
    await saveAmbientSettings(ambient);
    window.dispatchEvent(new CustomEvent("l-mpv-ambient-changed", { detail: ambient }));
  }

  // Resolve any async Windows accent lookup before opening the synchronous settings batch
  // so `beginSettingsBatch() ... endSettingsBatch()` executes atomically in a single turn.
  let resolvedWindowsHex: string | null = null;
  if (data.accentColor === "windows") {
    try {
      const winHex = await invoke<string>("get_windows_accent_color");
      if (typeof winHex === "string" && winHex.startsWith("#")) {
        resolvedWindowsHex = winHex;
      }
    } catch (error) {
      console.warn("Could not read Windows system accent color for preset, using fallback:", error);
    }
  }

  beginSettingsBatch();
  try {
    const targetInterfaceTheme = applyThemeAndColors(data, resolvedWindowsHex);
    applyLayoutAndTypography(data, targetInterfaceTheme);
    applyBehaviorAndWidgets(data);

    saveActivePresetId(persistActiveId ? preset.id : null);
    dispatchSettingsChanged();
  } finally {
    endSettingsBatch();
  }

  window.dispatchEvent(new CustomEvent("l-mpv-preset-applied", { detail: preset }));
}
