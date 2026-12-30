import { invoke } from "@tauri-apps/api/core";
import { getEffectiveLocale } from "../i18n/index";
import {
  getCustomColors,
  getGlowIntensity,
  getSavedPlayerTheme,
} from "../theme/colors";
import { getSavedControlBarStyle } from "../theme/controlBarStyle";
import {
  DEFAULT_GLASS_BLUR,
  DEFAULT_GLASS_DISPERSION,
  DEFAULT_GLASS_REFRACTION,
  DEFAULT_GLASS_TINT,
  getGlassBlur,
  getGlassDispersion,
  getGlassRefraction,
  getGlassTint,
  getPlayerTheme,
  type PlayerTheme,
} from "../theme/liquidGlass/preferences";
import {
  getSavedUiFont,
  getSavedUiRadius,
  getSavedUiScale,
  getSavedUiSettingsStyle,
} from "../theme/tokens";
import {
  normalizeAmbientSettings,
  type AmbientPresetSettings,
} from "../utils/ambientSettingsUtils";
import {
  areAnimationPreferencesEqual,
  getAnimationPreferences,
  getTabAnimationStyle,
  normalizeAnimationPreferences,
} from "../utils/animationUtils";
import { getSavedUtilityCards } from "../utils/controlBarUtilityLayout";
import {
  DEFAULT_HEATMAP_CONFIG,
  getHeatmapConfig,
} from "../utils/heatmapConfig";
import { getCustomHotkeys } from "../utils/hotkeyUtils";
import {
  getSavedSeekStepSeconds,
  getSavedSkipOpeningSeconds,
} from "../utils/seekUtils";
import { getSavedTimeFormat } from "../utils/timeFormatUtils";
import { getSavedTimePosition } from "../utils/timePositionUtils";
import { getVisualizerConfig } from "../utils/visualizerConfig";
import {
  DEFAULT_VISIBLE_BUTTONS,
  createPresetId,
  resolvePresetInterfaceTheme,
  type SettingsPreset,
  type SettingsPresetData,
} from "./types";

/**
 * Creates a snapshot of current player settings as a preset object.
 */
export async function captureCurrentSettings(name: string): Promise<SettingsPreset> {
  const accentColor = localStorage.getItem("l-mpv-accent-color") || "#7fc7ff";
  const glowIntensity = getGlowIntensity();
  const uiOpacity = Number(localStorage.getItem("l-mpv-ui-opacity") || 0.88);
  const animationsEnabled = localStorage.getItem("l-mpv-animations-enabled") !== "false";
  const showTrackNames = localStorage.getItem("l-mpv-show-track-names") !== "false";

  let visibleButtons: Record<string, boolean> = { ...DEFAULT_VISIBLE_BUTTONS };
  try {
    const rawBtns = localStorage.getItem("l-mpv-visible-buttons");
    if (rawBtns) {
      const parsed: unknown = JSON.parse(rawBtns);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof value === "boolean") {
            visibleButtons[key] = value;
          }
        }
      }
    }
  } catch (error) {
    console.error("Failed to read visible buttons snapshot:", error);
  }

  const customColors = getCustomColors();

  let ambient: AmbientPresetSettings = {
    mode: "off",
    blur_radius: 35,
  };
  try {
    const savedAmbient = await invoke<unknown>("get_ambient_settings");
    if (savedAmbient) {
      ambient = normalizeAmbientSettings(savedAmbient);
    }
  } catch (error) {
    console.error("Failed to read ambient settings snapshot:", error);
  }

  const visualizer = getVisualizerConfig();
  const heatmap = getHeatmapConfig();
  const saveTracksToVideoDir = localStorage.getItem("l-mpv-save-tracks-to-video-dir") !== "false";
  const hotloadEnabled = localStorage.getItem("l-mpv-hotload-enabled") === "true";
  const skipOpeningSeconds = getSavedSkipOpeningSeconds();
  const seekStepSeconds = getSavedSeekStepSeconds();
  const customHotkeys = getCustomHotkeys();
  const uiRadius = getSavedUiRadius();
  const uiScale = getSavedUiScale();
  const uiFont = getSavedUiFont();
  const playerTheme = getSavedPlayerTheme();
  const playerInterfaceTheme = getPlayerTheme();
  const lmpvControlBarStyle = getSavedControlBarStyle("lmpv");
  const liquidGlassStyle = getSavedControlBarStyle("glass");
  const liquidGlassBlur = getGlassBlur();
  const liquidGlassRefraction = getGlassRefraction();
  const liquidGlassDispersion = getGlassDispersion();
  const liquidGlassTint = getGlassTint();

  return {
    id: createPresetId(),
    name: name.trim() || "Пользовательский пресет",
    createdAt: Date.now(),
    isBuiltIn: false,
    data: {
      playerInterfaceTheme,
      playerTheme,
      lmpvControlBarStyle,
      liquidGlassStyle,
      liquidGlassBlur,
      liquidGlassRefraction,
      liquidGlassDispersion,
      liquidGlassTint,
      settingsStyle: getSavedUiSettingsStyle(),
      language: getEffectiveLocale(),
      uiFont,
      timePosition: getSavedTimePosition(),
      timeFormat: getSavedTimeFormat(),
      controlBarStyle: playerInterfaceTheme === "glass" ? liquidGlassStyle : lmpvControlBarStyle,
      accentColor,
      glowIntensity,
      uiOpacity,
      uiRadius,
      uiScale,
      animationsEnabled,
      tabAnimationStyle: getTabAnimationStyle(),
      animationPreferences: { ...getAnimationPreferences() },
      showTrackNames,
      visibleButtons,
      utilityButtonCards: getSavedUtilityCards(),
      customColors,
      ambient,
      visualizer,
      heatmap,
      saveTracksToVideoDir,
      hotloadEnabled,
      skipOpeningSeconds,
      seekStepSeconds,
      customHotkeys,
    },
  };
}

function normalizeBarStyleForCompare(value: string | undefined): string {
  return value === "floating" ? "modern" : value || "modern";
}

function matchesInterfaceAndPalette(
  current: SettingsPresetData,
  preset: SettingsPresetData,
  effectiveInterfaceTheme: PlayerTheme,
): boolean {
  const expectedInterface = resolvePresetInterfaceTheme(preset);
  if (expectedInterface) {
    if ((current.playerInterfaceTheme || "lmpv") !== expectedInterface) {
      return false;
    }
  }

  if (effectiveInterfaceTheme === "glass") {
    if (typeof preset.liquidGlassBlur === "number") {
      const curBlur = Math.round(Number(current.liquidGlassBlur ?? DEFAULT_GLASS_BLUR));
      if (curBlur !== Math.round(preset.liquidGlassBlur)) return false;
    }
    if (typeof preset.liquidGlassRefraction === "number") {
      const curRefraction = Math.round(
        Number(current.liquidGlassRefraction ?? DEFAULT_GLASS_REFRACTION),
      );
      if (curRefraction !== Math.round(preset.liquidGlassRefraction)) return false;
    }
    if (typeof preset.liquidGlassDispersion === "number") {
      const curDispersion = Math.round(
        Number(current.liquidGlassDispersion ?? DEFAULT_GLASS_DISPERSION),
      );
      if (curDispersion !== Math.round(preset.liquidGlassDispersion)) return false;
    }
    if (preset.liquidGlassTint) {
      const curTint = current.liquidGlassTint || DEFAULT_GLASS_TINT;
      if (curTint !== preset.liquidGlassTint) return false;
    }
    return true;
  }

  const curTheme = current.playerTheme || "graphite";
  const preTheme = preset.playerTheme || "graphite";
  return curTheme === preTheme;
}

function matchesControlBarLayout(
  current: SettingsPresetData,
  preset: SettingsPresetData,
  effectiveInterfaceTheme: PlayerTheme,
): boolean {
  if (preset.lmpvControlBarStyle) {
    if (
      normalizeBarStyleForCompare(current.lmpvControlBarStyle || current.controlBarStyle) !==
      normalizeBarStyleForCompare(preset.lmpvControlBarStyle)
    ) {
      return false;
    }
    if (
      preset.liquidGlassStyle &&
      normalizeBarStyleForCompare(current.liquidGlassStyle || current.controlBarStyle) !==
        normalizeBarStyleForCompare(preset.liquidGlassStyle)
    ) {
      return false;
    }
    return true;
  }

  if (effectiveInterfaceTheme === "glass") {
    const preGlassStyle = preset.liquidGlassStyle || preset.controlBarStyle;
    if (
      preGlassStyle &&
      normalizeBarStyleForCompare(current.liquidGlassStyle || current.controlBarStyle) !==
        normalizeBarStyleForCompare(preGlassStyle)
    ) {
      return false;
    }
    return true;
  }

  if (
    preset.controlBarStyle &&
    normalizeBarStyleForCompare(current.lmpvControlBarStyle || current.controlBarStyle) !==
      normalizeBarStyleForCompare(preset.controlBarStyle)
  ) {
    return false;
  }
  return true;
}

function matchesVisualMediaWidgets(
  current: SettingsPresetData,
  preset: SettingsPresetData,
): boolean {
  if (current.ambient && preset.ambient) {
    const currentAmbient = normalizeAmbientSettings(current.ambient);
    const presetAmbient = normalizeAmbientSettings(preset.ambient);
    if (currentAmbient.mode !== presetAmbient.mode) return false;
    if (currentAmbient.mode === "blur" && currentAmbient.blur_radius !== presetAmbient.blur_radius) {
      return false;
    }
  }

  if (current.visualizer && preset.visualizer) {
    const curVisEnabled = Boolean(current.visualizer.enabled && current.visualizer.placement !== "off");
    const preVisEnabled = Boolean(preset.visualizer.enabled && preset.visualizer.placement !== "off");
    if (curVisEnabled !== preVisEnabled) return false;
    if (curVisEnabled) {
      if (current.visualizer.placement !== preset.visualizer.placement) return false;
      if (current.visualizer.mode !== preset.visualizer.mode) return false;
      if (preset.visualizer.theme && current.visualizer.theme !== preset.visualizer.theme) {
        return false;
      }
      if (
        typeof preset.visualizer.height === "number" &&
        current.visualizer.height !== preset.visualizer.height
      ) {
        return false;
      }
    }
  }

  if (preset.heatmap) {
    const curHeatmap = current.heatmap || DEFAULT_HEATMAP_CONFIG;
    if (Boolean(curHeatmap.enabled) !== Boolean(preset.heatmap.enabled)) return false;
    if (preset.heatmap.enabled) {
      if (curHeatmap.style !== preset.heatmap.style) return false;
      if (curHeatmap.dataSource !== preset.heatmap.dataSource) return false;
      if (curHeatmap.palette !== preset.heatmap.palette) return false;
      if (curHeatmap.placement !== preset.heatmap.placement) return false;
      if (Math.round(curHeatmap.height) !== Math.round(preset.heatmap.height)) return false;
      if (Math.round(curHeatmap.opacity * 100) !== Math.round(preset.heatmap.opacity * 100)) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Checks whether current player settings match the preset configuration.
 */
export function isSettingsMatchingPreset(
  current: SettingsPresetData,
  preset: SettingsPresetData,
): boolean {
  if (!current || !preset) return false;

  const effectiveInterfaceTheme: PlayerTheme =
    resolvePresetInterfaceTheme(preset) || current.playerInterfaceTheme || "lmpv";

  if (!matchesInterfaceAndPalette(current, preset, effectiveInterfaceTheme)) {
    return false;
  }

  const curFont = current.uiFont || "inter";
  const preFont = preset.uiFont || "inter";
  if (curFont !== preFont) return false;

  if (preset.settingsStyle && (current.settingsStyle || getSavedUiSettingsStyle()) !== preset.settingsStyle) {
    return false;
  }

  if (preset.language && (current.language || getEffectiveLocale()) !== preset.language) {
    return false;
  }

  if (!matchesControlBarLayout(current, preset, effectiveInterfaceTheme)) {
    return false;
  }

  if (preset.timePosition && (current.timePosition || "timeline_right") !== preset.timePosition) {
    return false;
  }
  if (preset.timeFormat && (current.timeFormat || "elapsed_total") !== preset.timeFormat) {
    return false;
  }

  const curAccent = (current.accentColor || "#7fc7ff").toLowerCase();
  const preAccent = (preset.accentColor || "#7fc7ff").toLowerCase();
  if (curAccent !== preAccent) return false;

  const curGlow = current.glowIntensity || "soft";
  const preGlow = preset.glowIntensity || "soft";
  if (curGlow !== preGlow) return false;

  if (effectiveInterfaceTheme !== "glass") {
    const curOpacity = Math.round(Number(current.uiOpacity ?? 0.88) * 100);
    const preOpacity = Math.round(Number(preset.uiOpacity ?? 0.88) * 100);
    if (curOpacity !== preOpacity) return false;
  }

  const curRadiusLevel =
    typeof current.uiRadius === "string" ? current.uiRadius : current.uiRadius?.level || "default";
  const preRadiusLevel =
    typeof preset.uiRadius === "string" ? preset.uiRadius : preset.uiRadius?.level || "default";
  if (curRadiusLevel !== preRadiusLevel) return false;
  if (curRadiusLevel === "custom") {
    const curVal = typeof current.uiRadius === "object" ? current.uiRadius?.value : undefined;
    const preVal = typeof preset.uiRadius === "object" ? preset.uiRadius?.value : undefined;
    if (curVal !== preVal) return false;
  }

  const curScaleMode = current.uiScale?.mode || "auto";
  const preScaleMode = preset.uiScale?.mode || "auto";
  if (curScaleMode !== preScaleMode) return false;
  if (curScaleMode === "custom") {
    const curScaleVal = Math.round((current.uiScale?.value ?? 1.0) * 100);
    const preScaleVal = Math.round((preset.uiScale?.value ?? 1.0) * 100);
    if (curScaleVal !== preScaleVal) return false;
  }

  if (Boolean(current.animationsEnabled) !== Boolean(preset.animationsEnabled)) return false;
  if (preset.animationPreferences) {
    const curAnim = normalizeAnimationPreferences(
      current.animationPreferences,
      current.tabAnimationStyle,
    );
    const preAnim = normalizeAnimationPreferences(
      preset.animationPreferences,
      preset.tabAnimationStyle,
    );
    if (!areAnimationPreferencesEqual(curAnim, preAnim)) return false;
  } else if (
    preset.tabAnimationStyle &&
    (current.tabAnimationStyle || "slide") !== preset.tabAnimationStyle
  ) {
    return false;
  }

  if (Boolean(current.showTrackNames) !== Boolean(preset.showTrackNames)) return false;

  if (current.visibleButtons && preset.visibleButtons) {
    for (const [key, presetVal] of Object.entries(preset.visibleButtons)) {
      const curBtn = current.visibleButtons[key] !== false;
      const preBtn = presetVal !== false;
      if (curBtn !== preBtn) return false;
    }
  }
  if (preset.utilityButtonCards && current.utilityButtonCards) {
    if (JSON.stringify(current.utilityButtonCards) !== JSON.stringify(preset.utilityButtonCards)) {
      return false;
    }
  }

  if (!matchesVisualMediaWidgets(current, preset)) {
    return false;
  }

  if (Boolean(current.saveTracksToVideoDir) !== Boolean(preset.saveTracksToVideoDir)) return false;
  if (Boolean(current.hotloadEnabled) !== Boolean(preset.hotloadEnabled)) return false;
  if (Number(current.skipOpeningSeconds || 90) !== Number(preset.skipOpeningSeconds || 90)) {
    return false;
  }
  if (Number(current.seekStepSeconds || 10) !== Number(preset.seekStepSeconds || 10)) {
    return false;
  }

  if (preset.customHotkeys && Object.keys(preset.customHotkeys).length > 0) {
    if (!current.customHotkeys) return false;
    for (const [key, binds] of Object.entries(preset.customHotkeys)) {
      const curBinds = current.customHotkeys[key] || [];
      if (binds.join(",") !== curBinds.join(",")) return false;
    }
  }

  return true;
}
