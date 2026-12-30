import {
  PLAYER_THEMES,
  type GlowIntensity,
  type PlayerThemeId,
} from "../theme/colors";
import type { ControlBarStyle } from "../theme/controlBarStyle";
import type { GlassTintId, PlayerTheme } from "../theme/liquidGlass/preferences";
import {
  MAX_GLASS_DISPERSION,
  MAX_GLASS_REFRACTION,
} from "../theme/liquidGlass/preferences";
import type {
  UiFontId,
  UiRadiusLevel,
  UiScaleMode,
  UiSettingsStyle,
} from "../theme/tokens";
import type { Locale } from "../i18n/index";
import {
  isTabAnimationStyle,
  normalizeAnimationPreferences,
  type AnimationPreferences,
  type TabAnimationStyle,
} from "../utils/animationUtils";
import {
  normalizeAmbientSettings,
  type AmbientPresetSettings,
} from "../utils/ambientSettingsUtils";
import {
  normalizeUtilityCards,
  type UtilityButtonId,
} from "../utils/controlBarUtilityLayout";
import type {
  HeatmapConfig,
  HeatmapDataSource,
  HeatmapPalette,
  HeatmapPlacement,
  HeatmapStyle,
} from "../utils/heatmapConfig";
import type { TimeFormatMode } from "../utils/timeFormatUtils";
import type { TimeDisplayPosition } from "../utils/timePositionUtils";
import type {
  VisualizerConfig,
  VisualizerMode,
  VisualizerPlacement,
  VisualizerTheme,
} from "../utils/visualizerConfig";

export interface SettingsPresetData {
  /** Player UI mode (L-MPV or Liquid Glass) */
  playerInterfaceTheme?: PlayerTheme;
  /** Player color theme (background and surface colors) */
  playerTheme?: PlayerThemeId | string;
  /** Control bar style in L-MPV palette mode (stored independently of Liquid Glass) */
  lmpvControlBarStyle?: ControlBarStyle;
  /** Control bar style in Liquid Glass mode */
  liquidGlassStyle?: ControlBarStyle;
  /** Liquid Glass blur intensity (0 - 100) */
  liquidGlassBlur?: number;
  /** Liquid Glass optical refraction level (0 - 10) */
  liquidGlassRefraction?: number;
  /** Liquid Glass chromatic dispersion level (0 - 10) */
  liquidGlassDispersion?: number;
  /** Glass tint in Liquid Glass mode ("transparent" or player theme ID) */
  liquidGlassTint?: GlassTintId;
  /** Settings window style (modal or side panel) */
  settingsStyle?: UiSettingsStyle;
  /** UI language (ru or en) */
  language?: Locale;
  /** UI font family */
  uiFont?: UiFontId | string;
  /** Playback time display position */
  timePosition?: TimeDisplayPosition;
  /** Playback time display format (elapsed/total, remaining, finish time) */
  timeFormat?: TimeFormatMode;
  /** Control bar style (floating island or docked bar) */
  controlBarStyle?: ControlBarStyle;
  /** Accent color (HEX or "windows") */
  accentColor: string;
  /** Neon glow intensity */
  glowIntensity: GlowIntensity;
  /** UI opacity (0.1 - 1.0) */
  uiOpacity: number;
  /** UI border radius level */
  uiRadius?: UiRadiusLevel | { level: UiRadiusLevel; value?: number };
  /** UI scale */
  uiScale?: {
    mode: UiScaleMode;
    value?: number;
  };
  /** Enable smooth spring animations */
  animationsEnabled: boolean;
  /** Tab switching animation style (off, slide, gooey, rubber) */
  tabAnimationStyle?: TabAnimationStyle;
  /** Granular per-feature animation styles and toggles */
  animationPreferences?: AnimationPreferences;
  /** Show audio and subtitle track names in the control bar */
  showTrackNames: boolean;
  /** Visibility map for bottom control bar buttons */
  visibleButtons: Record<string, boolean>;
  /** Distribution and order of utility buttons across cards */
  utilityButtonCards?: UtilityButtonId[][];
  /** User-saved custom color palette */
  customColors?: string[];
  /** Letterbox bar ambient light parameters */
  ambient: AmbientPresetSettings;
  /** Audio visualizer configuration */
  visualizer: VisualizerConfig;
  /** Timeline heatmap configuration */
  heatmap?: HeatmapConfig;
  /** Save extracted tracks next to the video folder */
  saveTracksToVideoDir: boolean;
  /** Auto-load external tracks on drag-and-drop */
  hotloadEnabled: boolean;
  /** Skip-opening duration in seconds */
  skipOpeningSeconds: number;
  /** Seek step duration in seconds (arrows / buttons) */
  seekStepSeconds?: number;
  /** Custom user hotkeys */
  customHotkeys?: Record<string, string[]>;
}

export interface SettingsPreset {
  /** Unique preset identifier */
  id: string;
  /** Preset display name */
  name: string;
  /** Preset style description */
  description?: string;
  /** Creation timestamp */
  createdAt: number;
  /** Last modified timestamp */
  updatedAt?: number;
  /** Built-in system preset flag */
  isBuiltIn?: boolean;
  /** Settings payload */
  data: SettingsPresetData;
}

export const DEFAULT_VISIBLE_BUTTONS: Readonly<Record<string, boolean>> = {
  repeat: false,
  shuffle: false,
  alwaysOnTop: true,
  info: false,
  mediaInfo: false,
  visualizer: false,
  screenshot: true,
  playlist: true,
  fullscreen: true,
  skipOpening: true,
  speed: false,
  seekButtons: true,
};

export const DEFAULT_VISUALIZER_PRESET: Readonly<VisualizerConfig> = {
  enabled: false,
  placement: "off",
  mode: "waveform",
  theme: "accent",
  height: 22,
};

const FALLBACK_KNOWN_THEME_IDS: ReadonlySet<string> = new Set<PlayerThemeId>([
  "graphite",
  "oled",
  "sapphire",
  "emerald",
  "amethyst",
  "nord",
  "discord",
  "pine",
  "mint",
  "ruby",
  "bordeaux",
  "coffee",
  "abyss",
  "slate",
  "indigo",
]);

const VALID_TIME_POSITIONS: ReadonlySet<string> = new Set<TimeDisplayPosition>([
  "timeline_right",
  "timeline_left",
  "volume_right",
  "toolbar_right",
  "timeline_floating_center",
  "titlebar",
]);

const VALID_TIME_FORMATS: ReadonlySet<string> = new Set<TimeFormatMode>([
  "elapsed_total",
  "elapsed_remaining",
  "remaining_only",
  "finish_time",
]);

const VALID_GLOW_LEVELS: ReadonlySet<string> = new Set<GlowIntensity>([
  "off",
  "soft",
  "medium",
  "intense",
]);

const VALID_RADIUS_LEVELS: ReadonlySet<string> = new Set<UiRadiusLevel>([
  "none",
  "minimal",
  "default",
  "smooth",
  "pill",
  "custom",
]);

const VALID_SCALE_MODES: ReadonlySet<string> = new Set<UiScaleMode>([
  "auto",
  "compact",
  "standard",
  "medium",
  "large",
  "maximum",
  "custom",
]);

const VALID_VIZ_PLACEMENTS: ReadonlySet<string> = new Set<VisualizerPlacement>([
  "above_timeline",
  "toolbar",
  "inside_timeline",
  "off",
]);

const VALID_VIZ_MODES: ReadonlySet<string> = new Set<VisualizerMode>([
  "waveform",
  "spectrum",
  "bars",
  "matrix",
  "ribbon",
  "particles",
  "circular",
  "blob",
  "strings",
]);

const VALID_VIZ_THEMES: ReadonlySet<string> = new Set<VisualizerTheme>([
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
  "ice",
  "fire",
  "matrix",
  "plasma",
]);

const VALID_HEATMAP_STYLES: ReadonlySet<string> = new Set<HeatmapStyle>([
  "bars",
  "spline",
  "area",
  "blocks",
  "steps",
]);

const VALID_HEATMAP_SOURCES: ReadonlySet<string> = new Set<HeatmapDataSource>([
  "audio",
  "video_bitrate",
]);

const VALID_HEATMAP_PALETTES: ReadonlySet<string> = new Set<HeatmapPalette>([
  "theme",
  "cyberpunk",
  "aurora",
  "sunset",
  "ocean",
  "thermal",
  "plasma",
]);

const VALID_HEATMAP_PLACEMENTS: ReadonlySet<string> = new Set<HeatmapPlacement>([
  "above_timeline",
  "above_controls",
]);

const FORBIDDEN_RECORD_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export function createPresetId(): string {
  return `preset_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
}

export function isKnownPlayerThemeId(value: unknown): value is PlayerThemeId {
  if (typeof value !== "string") return false;
  if (typeof PLAYER_THEMES === "object" && PLAYER_THEMES !== null) {
    return Object.prototype.hasOwnProperty.call(PLAYER_THEMES, value);
  }
  return FALLBACK_KNOWN_THEME_IDS.has(value);
}

export function isKnownGlassTintId(value: unknown): value is GlassTintId {
  return value === "transparent" || isKnownPlayerThemeId(value);
}

export function normalizePresetBarStyle(value: unknown): ControlBarStyle | undefined {
  if (value === "floating" || value === "modern") return "modern";
  if (value === "capsule" || value === "docked") return value;
  return undefined;
}

/**
 * Resolves the intended interface theme (`"lmpv"` or `"glass"`) for both modern
 * and legacy presets where `playerInterfaceTheme` was omitted.
 */
export function resolvePresetInterfaceTheme(
  data: Partial<SettingsPresetData> | Record<string, unknown>,
): PlayerTheme | undefined {
  if (data.playerInterfaceTheme === "glass" || data.playerInterfaceTheme === "lmpv") {
    return data.playerInterfaceTheme;
  }
  if (data.playerTheme === "glass") {
    return "glass";
  }
  const hasGlassSpecificField =
    isKnownGlassTintId(data.liquidGlassTint) ||
    normalizePresetBarStyle(data.liquidGlassStyle) !== undefined ||
    typeof data.liquidGlassBlur === "number" ||
    typeof data.liquidGlassRefraction === "number" ||
    typeof data.liquidGlassDispersion === "number";
  const hasKnownLmpvTheme = isKnownPlayerThemeId(data.playerTheme);
  if (hasGlassSpecificField && !hasKnownLmpvTheme) {
    return "glass";
  }
  if (hasKnownLmpvTheme && !hasGlassSpecificField) {
    return "lmpv";
  }
  return undefined;
}

function sanitizeUiRadius(
  raw: unknown,
): UiRadiusLevel | { level: UiRadiusLevel; value?: number } | undefined {
  if (typeof raw === "string") {
    return VALID_RADIUS_LEVELS.has(raw) ? (raw as UiRadiusLevel) : undefined;
  }
  if (raw && typeof raw === "object") {
    const obj = raw as { level?: unknown; value?: unknown };
    if (typeof obj.level === "string" && VALID_RADIUS_LEVELS.has(obj.level)) {
      const value =
        typeof obj.value === "number" && Number.isFinite(obj.value)
          ? Math.max(0, Math.min(48, Math.round(obj.value)))
          : undefined;
      return value !== undefined
        ? { level: obj.level as UiRadiusLevel, value }
        : { level: obj.level as UiRadiusLevel };
    }
  }
  return undefined;
}

function sanitizeUiScale(
  raw: unknown,
): { mode: UiScaleMode; value?: number } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as { mode?: unknown; value?: unknown };
  if (typeof obj.mode !== "string" || !VALID_SCALE_MODES.has(obj.mode)) {
    return undefined;
  }
  const value =
    typeof obj.value === "number" && Number.isFinite(obj.value)
      ? Math.max(0.5, Math.min(2.5, Number(obj.value.toFixed(2))))
      : undefined;
  return value !== undefined
    ? { mode: obj.mode as UiScaleMode, value }
    : { mode: obj.mode as UiScaleMode };
}

function sanitizeBooleanRecord(raw: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_RECORD_KEYS.has(key)) continue;
    if (typeof val === "boolean") {
      out[key] = val;
    }
  }
  return out;
}

function sanitizeHotkeysRecord(
  raw: unknown,
): Record<string, string[]> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string[]> = {};
  let count = 0;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_RECORD_KEYS.has(key)) continue;
    if (Array.isArray(val)) {
      const codes = val.filter((c): c is string => typeof c === "string" && c.length > 0);
      out[key] = codes;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function sanitizeVisualizer(raw: unknown): VisualizerConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_VISUALIZER_PRESET };
  }
  const v = raw as Record<string, unknown>;
  const height =
    typeof v.height === "number" && Number.isFinite(v.height)
      ? Math.max(8, Math.min(80, Math.round(v.height)))
      : 22;
  return {
    enabled: v.enabled === true,
    placement:
      typeof v.placement === "string" && VALID_VIZ_PLACEMENTS.has(v.placement)
        ? (v.placement as VisualizerPlacement)
        : "off",
    mode:
      typeof v.mode === "string" && VALID_VIZ_MODES.has(v.mode)
        ? (v.mode as VisualizerMode)
        : "waveform",
    theme:
      typeof v.theme === "string" && VALID_VIZ_THEMES.has(v.theme)
        ? (v.theme as VisualizerTheme)
        : "accent",
    height,
  };
}

function sanitizeHeatmap(raw: unknown): HeatmapConfig | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const h = raw as Record<string, unknown>;
  const height =
    typeof h.height === "number" && Number.isFinite(h.height)
      ? Math.max(10, Math.min(80, Math.round(h.height)))
      : 20;
  const opacity =
    typeof h.opacity === "number" && Number.isFinite(h.opacity)
      ? Math.max(0.1, Math.min(1, Number(h.opacity.toFixed(2))))
      : 0.85;
  return {
    enabled: h.enabled === true,
    style:
      typeof h.style === "string" && VALID_HEATMAP_STYLES.has(h.style)
        ? (h.style as HeatmapStyle)
        : "bars",
    dataSource:
      typeof h.dataSource === "string" && VALID_HEATMAP_SOURCES.has(h.dataSource)
        ? (h.dataSource as HeatmapDataSource)
        : "video_bitrate",
    palette:
      typeof h.palette === "string" && VALID_HEATMAP_PALETTES.has(h.palette)
        ? (h.palette as HeatmapPalette)
        : "theme",
    placement:
      typeof h.placement === "string" && VALID_HEATMAP_PLACEMENTS.has(h.placement)
        ? (h.placement as HeatmapPlacement)
        : "above_timeline",
    height,
    opacity,
  };
}

/**
 * Normalizes and validates untrusted preset data (from imported JSON files or share codes),
 * preserving backward compatibility with legacy L-MPV and early Liquid Glass presets.
 */
export function sanitizeImportedPresetData(
  d: Record<string, unknown>,
): SettingsPresetData {
  const explicitInterfaceTheme: PlayerTheme | undefined =
    d.playerInterfaceTheme === "lmpv" || d.playerInterfaceTheme === "glass"
      ? d.playerInterfaceTheme
      : d.playerTheme === "glass"
      ? "glass"
      : undefined;
  const inferredInterfaceTheme = explicitInterfaceTheme ?? resolvePresetInterfaceTheme(d);

  const playerTheme: PlayerThemeId | undefined = isKnownPlayerThemeId(d.playerTheme)
    ? d.playerTheme
    : inferredInterfaceTheme === "glass" &&
      (!d.playerTheme || d.playerTheme === "transparent" || d.playerTheme === "glass")
    ? undefined
    : "graphite";

  const accentRaw = typeof d.accentColor === "string" ? d.accentColor.trim() : "";
  const accentColor =
    accentRaw === "windows" || /^#[0-9a-fA-F]{3,8}$/.test(accentRaw)
      ? accentRaw
      : "#7fc7ff";

  const glowIntensity: GlowIntensity =
    typeof d.glowIntensity === "string" && VALID_GLOW_LEVELS.has(d.glowIntensity)
      ? (d.glowIntensity as GlowIntensity)
      : "medium";

  const uiOpacity =
    typeof d.uiOpacity === "number" && Number.isFinite(d.uiOpacity)
      ? Math.max(0.1, Math.min(1, Number(d.uiOpacity.toFixed(2))))
      : 0.88;

  const customColors = Array.isArray(d.customColors)
    ? d.customColors
        .filter((c): c is string => typeof c === "string" && /^#[0-9a-fA-F]{3,8}$/.test(c))
        .slice(0, 15)
    : [];

  const tabAnimationStyle = isTabAnimationStyle(d.tabAnimationStyle)
    ? d.tabAnimationStyle
    : undefined;

  return {
    playerInterfaceTheme: explicitInterfaceTheme,
    playerTheme,
    lmpvControlBarStyle: normalizePresetBarStyle(d.lmpvControlBarStyle),
    liquidGlassStyle: normalizePresetBarStyle(d.liquidGlassStyle),
    liquidGlassBlur:
      typeof d.liquidGlassBlur === "number" && Number.isFinite(d.liquidGlassBlur)
        ? Math.max(0, Math.min(100, Math.round(d.liquidGlassBlur)))
        : undefined,
    liquidGlassRefraction:
      typeof d.liquidGlassRefraction === "number" && Number.isFinite(d.liquidGlassRefraction)
        ? Math.max(0, Math.min(MAX_GLASS_REFRACTION, Math.round(d.liquidGlassRefraction)))
        : undefined,
    liquidGlassDispersion:
      typeof d.liquidGlassDispersion === "number" && Number.isFinite(d.liquidGlassDispersion)
        ? Math.max(0, Math.min(MAX_GLASS_DISPERSION, Math.round(d.liquidGlassDispersion)))
        : undefined,
    liquidGlassTint: isKnownGlassTintId(d.liquidGlassTint)
      ? d.liquidGlassTint
      : undefined,
    uiFont:
      typeof d.uiFont === "string" && d.uiFont.trim()
        ? d.uiFont.trim()
        : undefined,
    controlBarStyle: normalizePresetBarStyle(d.controlBarStyle),
    timePosition:
      typeof d.timePosition === "string" && VALID_TIME_POSITIONS.has(d.timePosition)
        ? (d.timePosition as TimeDisplayPosition)
        : undefined,
    timeFormat:
      typeof d.timeFormat === "string" && VALID_TIME_FORMATS.has(d.timeFormat)
        ? (d.timeFormat as TimeFormatMode)
        : undefined,
    settingsStyle:
      d.settingsStyle === "modal" || d.settingsStyle === "sidebar"
        ? d.settingsStyle
        : undefined,
    language:
      d.language === "ru" || d.language === "en"
        ? d.language
        : undefined,
    accentColor,
    glowIntensity,
    uiOpacity,
    uiRadius: sanitizeUiRadius(d.uiRadius),
    uiScale: sanitizeUiScale(d.uiScale),
    animationsEnabled: d.animationsEnabled !== false,
    tabAnimationStyle,
    animationPreferences:
      d.animationPreferences && typeof d.animationPreferences === "object"
        ? normalizeAnimationPreferences(
            d.animationPreferences as Partial<AnimationPreferences>,
            tabAnimationStyle,
          )
        : undefined,
    showTrackNames: d.showTrackNames !== false,
    visibleButtons: sanitizeBooleanRecord(d.visibleButtons),
    utilityButtonCards: Array.isArray(d.utilityButtonCards)
      ? normalizeUtilityCards(d.utilityButtonCards, true)
      : undefined,
    customColors,
    ambient: normalizeAmbientSettings(d.ambient),
    visualizer: sanitizeVisualizer(d.visualizer),
    heatmap: sanitizeHeatmap(d.heatmap),
    saveTracksToVideoDir: d.saveTracksToVideoDir !== false,
    hotloadEnabled: d.hotloadEnabled === true,
    skipOpeningSeconds:
      typeof d.skipOpeningSeconds === "number" && Number.isFinite(d.skipOpeningSeconds)
        ? Math.max(1, Math.min(3600, Math.round(d.skipOpeningSeconds)))
        : 90,
    seekStepSeconds:
      typeof d.seekStepSeconds === "number" && Number.isFinite(d.seekStepSeconds)
        ? Math.max(1, Math.min(600, Math.round(d.seekStepSeconds)))
        : 10,
    customHotkeys: sanitizeHotkeysRecord(d.customHotkeys),
  };
}
