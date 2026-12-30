import { isTimelinePreviewEnabled, setTimelinePreviewEnabled } from "../utils/timelinePreviewPreference";
import { getFavoriteModel, setFavoriteModel } from "../utils/favoriteModel";
import { EXPLORER_FILTER_KEY, savedExplorerFilter } from "../utils/explorerPanel";
import { parseNavigationPin, readNavigationPin, saveNavigationPin, NAVIGATION_PIN_EVENT } from "../utils/navigationPanelPin";
/**
 * Two-way synchronization module for L-MPV visual settings with portable config/settings.json.
 *
 * Ensures persistence of user styling (theme, font, colors, scale,
 * border radius, opacity, hotkeys, and playlist width) regardless of WebView2
 * local cache state and when moving the portable player folder.
 */

import { invoke } from "@tauri-apps/api/core";
import {
  ANIMATION_PREFERENCES_CHANGED_EVENT,
  TAB_ANIMATION_STYLE_CHANGED_EVENT,
  applyAnimationPreferencesToDom,
  applyAnimationsFlagToDom,
  fromAnimationPreferencesDto,
  getAnimationPreferences,
  getAnimationPreferencesRawStamp,
  getTabAnimationStyle,
  toAnimationPreferencesDto,
  updateAnimationPreferences,
  type AnimationPreferencesDto,
  type TabAnimationStyle,
} from "../utils/animationUtils";
import { reportDiagnostic } from "../utils/appLogger";
import { isVolumeIndicatorEnabled, setVolumeIndicatorEnabled, isVolumeOsdEnabled, setVolumeOsdEnabled } from "../utils/volumeFeedback";
import {
  getSavedPlayerTheme,
  savePlayerTheme,
  getGlowIntensity,
  saveGlowIntensity,
  getCustomColors,
  saveCustomColors,
  applyAccentColor,
  applyPlayerTheme,
  isCurrentColorStateApplied,
  isPlayerThemeId,
  type GlowIntensity,
} from "./colors";
import {
  GLASS_OPTICS_CHANGED_EVENT,
  INTERFACE_THEME_CHANGED_EVENT,
  isSettingsBatchActive,
} from "./events";
import {
  getExplicitSavedAppIcon,
  saveAppIcon,
  type AppIconVariantId,
} from "./appIcons";
import {
  getSavedUiRadius,
  saveUiRadius,
  getSavedUiScale,
  saveUiScale,
  getSavedUiOpacity,
  saveUiOpacity,
  getSavedUiFont,
  saveUiFont,
  applyUiRadius,
  applyUiScale,
  applyUiOpacity,
  applyUiFont,
  initActiveCustomFont,
  isUiFontApplied,
  isUiOpacityApplied,
  isUiRadiusApplied,
  isUiScaleApplied,
  getSavedUiSettingsStyle,
  saveUiSettingsStyle,
  UiSettingsStyle,
  UiFontId,
  UiRadiusLevel,
  UiScaleMode,
} from "./tokens";
import {
  getSavedControlBarStyle,
  saveControlBarStyle,
  ControlBarStyle,
} from "./controlBarStyle";
import {
  getGlassBlur,
  getGlassDispersion,
  getGlassRefraction,
  getGlassTint,
  getGlassTintShaderParams,
  getPlayerTheme,
  saveGlassBlur,
  saveGlassDispersion,
  saveGlassRefraction,
  saveGlassTint,
  setPlayerTheme,
  isGlassTintId,
} from "./liquidGlass/preferences";
import {
  getSavedUtilityCards,
  saveUtilityCards,
  UTILITY_CARDS_CHANGED_EVENT,
} from "../utils/controlBarUtilityLayout";
import {
  getSavedTimePosition,
  saveTimePosition,
  TimeDisplayPosition,
} from "../utils/timePositionUtils";
import {
  getSavedTimeFormat,
  saveTimeFormat,
  TimeFormatMode,
} from "../utils/timeFormatUtils";
import {
  getCustomHotkeys,
  HOTKEYS_SCHEMA_VERSION,
  saveCustomHotkeys,
} from "../utils/hotkeyUtils";
import {
  getSavedSeekStepSeconds,
  getSavedSkipOpeningSeconds,
  saveSeekStepSeconds,
  saveSkipOpeningSeconds,
} from "../utils/seekUtils";
import { saveLocale, getEffectiveLocale, type Locale } from "../i18n/index";
import {
  getHeatmapConfig,
  saveHeatmapConfig,
  HeatmapConfig,
  HEATMAP_CONFIG_CHANGED_EVENT,
} from "../utils/heatmapConfig";

export interface StoredVisualizerSettings {
  enabled: boolean;
  placement: string;
  mode: string;
  theme: string;
  height: number;
}

export interface UiSettings {
  player_theme?: string;
  ui_font?: string;
  accent_color?: string;
  glow_intensity?: string;
  app_icon_variant?: string;
  ui_opacity?: number;
  ui_radius_level?: string;
  ui_radius_value?: number;
  ui_scale_mode?: string;
  ui_scale_value?: number;
  control_bar_style?: string;
  player_interface_theme?: string;
  liquid_glass_control_bar_style?: string;
  liquid_glass_blur?: number;
  liquid_glass_refraction?: number;
  liquid_glass_dispersion?: number;
  liquid_glass_tint?: string;
  time_position?: string;
  time_format?: string;
  animations_enabled?: boolean;
  tab_animation_style?: TabAnimationStyle;
  animation_preferences?: AnimationPreferencesDto;
  show_track_names?: boolean;
  volume_indicator_enabled?: boolean;
  timeline_preview_enabled?: boolean;
  explorer_playable_only?: boolean;
  navigation_panel_pin?: { top: number; height: number } | null;
  volume_indicator_osd?: boolean;
  favorite_upscale_model?: string;
  playlist_width?: number;
  custom_colors?: string[];
  visible_buttons?: Record<string, boolean>;
  utility_button_cards?: string[][];
  custom_hotkeys?: Record<string, string[]>;
  hotkeys_schema_version?: number;
  language?: string;
  settings_style?: string;
  hide_controls_in_upper_half?: boolean;
  hotload_enabled?: boolean;
  save_tracks_to_video_dir?: boolean;
  skip_opening_seconds?: number;
  seek_step_seconds?: number;
  visualizer_config?: StoredVisualizerSettings;
  heatmap_config?: HeatmapConfig;
}

const UI_SYNC_PENDING_KEY = "l-mpv-ui-sync-pending";

let isHydrating = false;
let hydrationBlocked = false;
let hydrationRetryTimer: ReturnType<typeof setTimeout> | null = null;
let isApplyingHydration = false;
let isApplyingVisualSettings = false;
let pendingHydrationSnapshot: UiSettings | null = null;
let pendingDiskSnapshot: UiSettings | null = null;
let syncWriteInFlight: Promise<void> | null = null;
let syncDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let syncRetryTimer: ReturnType<typeof setTimeout> | null = null;
let syncRetryDelay = 500;

/** Returns true while a settings snapshot from disk is being applied to localStorage. */
export function isApplyingSettingsHydration(): boolean {
  return isApplyingHydration;
}

function markUiSyncPending(): void {
  try {
    localStorage.setItem(UI_SYNC_PENDING_KEY, "true");
  } catch {}
}

function hasUiSyncPending(): boolean {
  try {
    return localStorage.getItem(UI_SYNC_PENDING_KEY) === "true";
  } catch {
    return false;
  }
}

function scheduleSyncRetry(): void {
  if (syncRetryTimer !== null || !pendingDiskSnapshot) return;
  syncRetryTimer = setTimeout(() => {
    syncRetryTimer = null;
    void flushUiSettingsQueue();
  }, syncRetryDelay);
  syncRetryDelay = Math.min(syncRetryDelay * 2, 30000);
}

async function flushUiSettingsQueue(): Promise<void> {
  if (syncWriteInFlight || !pendingDiskSnapshot) return;
  if (syncRetryTimer !== null) {
    clearTimeout(syncRetryTimer);
    syncRetryTimer = null;
  }
  const snapshot = pendingDiskSnapshot;
  pendingDiskSnapshot = null;
  let retryQueued = false;
  const request = invoke<void>("save_ui_settings", { ui: snapshot })
    .then(() => {
      syncRetryDelay = 500;
      if (!pendingDiskSnapshot && syncDebounceTimer === null) {
        try {
          localStorage.removeItem(UI_SYNC_PENDING_KEY);
        } catch {}
      }
    })
    .catch((error) => {
      const msg = error instanceof Error ? error.message : String(error);
      reportDiagnostic(
        "ERROR",
        "settings-sync",
        `Ошибка сохранения настроек интерфейса в config/settings.json: ${msg}`,
        `settings-sync:save:${msg}`,
      );
      if (!pendingDiskSnapshot) {
        pendingDiskSnapshot = snapshot;
        retryQueued = true;
      }
      scheduleSyncRetry();
    })
    .finally(() => {
      syncWriteInFlight = null;
      if (pendingDiskSnapshot && !retryQueued) void flushUiSettingsQueue();
    });
  syncWriteInFlight = request;
  await request;
}

function queueUiSettingsSnapshot(snapshot: UiSettings): void {
  pendingDiskSnapshot = snapshot;
  markUiSyncPending();
  if (syncRetryTimer !== null) {
    clearTimeout(syncRetryTimer);
    syncRetryTimer = null;
  }
  syncRetryDelay = 500;
  void flushUiSettingsQueue();
}

const SYNC_VISUALIZER_PLACEMENTS = ["above_timeline", "toolbar", "inside_timeline", "off"] as const;
const SYNC_VISUALIZER_MODES = ["waveform", "spectrum", "bars", "matrix", "ribbon", "particles", "circular", "blob", "strings"] as const;
const SYNC_VISUALIZER_THEMES = [
  "accent",
  "pastel",
  "neon",
  "sunset",
  "aurora",
  "ocean",
  "crimson",
  "mint",
  "violet",
  "gold",
  "fire",
  "ice",
  "matrix",
  "plasma",
] as const;

/**
 * Collect all active visual settings from localStorage and system utilities.
 */
export function collectCurrentUiSettings(): UiSettings {
  const uiRadius = getSavedUiRadius();
  const uiScale = getSavedUiScale();

  let visibleButtons: Record<string, boolean> | undefined = undefined;
  try {
    const rawButtons = localStorage.getItem("l-mpv-visible-buttons");
    if (rawButtons) {
      visibleButtons = JSON.parse(rawButtons);
    }
  } catch (e) {
    console.error("[UiSettingsSync] Ошибка чтения видимости кнопок:", e);
  }

  let visualizerConfig: StoredVisualizerSettings | undefined;
  try {
    const rawVisualizer = localStorage.getItem("l-mpv-visualizer-settings");
    if (rawVisualizer) {
      const parsed = JSON.parse(rawVisualizer) as Partial<StoredVisualizerSettings>;
      const height = Number(parsed.height);
      visualizerConfig = {
        enabled: parsed.enabled === true,
        placement: (SYNC_VISUALIZER_PLACEMENTS as readonly string[]).includes(parsed.placement || "") ? parsed.placement! : "above_timeline",
        mode: (SYNC_VISUALIZER_MODES as readonly string[]).includes(parsed.mode || "") ? parsed.mode! : "waveform",
        theme: (SYNC_VISUALIZER_THEMES as readonly string[]).includes(parsed.theme || "") ? parsed.theme! : "accent",
        height: Number.isFinite(height) ? Math.min(80, Math.max(8, Math.round(height))) : 22,
      };
    }
  } catch (error) {
    console.error("[UiSettingsSync] Ошибка чтения визуализатора:", error);
  }

  let playlistWidth: number | undefined = undefined;
  try {
    const rawWidth = localStorage.getItem("l-mpv-playlist-width");
    if (rawWidth) {
      const parsed = parseInt(rawWidth, 10);
      if (!isNaN(parsed) && parsed >= 360) {
        playlistWidth = parsed;
      }
    }
  } catch (e) {
    console.error("[UiSettingsSync] Ошибка чтения ширины плейлиста:", e);
  }

  return {
    player_theme: getSavedPlayerTheme(),
    ui_font: getSavedUiFont(),
    accent_color: localStorage.getItem("l-mpv-accent-color") || "#7fc7ff",
    glow_intensity: getGlowIntensity(),
    app_icon_variant: getExplicitSavedAppIcon(),
    ui_opacity: getSavedUiOpacity(),
    ui_radius_level: uiRadius.level,
    ui_radius_value: uiRadius.value,
    ui_scale_mode: uiScale.mode,
    ui_scale_value: uiScale.value,
    control_bar_style: getSavedControlBarStyle("lmpv"),
    player_interface_theme: getPlayerTheme(),
    liquid_glass_control_bar_style: getSavedControlBarStyle("glass"),
    liquid_glass_blur: getGlassBlur(),
    liquid_glass_refraction: getGlassRefraction(),
    liquid_glass_dispersion: getGlassDispersion(),
    liquid_glass_tint: getGlassTint(),
    time_position: getSavedTimePosition(),
    time_format: getSavedTimeFormat(),
    animations_enabled: localStorage.getItem("l-mpv-animations-enabled") !== "false",
    tab_animation_style: getTabAnimationStyle(),
    animation_preferences: toAnimationPreferencesDto(getAnimationPreferences()),
    show_track_names: localStorage.getItem("l-mpv-show-track-names") !== "false",
    volume_indicator_enabled: isVolumeIndicatorEnabled(),
    timeline_preview_enabled: isTimelinePreviewEnabled(),
    explorer_playable_only: savedExplorerFilter(),
    navigation_panel_pin: readNavigationPin(),
    volume_indicator_osd: isVolumeOsdEnabled(),
    favorite_upscale_model: getFavoriteModel(),
    playlist_width: playlistWidth,
    custom_colors: getCustomColors(),
    visible_buttons: visibleButtons,
    utility_button_cards: getSavedUtilityCards(),
    custom_hotkeys: getCustomHotkeys(),
    hotkeys_schema_version: HOTKEYS_SCHEMA_VERSION,
    language: getEffectiveLocale(),
    settings_style: getSavedUiSettingsStyle(),
    hide_controls_in_upper_half: localStorage.getItem("l-mpv-hide-controls-upper-half") === "true",
    hotload_enabled: localStorage.getItem("l-mpv-hotload-enabled") === "true",
    save_tracks_to_video_dir: localStorage.getItem("l-mpv-save-tracks-to-video-dir") !== "false",
    skip_opening_seconds: getSavedSkipOpeningSeconds(),
    seek_step_seconds: getSavedSeekStepSeconds(),
    visualizer_config: visualizerConfig,
    heatmap_config: getHeatmapConfig(),
  };
}

/**
 * Debounced asynchronous persistence of UI settings to config/settings.json.
 * Prevents frequent disk writes while dragging sliders smoothly.
 */
export function syncUiSettingsToDisk(delayMs = 400): void {
  if (!isApplyingHydration) markUiSyncPending();
  if (isHydrating || hydrationBlocked) {
    if (!isApplyingHydration) {
      pendingHydrationSnapshot = collectCurrentUiSettings();
    }
    return;
  }

  if (syncDebounceTimer !== null) {
    clearTimeout(syncDebounceTimer);
  }

  syncDebounceTimer = setTimeout(() => {
    syncDebounceTimer = null;
    queueUiSettingsSnapshot(collectCurrentUiSettings());
  }, delayMs);
}

interface AppliedMiscVisualStamp {
  animationsRaw: string | null;
  animationPrefsRaw: string;
  interfaceTheme: string;
  glassFallbackRgb: string;
  windowsAccentActive: boolean;
}

const appliedMiscStamps = new WeakMap<object, AppliedMiscVisualStamp>();

/**
 * Apply visual styling parameters across all DOM elements of the player.
 * Diffs each setting group against the active DOM stamp so unrelated changes
 * (such as dragging Liquid Glass optics sliders) do not recompute palette, scale, or fonts.
 */
export function applyAllVisualSettings(): void {
  if (isApplyingVisualSettings || isSettingsBatchActive()) return;
  isApplyingVisualSettings = true;
  try {
    const root = document.documentElement;
    const prevMisc = appliedMiscStamps.get(root);

    // 1. Animations — single source of truth (class + data attribute + localStorage)
    const animationsRaw = localStorage.getItem("l-mpv-animations-enabled");
    if (!prevMisc || prevMisc.animationsRaw !== animationsRaw) {
      applyAnimationsFlagToDom();
    }
    const animationPrefsRaw = getAnimationPreferencesRawStamp();
    if (!prevMisc || prevMisc.animationPrefsRaw !== animationPrefsRaw) {
      applyAnimationPreferencesToDom();
    }

    // 2. Window palette and harmonized accent color
    const colorNeedsApply = !isCurrentColorStateApplied();
    if (colorNeedsApply) {
      applyPlayerTheme(getSavedPlayerTheme());
    }

    // 3. Interface mode and Liquid Glass fallback tint
    const interfaceTheme = getPlayerTheme();
    const glassFallbackRgb =
      interfaceTheme === "glass"
        ? getGlassTintShaderParams(getGlassTint()).fallbackRgb
        : "";
    if (
      !prevMisc ||
      prevMisc.interfaceTheme !== interfaceTheme ||
      prevMisc.glassFallbackRgb !== glassFallbackRgb ||
      (interfaceTheme === "glass"
        ? root.getAttribute("data-interface-theme") !== "glass"
        : root.hasAttribute("data-interface-theme"))
    ) {
      if (interfaceTheme === "glass") {
        root.setAttribute("data-interface-theme", "glass");
        root.style.setProperty("--glass-tint-rgb", glassFallbackRgb);
      } else {
        root.removeAttribute("data-interface-theme");
        root.removeAttribute("data-liquid-glass-active");
        root.style.removeProperty("--glass-tint-rgb");
      }
    }

    // 4. Border radii
    const curRadius = getSavedUiRadius();
    if (!isUiRadiusApplied(curRadius.level, curRadius.value)) {
      applyUiRadius(curRadius.level, curRadius.value);
    }

    // 5. Scaling
    const curScale = getSavedUiScale();
    if (!isUiScaleApplied(curScale.mode, curScale.value)) {
      applyUiScale(curScale.mode, curScale.value);
    }

    // 6. Opacity (re-apply whenever opacity changed or palette reset inline rgba variables)
    const curOpacity = getSavedUiOpacity();
    if (colorNeedsApply || !isUiOpacityApplied(curOpacity)) {
      applyUiOpacity(curOpacity);
    }

    // 7. Font
    const curFont = getSavedUiFont();
    if (!isUiFontApplied(curFont)) {
      applyUiFont(curFont);
    }
    if (curFont.startsWith("custom:")) {
      void initActiveCustomFont(curFont).catch(() => {});
    }

    // 8. Refresh live Windows accent asynchronously only on cold mount or entering "windows" mode
    const savedAccent = localStorage.getItem("l-mpv-accent-color") || "#7fc7ff";
    const windowsAccentActive = savedAccent === "windows";
    if (windowsAccentActive && (!prevMisc || !prevMisc.windowsAccentActive)) {
      invoke<string>("get_windows_accent_color")
        .then((winHex) => {
          localStorage.setItem("l-mpv-accent-color-windows", winHex);
          applyAccentColor(winHex);
        })
        .catch(() => {
          applyAccentColor("#7fc7ff");
        });
    }

    appliedMiscStamps.set(root, {
      animationsRaw,
      animationPrefsRaw,
      interfaceTheme,
      glassFallbackRgb,
      windowsAccentActive,
    });
  } finally {
    isApplyingVisualSettings = false;
  }
}

function applyUiSettingsSnapshot(ui: UiSettings): boolean {
  let restored = false;
  if (isPlayerThemeId(ui.player_theme)) {
    savePlayerTheme(ui.player_theme);
    restored = true;
  }
  if (ui.ui_font) {
    saveUiFont(ui.ui_font as UiFontId);
    restored = true;
  }
  if (ui.accent_color) {
    localStorage.setItem("l-mpv-accent-color", ui.accent_color);
    restored = true;
  }
  if (ui.glow_intensity && ["off", "soft", "medium", "intense"].includes(ui.glow_intensity)) {
    saveGlowIntensity(ui.glow_intensity as GlowIntensity);
    restored = true;
  }
  if (ui.app_icon_variant) {
    saveAppIcon(ui.app_icon_variant as AppIconVariantId, false);
    restored = true;
  }
  if (typeof ui.ui_opacity === "number") {
    saveUiOpacity(ui.ui_opacity);
    restored = true;
  }
  if (ui.ui_radius_level) {
    saveUiRadius(ui.ui_radius_level as UiRadiusLevel, ui.ui_radius_value);
    restored = true;
  }
  if (ui.ui_scale_mode) {
    saveUiScale(ui.ui_scale_mode as UiScaleMode, ui.ui_scale_value);
    restored = true;
  }
  if (ui.control_bar_style) {
    saveControlBarStyle(ui.control_bar_style as ControlBarStyle, "lmpv");
    restored = true;
  }
  if (ui.liquid_glass_control_bar_style) {
    saveControlBarStyle(ui.liquid_glass_control_bar_style as ControlBarStyle, "glass");
    restored = true;
  }
  if (typeof ui.liquid_glass_blur === "number" && Number.isFinite(ui.liquid_glass_blur)) {
    saveGlassBlur(ui.liquid_glass_blur);
    restored = true;
  }
  if (typeof ui.liquid_glass_refraction === "number" && Number.isFinite(ui.liquid_glass_refraction)) {
    saveGlassRefraction(ui.liquid_glass_refraction);
    restored = true;
  }
  if (typeof ui.liquid_glass_dispersion === "number" && Number.isFinite(ui.liquid_glass_dispersion)) {
    saveGlassDispersion(ui.liquid_glass_dispersion);
    restored = true;
  }
  if (isGlassTintId(ui.liquid_glass_tint)) {
    saveGlassTint(ui.liquid_glass_tint);
    restored = true;
  }
  if (ui.player_interface_theme === "lmpv" || ui.player_interface_theme === "glass") {
    setPlayerTheme(ui.player_interface_theme);
    restored = true;
  }
  if (ui.time_position) {
    saveTimePosition(ui.time_position as TimeDisplayPosition);
    restored = true;
  }
  if (ui.time_format) {
    saveTimeFormat(ui.time_format as TimeFormatMode);
    restored = true;
  }
  if (typeof ui.animations_enabled === "boolean") {
    localStorage.setItem("l-mpv-animations-enabled", ui.animations_enabled ? "true" : "false");
    restored = true;
  }
  const animPatch = fromAnimationPreferencesDto(
    ui.animation_preferences,
    ui.tab_animation_style,
  );
  if (Object.keys(animPatch).length > 0) {
    updateAnimationPreferences(animPatch);
    restored = true;
  }
  if (typeof ui.show_track_names === "boolean") {
    localStorage.setItem("l-mpv-show-track-names", ui.show_track_names ? "true" : "false");
    restored = true;
  }
  if (typeof ui.favorite_upscale_model === "string" && getFavoriteModel() !== ui.favorite_upscale_model) {
    setFavoriteModel(ui.favorite_upscale_model);
    restored = true;
  }
  if (typeof ui.timeline_preview_enabled === "boolean") {
    setTimelinePreviewEnabled(ui.timeline_preview_enabled);
    restored = true;
  }
  if (typeof ui.explorer_playable_only === "boolean") {
    localStorage.setItem(EXPLORER_FILTER_KEY, String(ui.explorer_playable_only));
    restored = true;
  }
  if (Object.prototype.hasOwnProperty.call(ui, "navigation_panel_pin")) {
    saveNavigationPin(parseNavigationPin(ui.navigation_panel_pin), false);
    window.dispatchEvent(new Event(NAVIGATION_PIN_EVENT));
    restored = true;
  }
  if (typeof ui.volume_indicator_osd === "boolean") {
    setVolumeOsdEnabled(ui.volume_indicator_osd);
    restored = true;
  }
  if (typeof ui.volume_indicator_enabled === "boolean") {
    setVolumeIndicatorEnabled(ui.volume_indicator_enabled);
    restored = true;
  }
  if (typeof ui.playlist_width === "number" && ui.playlist_width >= 360) {
    localStorage.setItem("l-mpv-playlist-width", ui.playlist_width.toString());
    restored = true;
  }
  if (ui.custom_colors && Array.isArray(ui.custom_colors)) {
    saveCustomColors(ui.custom_colors);
    restored = true;
  }
  if (ui.visible_buttons && typeof ui.visible_buttons === "object") {
    localStorage.setItem("l-mpv-visible-buttons", JSON.stringify(ui.visible_buttons));
    restored = true;
  }
  if (Array.isArray(ui.utility_button_cards)) {
    saveUtilityCards(ui.utility_button_cards, { notify: false });
    restored = true;
  }
  if (ui.custom_hotkeys && typeof ui.custom_hotkeys === "object") {
    saveCustomHotkeys(ui.custom_hotkeys, ui.hotkeys_schema_version ?? 0);
    restored = true;
  }
  if (ui.language === "ru" || ui.language === "en") {
    saveLocale(ui.language as Locale);
    restored = true;
  }
  if (ui.settings_style === "modal" || ui.settings_style === "sidebar") {
    saveUiSettingsStyle(ui.settings_style as UiSettingsStyle);
    restored = true;
  }
  if (typeof ui.hide_controls_in_upper_half === "boolean") {
    localStorage.setItem("l-mpv-hide-controls-upper-half", ui.hide_controls_in_upper_half ? "true" : "false");
    restored = true;
  }
  if (typeof ui.hotload_enabled === "boolean") {
    localStorage.setItem("l-mpv-hotload-enabled", ui.hotload_enabled ? "true" : "false");
    restored = true;
  }
  if (typeof ui.save_tracks_to_video_dir === "boolean") {
    localStorage.setItem("l-mpv-save-tracks-to-video-dir", ui.save_tracks_to_video_dir ? "true" : "false");
    restored = true;
  }
  if (typeof ui.skip_opening_seconds === "number" && Number.isFinite(ui.skip_opening_seconds)) {
    saveSkipOpeningSeconds(ui.skip_opening_seconds, false);
    restored = true;
  }
  if (typeof ui.seek_step_seconds === "number" && Number.isFinite(ui.seek_step_seconds)) {
    saveSeekStepSeconds(ui.seek_step_seconds, false);
    restored = true;
  }
  if (ui.visualizer_config && typeof ui.visualizer_config === "object") {
    const visualizer = ui.visualizer_config;
    const height = Number(visualizer.height);
    localStorage.setItem("l-mpv-visualizer-settings", JSON.stringify({
      enabled: visualizer.enabled === true,
      placement: (SYNC_VISUALIZER_PLACEMENTS as readonly string[]).includes(visualizer.placement) ? visualizer.placement : "above_timeline",
      mode: (SYNC_VISUALIZER_MODES as readonly string[]).includes(visualizer.mode) ? visualizer.mode : "waveform",
      theme: (SYNC_VISUALIZER_THEMES as readonly string[]).includes(visualizer.theme) ? visualizer.theme : "accent",
      height: Number.isFinite(height) ? Math.min(80, Math.max(8, Math.round(height))) : 22,
    } satisfies StoredVisualizerSettings));
    restored = true;
  }
  if (ui.heatmap_config && typeof ui.heatmap_config === "object") {
    saveHeatmapConfig(ui.heatmap_config);
    restored = true;
  }
  return restored;
}

function scheduleHydrationRetry(): void {
  if (hydrationRetryTimer !== null) return;
  hydrationRetryTimer = setTimeout(() => {
    hydrationRetryTimer = null;
    void hydrateUiSettingsFromDisk();
  }, 2000);
}

/**
 * Hydrates visual settings from config/settings.json on cold application startup.
 * If parameters are already saved in the config file, restores them to localStorage
 * and activates them in the DOM immediately.
 */
export async function hydrateUiSettingsFromDisk(): Promise<void> {
  if (isHydrating) return;
  isHydrating = true;
  isApplyingHydration = false;
  try {
    if (localStorage.getItem(UI_SYNC_PENDING_KEY) === "true") {
      pendingHydrationSnapshot = collectCurrentUiSettings();
    }
  } catch {}
  let restored = false;
  let hydrationSucceeded = false;
  let localSnapshot: UiSettings | null = null;

  try {
    const ui = await invoke<UiSettings>("get_ui_settings");
    hydrationSucceeded = true;
    isApplyingHydration = true;
    try {
      if (ui) restored = applyUiSettingsSnapshot(ui);
      if (ui?.app_icon_variant) {
        void invoke("sync_window_app_icon").catch(() => {});
      }
    } finally {
      isApplyingHydration = false;
    }
  } catch (error) {
    isApplyingHydration = false;
    const msg = error instanceof Error ? error.message : String(error);
    reportDiagnostic(
      "ERROR",
      "settings-sync",
      `Ошибка гидратации визуальных настроек с диска: ${msg}`,
      "settings-sync:hydrate",
    );
  }

  localSnapshot = pendingHydrationSnapshot;
  pendingHydrationSnapshot = null;
  if (localSnapshot) {
    isApplyingHydration = true;
    try {
      applyUiSettingsSnapshot(localSnapshot);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      reportDiagnostic(
        "ERROR",
        "settings-sync",
        `Ошибка применения локального снимка во время гидратации: ${msg}`,
        "settings-sync:local-snapshot",
      );
    } finally {
      isApplyingHydration = false;
    }
  }
  try {
    applyAllVisualSettings();
  } finally {
    isHydrating = false;
  }

  pendingHydrationSnapshot = null;
  if (!hydrationSucceeded) {
    hydrationBlocked = true;
    if (localSnapshot) pendingHydrationSnapshot = localSnapshot;
    scheduleHydrationRetry();
    return;
  }

  hydrationBlocked = false;
  if (hydrationRetryTimer !== null) {
    clearTimeout(hydrationRetryTimer);
    hydrationRetryTimer = null;
  }
  if (localSnapshot) {
    queueUiSettingsSnapshot(localSnapshot);
  } else if (!restored) {
    queueUiSettingsSnapshot(collectCurrentUiSettings());
  }
}

/**
 * Immediately flushes UI parameters to disk without waiting for debounce.
 * Guarantees saving settings and custom hotkeys before window unload.
 */
export function flushUiSettingsNow(): void {
  if (isHydrating || hydrationBlocked) {
    return;
  }
  const hasPendingLocalChanges =
    syncDebounceTimer !== null ||
    pendingDiskSnapshot !== null ||
    hasUiSyncPending();
  if (!hasPendingLocalChanges) {
    return;
  }
  if (syncDebounceTimer !== null) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
  }
  const snapshot = collectCurrentUiSettings();
  queueUiSettingsSnapshot(snapshot);
}

/**
 * Initializes automatic UI parameter synchronization with disk.
 * Listens for user events changing theme, color, scale, etc.
 */
export function initUiSettingsAutoSync(): () => void {
  const handleSettingsChanged = () => {
    if (isApplyingHydration || isApplyingVisualSettings) return;
    if (isSettingsBatchActive()) return;
    syncUiSettingsToDisk(400);
  };

  const handleBeforeUnload = () => {
    flushUiSettingsNow();
  };

  // Pure DOM-apply events (e.g. `l-mpv-accent-color-changed`) must not trigger disk writes;
  // every user mutation emits `l-mpv-settings-changed`.
  const events = [
    "l-mpv-settings-changed",
    GLASS_OPTICS_CHANGED_EVENT,
    INTERFACE_THEME_CHANGED_EVENT,
    "l-mpv-glass-tint-changed",
    UTILITY_CARDS_CHANGED_EVENT,
    HEATMAP_CONFIG_CHANGED_EVENT,
    "l-mpv-player-theme-changed",
    "l-mpv-ui-scale-changed",
    "l-mpv-glow-changed",
    "l-mpv-ui-opacity-changed",
    "l-mpv-ui-radius-changed",
    "l-mpv-ui-font-changed",
    "l-mpv-control-bar-style-changed",
    "l-mpv-time-position-changed",
    "l-mpv-time-format-changed",
    TAB_ANIMATION_STYLE_CHANGED_EVENT,
    ANIMATION_PREFERENCES_CHANGED_EVENT,
  ];

  events.forEach((evt) => window.addEventListener(evt, handleSettingsChanged));
  window.addEventListener("storage", handleSettingsChanged);
  window.addEventListener("beforeunload", handleBeforeUnload);

  return () => {
    events.forEach((evt) => window.removeEventListener(evt, handleSettingsChanged));
    window.removeEventListener("storage", handleSettingsChanged);
    window.removeEventListener("beforeunload", handleBeforeUnload);
    if (syncDebounceTimer !== null) {
      clearTimeout(syncDebounceTimer);
      syncDebounceTimer = null;
    }
    if (hydrationRetryTimer !== null) {
      clearTimeout(hydrationRetryTimer);
      hydrationRetryTimer = null;
    }
    if (syncRetryTimer !== null) {
      clearTimeout(syncRetryTimer);
      syncRetryTimer = null;
    }
  };
}
