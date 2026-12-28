import { saveAmbientSettings } from "./ambientPreviewQueue";
// ─── L-MPV Settings Presets Management Utilities ──────────────
// Provides snapshotting of current settings,
// portable persistence in config/presets.json and localStorage,
// and instant runtime application of any preset.

import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { saveTextWithDialog } from "./saveDialogExport";
import {
  areAnimationPreferencesEqual,
  getAnimationPreferences,
  getTabAnimationStyle,
  isTabAnimationStyle,
  normalizeAnimationPreferences,
  setAnimationsEnabled,
  setTabAnimationStyle,
  updateAnimationPreferences,
  type AnimationPreferences,
  type TabAnimationStyle,
} from "./animationUtils";
import {
  applyAccentColor,
  GlowIntensity,
  getGlowIntensity,
  saveGlowIntensity,
  getCustomColors,
  saveCustomColors,
  PLAYER_THEMES,
  PlayerThemeId,
  getSavedPlayerTheme,
  savePlayerTheme,
} from "../theme/colors";
import {
  beginSettingsBatch,
  dispatchSettingsChanged,
  endSettingsBatch,
} from "../theme/events";
import {
  VisualizerConfig,
  getVisualizerConfig,
  saveVisualizerConfig,
} from "./visualizerConfig";
import {
  HeatmapConfig,
  DEFAULT_HEATMAP_CONFIG,
  getHeatmapConfig,
  saveHeatmapConfig,
} from "./heatmapConfig";
import { getCustomHotkeys, saveCustomHotkeys } from "./hotkeyUtils";
import {
  UiRadiusLevel,
  getSavedUiRadius,
  saveUiRadius,
  UiScaleMode,
  getSavedUiScale,
  saveUiScale,
  saveUiOpacity,
  UiFontId,
  getSavedUiFont,
  saveUiFont,
  getSavedUiSettingsStyle,
  saveUiSettingsStyle,
  UiSettingsStyle,
} from "../theme/tokens";
import {
  TimeDisplayPosition,
  getSavedTimePosition,
  saveTimePosition,
} from "./timePositionUtils";
import {
  TimeFormatMode,
  getSavedTimeFormat,
  saveTimeFormat,
} from "./timeFormatUtils";
import {
  ControlBarStyle,
  getSavedControlBarStyle,
  saveControlBarStyle,
} from "../theme/controlBarStyle";
import {
  DEFAULT_GLASS_BLUR,
  DEFAULT_GLASS_DISPERSION,
  DEFAULT_GLASS_REFRACTION,
  DEFAULT_GLASS_TINT,
  MAX_GLASS_DISPERSION,
  MAX_GLASS_REFRACTION,
  getGlassBlur,
  getGlassDispersion,
  getGlassRefraction,
  getGlassTint,
  getPlayerTheme,
  saveGlassBlur,
  saveGlassDispersion,
  saveGlassRefraction,
  saveGlassTint,
  setPlayerTheme,
  type GlassTintId,
  type PlayerTheme,
} from "../theme/liquidGlass/preferences";
import {
  type UtilityButtonId,
  getSavedUtilityCards,
  saveUtilityCards,
  normalizeUtilityCards,
  UTILITY_CARDS_CHANGED_EVENT,
} from "./controlBarUtilityLayout";
import type { AmbientPresetSettings } from "./ambientSettingsUtils";
import { normalizeAmbientSettings } from "./ambientSettingsUtils";
import { getEffectiveLocale, saveLocale, type Locale } from "../i18n/index";
import {
  getSavedSeekStepSeconds,
  getSavedSkipOpeningSeconds,
  saveSeekStepSeconds,
  saveSkipOpeningSeconds,
} from "./seekUtils";
import { getUserPresetsCache, setUserPresetsCache, userPresetsCacheRevision } from "./userPresetsCache";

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
  /** UI opacity (0.2 - 1.0) */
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

const PRESETS_STORAGE_KEY = "l-mpv-settings-presets";

const BUILTIN_DEFAULT_CARDS: UtilityButtonId[][] = [
  [
    "speed",
    "skipOpening",
    "alwaysOnTop",
    "info",
    "mediaInfo",
    "visualizer",
    "playlist",
    "screenshot",
  ],
  ["fullscreen"],
];

/**
 * Built-in factory presets for quick visual style selection.
 */
// Explicit geometry and full configuration make every built-in style self-contained and consistent.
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

function isKnownPlayerThemeId(value: unknown): value is PlayerThemeId {
  if (typeof value !== "string") return false;
  if (typeof PLAYER_THEMES === "object" && PLAYER_THEMES !== null) {
    return Object.prototype.hasOwnProperty.call(PLAYER_THEMES, value);
  }
  return FALLBACK_KNOWN_THEME_IDS.has(value);
}

function isKnownGlassTintId(value: unknown): value is GlassTintId {
  return value === "transparent" || isKnownPlayerThemeId(value);
}

function normalizePresetBarStyle(value: unknown): ControlBarStyle | undefined {
  if (value === "floating" || value === "modern") return "modern";
  if (value === "capsule" || value === "docked") return value;
  return undefined;
}

export const BUILT_IN_PRESETS: SettingsPreset[] = [
  // ─── 10 balanced ready-made styles: from pure classic to custom art design ───
  {
    id: "builtin_classic_lmpv",
    name: "Классический L-MPV",
    description: "Тёмный графит, лазурно-синий акцент, плавающая панель-остров, формат 00:15 / 24:00 и чистый повседневный интерфейс",
    createdAt: 1700000000001,
    isBuiltIn: true,
    data: {
      playerInterfaceTheme: "lmpv",
      playerTheme: "graphite",
      liquidGlassStyle: "capsule",
      liquidGlassBlur: 80,
      liquidGlassRefraction: 4,
      liquidGlassDispersion: 3,
      liquidGlassTint: "graphite",
      uiFont: "inter",
      accentColor: "#3b82f6",
      glowIntensity: "soft",
      uiOpacity: 0.94,
      controlBarStyle: "capsule",
      uiRadius: "smooth",
      settingsStyle: "modal",
      uiScale: { mode: "auto" },
      timePosition: "timeline_right",
      timeFormat: "elapsed_total",
      heatmap: {
        enabled: false,
        style: "bars",
        dataSource: "video_bitrate",
        palette: "theme",
        placement: "above_timeline",
        height: 20,
        opacity: 0.85,
      },
      animationsEnabled: true,
      showTrackNames: true,
      visibleButtons: {
        repeat: false,
        shuffle: false,
        alwaysOnTop: true,
        info: false,
        mediaInfo: true,
        visualizer: false,
        screenshot: true,
        playlist: true,
        fullscreen: true,
        skipOpening: true,
        speed: true,
        seekButtons: true,
      },
      utilityButtonCards: BUILTIN_DEFAULT_CARDS.map((card) => [...card]),
      ambient: {
        mode: "off",
        blur_radius: 60,
      },
      visualizer: {
        enabled: false,
        placement: "off",
        mode: "spectrum",
        theme: "accent",
        height: 20,
      },
      saveTracksToVideoDir: true,
      hotloadEnabled: false,
      skipOpeningSeconds: 90,
      seekStepSeconds: 10,
    },
  },
  {
    id: "builtin_crystal_glass",
    name: "Кристальное стекло",
    description: "Чистый прозрачный Liquid Glass без тонировки, капсулы, преломление 5, небесный акцент и парящая панель",
    createdAt: 1700000000002,
    isBuiltIn: true,
    data: {
      playerInterfaceTheme: "glass",
      liquidGlassStyle: "capsule",
      liquidGlassBlur: 75,
      liquidGlassRefraction: 5,
      liquidGlassDispersion: 4,
      liquidGlassTint: "transparent",
      uiFont: "outfit",
      accentColor: "#38bdf8",
      glowIntensity: "medium",
      uiOpacity: 0.88,
      controlBarStyle: "capsule",
      uiRadius: "pill",
      settingsStyle: "modal",
      uiScale: { mode: "auto" },
      timePosition: "timeline_right",
      timeFormat: "elapsed_total",
      heatmap: {
        enabled: false,
        style: "spline",
        dataSource: "audio",
        palette: "ocean",
        placement: "above_timeline",
        height: 20,
        opacity: 0.85,
      },
      animationsEnabled: true,
      showTrackNames: true,
      visibleButtons: {
        repeat: false,
        shuffle: false,
        alwaysOnTop: true,
        info: false,
        mediaInfo: true,
        visualizer: false,
        screenshot: true,
        playlist: true,
        fullscreen: true,
        skipOpening: true,
        speed: true,
        seekButtons: true,
      },
      utilityButtonCards: BUILTIN_DEFAULT_CARDS.map((card) => [...card]),
      ambient: {
        mode: "off",
        blur_radius: 80,
      },
      visualizer: {
        enabled: false,
        placement: "off",
        mode: "spectrum",
        theme: "ice",
        height: 20,
      },
      saveTracksToVideoDir: true,
      hotloadEnabled: false,
      skipOpeningSeconds: 90,
      seekStepSeconds: 10,
    },
  },
  {
    id: "builtin_night_cinema",
    name: "Ночной кинозал",
    description: "Глубокий OLED, пристыкованная монолитная плашка, тёплый янтарь, нулевой неон, время окончания фильма и фоновый Blur",
    createdAt: 1700000000003,
    isBuiltIn: true,
    data: {
      playerInterfaceTheme: "lmpv",
      playerTheme: "oled",
      liquidGlassStyle: "docked",
      liquidGlassBlur: 90,
      liquidGlassRefraction: 2,
      liquidGlassDispersion: 0,
      liquidGlassTint: "oled",
      uiFont: "system",
      accentColor: "#f59e0b",
      glowIntensity: "off",
      uiOpacity: 0.96,
      controlBarStyle: "docked",
      uiRadius: "none",
      settingsStyle: "modal",
      uiScale: { mode: "auto" },
      timePosition: "timeline_right",
      timeFormat: "finish_time",
      heatmap: {
        enabled: false,
        style: "bars",
        dataSource: "video_bitrate",
        palette: "thermal",
        placement: "above_timeline",
        height: 20,
        opacity: 0.85,
      },
      animationsEnabled: true,
      showTrackNames: true,
      visibleButtons: {
        repeat: false,
        shuffle: false,
        alwaysOnTop: true,
        info: false,
        mediaInfo: true,
        visualizer: false,
        screenshot: true,
        playlist: true,
        fullscreen: true,
        skipOpening: true,
        speed: true,
        seekButtons: true,
      },
      utilityButtonCards: BUILTIN_DEFAULT_CARDS.map((card) => [...card]),
      ambient: {
        mode: "blur",
        blur_radius: 120,
      },
      visualizer: {
        enabled: false,
        placement: "off",
        mode: "waveform",
        theme: "gold",
        height: 20,
      },
      saveTracksToVideoDir: true,
      hotloadEnabled: false,
      skipOpeningSeconds: 90,
      seekStepSeconds: 10,
    },
  },
  {
    id: "builtin_pure_minimal",
    name: "Тихий титан",
    description: "Холодный матовый Nord, серебристый титан, строгие скругления 8 px, таймер слева, боковое меню и нулевой визуальный шум",
    createdAt: 1700000000004,
    isBuiltIn: true,
    data: {
      playerInterfaceTheme: "lmpv",
      playerTheme: "nord",
      liquidGlassStyle: "modern",
      liquidGlassBlur: 80,
      liquidGlassRefraction: 3,
      liquidGlassDispersion: 1,
      liquidGlassTint: "nord",
      uiFont: "inter",
      accentColor: "#94a3b8",
      glowIntensity: "off",
      uiOpacity: 0.95,
      controlBarStyle: "modern",
      uiRadius: "minimal",
      settingsStyle: "sidebar",
      uiScale: { mode: "auto" },
      timePosition: "timeline_left",
      timeFormat: "remaining_only",
      heatmap: {
        enabled: false,
        style: "steps",
        dataSource: "video_bitrate",
        palette: "ocean",
        placement: "above_timeline",
        height: 20,
        opacity: 0.80,
      },
      animationsEnabled: true,
      showTrackNames: true,
      visibleButtons: {
        repeat: false,
        shuffle: false,
        alwaysOnTop: true,
        info: false,
        mediaInfo: true,
        visualizer: false,
        screenshot: true,
        playlist: true,
        fullscreen: true,
        skipOpening: false,
        speed: true,
        seekButtons: true,
      },
      utilityButtonCards: BUILTIN_DEFAULT_CARDS.map((card) => [...card]),
      ambient: {
        mode: "off",
        blur_radius: 0,
      },
      visualizer: {
        enabled: false,
        placement: "off",
        mode: "strings",
        theme: "ice",
        height: 20,
      },
      saveTracksToVideoDir: true,
      hotloadEnabled: false,
      skipOpeningSeconds: 90,
      seekStepSeconds: 10,
    },
  },
  {
    id: "builtin_neon_tokyo",
    name: "Неоновый Токио",
    description: "Чёрный OLED, яркая фуксия, таймер в Titlebar, тепловая карта Cyberpunk и спектр в реальном времени",
    createdAt: 1700000000005,
    isBuiltIn: true,
    data: {
      playerInterfaceTheme: "lmpv",
      playerTheme: "oled",
      liquidGlassStyle: "capsule",
      liquidGlassBlur: 90,
      liquidGlassRefraction: 6,
      liquidGlassDispersion: 7,
      liquidGlassTint: "oled",
      uiFont: "outfit",
      accentColor: "#e52d79",
      glowIntensity: "intense",
      uiOpacity: 0.86,
      controlBarStyle: "capsule",
      uiRadius: "smooth",
      settingsStyle: "sidebar",
      uiScale: { mode: "auto" },
      timePosition: "titlebar",
      timeFormat: "elapsed_remaining",
      heatmap: {
        enabled: true,
        style: "bars",
        dataSource: "audio",
        palette: "cyberpunk",
        placement: "above_controls",
        height: 28,
        opacity: 0.92,
      },
      animationsEnabled: true,
      showTrackNames: true,
      visibleButtons: {
        repeat: true,
        shuffle: true,
        alwaysOnTop: true,
        info: false,
        mediaInfo: true,
        visualizer: true,
        screenshot: true,
        playlist: true,
        fullscreen: true,
        skipOpening: true,
        speed: true,
        seekButtons: true,
      },
      utilityButtonCards: [
        ["speed", "skipOpening"],
        ["mediaInfo", "visualizer", "playlist", "screenshot", "alwaysOnTop", "info"],
        ["fullscreen"],
      ],
      ambient: {
        mode: "blur",
        blur_radius: 120,
      },
      visualizer: {
        enabled: true,
        placement: "toolbar",
        mode: "spectrum",
        theme: "neon",
        height: 26,
      },
      saveTracksToVideoDir: true,
      hotloadEnabled: true,
      skipOpeningSeconds: 85,
      seekStepSeconds: 5,
    },
  },
  {
    id: "builtin_prismatic_aurora",
    name: "Призма Авроры",
    description: "Тонированное стекло бездны Liquid Glass с максимальной призматической дисперсией, таймером по центру и картой Aurora",
    createdAt: 1700000000006,
    isBuiltIn: true,
    data: {
      playerInterfaceTheme: "glass",
      playerTheme: "abyss",
      liquidGlassStyle: "capsule",
      liquidGlassBlur: 78,
      liquidGlassRefraction: 9,
      liquidGlassDispersion: 10,
      liquidGlassTint: "abyss",
      uiFont: "manrope",
      accentColor: "#00c98d",
      glowIntensity: "medium",
      uiOpacity: 0.88,
      controlBarStyle: "capsule",
      uiRadius: "pill",
      settingsStyle: "modal",
      uiScale: { mode: "auto" },
      timePosition: "timeline_floating_center",
      timeFormat: "elapsed_total",
      heatmap: {
        enabled: true,
        style: "spline",
        dataSource: "audio",
        palette: "aurora",
        placement: "above_timeline",
        height: 24,
        opacity: 0.85,
      },
      animationsEnabled: true,
      showTrackNames: true,
      visibleButtons: {
        repeat: false,
        shuffle: false,
        alwaysOnTop: true,
        info: false,
        mediaInfo: true,
        visualizer: false,
        screenshot: true,
        playlist: true,
        fullscreen: true,
        skipOpening: true,
        speed: true,
        seekButtons: true,
      },
      utilityButtonCards: [
        ["speed", "skipOpening", "alwaysOnTop"],
        ["info", "mediaInfo", "visualizer", "playlist", "screenshot"],
        ["fullscreen"],
      ],
      ambient: {
        mode: "off",
        blur_radius: 100,
      },
      visualizer: {
        enabled: false,
        placement: "off",
        mode: "ribbon",
        theme: "aurora",
        height: 22,
      },
      saveTracksToVideoDir: true,
      hotloadEnabled: false,
      skipOpeningSeconds: 90,
      seekStepSeconds: 10,
    },
  },
  {
    id: "builtin_amethyst_velvet",
    name: "Бархатный аметист",
    description: "Глубокий аметист, сиреневый шёлк, плазменный визуализатор Blob, карта битрейта и полный набор кнопок",
    createdAt: 1700000000007,
    isBuiltIn: true,
    data: {
      playerInterfaceTheme: "lmpv",
      playerTheme: "amethyst",
      liquidGlassStyle: "capsule",
      liquidGlassBlur: 88,
      liquidGlassRefraction: 5,
      liquidGlassDispersion: 6,
      liquidGlassTint: "amethyst",
      uiFont: "jakarta",
      accentColor: "#c7b5ec",
      glowIntensity: "medium",
      uiOpacity: 0.91,
      controlBarStyle: "capsule",
      uiRadius: "smooth",
      settingsStyle: "modal",
      uiScale: { mode: "auto" },
      timePosition: "volume_right",
      timeFormat: "elapsed_total",
      heatmap: {
        enabled: true,
        style: "area",
        dataSource: "video_bitrate",
        palette: "plasma",
        placement: "above_controls",
        height: 26,
        opacity: 0.88,
      },
      animationsEnabled: true,
      showTrackNames: true,
      visibleButtons: {
        repeat: true,
        shuffle: true,
        alwaysOnTop: true,
        info: true,
        mediaInfo: true,
        visualizer: true,
        screenshot: true,
        playlist: true,
        fullscreen: true,
        skipOpening: true,
        speed: true,
        seekButtons: true,
      },
      utilityButtonCards: [
        ["speed", "skipOpening", "alwaysOnTop"],
        ["info", "mediaInfo", "visualizer"],
        ["playlist", "screenshot"],
        ["fullscreen"],
      ],
      ambient: {
        mode: "blur",
        blur_radius: 90,
      },
      visualizer: {
        enabled: true,
        placement: "above_timeline",
        mode: "blob",
        theme: "violet",
        height: 28,
      },
      saveTracksToVideoDir: true,
      hotloadEnabled: false,
      skipOpeningSeconds: 90,
      seekStepSeconds: 10,
    },
  },
  {
    id: "builtin_obsidian_telemetry",
    name: "Обсидиан Студио",
    description: "Строгая студийная геометрия 0 px, шрифт JetBrains Mono, матричный спектр и блоки битрейта Thermal",
    createdAt: 1700000000008,
    isBuiltIn: true,
    data: {
      playerInterfaceTheme: "lmpv",
      playerTheme: "graphite",
      liquidGlassStyle: "docked",
      liquidGlassBlur: 70,
      liquidGlassRefraction: 2,
      liquidGlassDispersion: 1,
      liquidGlassTint: "graphite",
      uiFont: "mono",
      accentColor: "#00bed6",
      glowIntensity: "soft",
      uiOpacity: 0.98,
      controlBarStyle: "docked",
      uiRadius: "none",
      settingsStyle: "sidebar",
      uiScale: { mode: "auto" },
      timePosition: "toolbar_right",
      timeFormat: "elapsed_remaining",
      heatmap: {
        enabled: true,
        style: "blocks",
        dataSource: "video_bitrate",
        palette: "thermal",
        placement: "above_timeline",
        height: 22,
        opacity: 0.95,
      },
      animationsEnabled: false,
      showTrackNames: true,
      visibleButtons: {
        repeat: true,
        shuffle: false,
        alwaysOnTop: true,
        info: true,
        mediaInfo: true,
        visualizer: true,
        screenshot: true,
        playlist: true,
        fullscreen: true,
        skipOpening: true,
        speed: true,
        seekButtons: true,
      },
      utilityButtonCards: [
        [
          "speed",
          "info",
          "mediaInfo",
          "visualizer",
          "screenshot",
          "playlist",
          "alwaysOnTop",
          "skipOpening",
          "fullscreen",
        ],
      ],
      ambient: {
        mode: "off",
        blur_radius: 20,
      },
      visualizer: {
        enabled: true,
        placement: "toolbar",
        mode: "matrix",
        theme: "matrix",
        height: 22,
      },
      saveTracksToVideoDir: true,
      hotloadEnabled: true,
      skipOpeningSeconds: 90,
      seekStepSeconds: 5,
    },
  },
  {
    id: "builtin_espresso_lounge",
    name: "Эспрессо Лаунж",
    description: "Тёплая бронза, медовый акцент, время окончания сеанса, глубокий Blur 130 px и золотая волна",
    createdAt: 1700000000009,
    isBuiltIn: true,
    data: {
      playerInterfaceTheme: "lmpv",
      playerTheme: "coffee",
      liquidGlassStyle: "modern",
      liquidGlassBlur: 90,
      liquidGlassRefraction: 5,
      liquidGlassDispersion: 5,
      liquidGlassTint: "coffee",
      uiFont: "jakarta",
      accentColor: "#e5d2a3",
      glowIntensity: "soft",
      uiOpacity: 0.92,
      controlBarStyle: "modern",
      uiRadius: "smooth",
      settingsStyle: "modal",
      uiScale: { mode: "auto" },
      timePosition: "timeline_right",
      timeFormat: "finish_time",
      heatmap: {
        enabled: true,
        style: "spline",
        dataSource: "audio",
        palette: "sunset",
        placement: "above_controls",
        height: 26,
        opacity: 0.85,
      },
      animationsEnabled: true,
      showTrackNames: true,
      visibleButtons: {
        repeat: true,
        shuffle: false,
        alwaysOnTop: true,
        info: false,
        mediaInfo: false,
        visualizer: true,
        screenshot: true,
        playlist: true,
        fullscreen: true,
        skipOpening: true,
        speed: true,
        seekButtons: true,
      },
      utilityButtonCards: BUILTIN_DEFAULT_CARDS.map((card) => [...card]),
      ambient: {
        mode: "blur",
        blur_radius: 130,
      },
      visualizer: {
        enabled: true,
        placement: "above_timeline",
        mode: "waveform",
        theme: "gold",
        height: 22,
      },
      saveTracksToVideoDir: true,
      hotloadEnabled: false,
      skipOpeningSeconds: 90,
      seekStepSeconds: 10,
    },
  },
  {
    id: "builtin_solar_sunset",
    name: "Солнечный горизонт",
    description: "Терракота, коралловый акцент, компактный масштаб 85%, таймер по центру и огненный спектр Ribbon",
    createdAt: 1700000000010,
    isBuiltIn: true,
    data: {
      playerInterfaceTheme: "lmpv",
      playerTheme: "ruby",
      liquidGlassStyle: "capsule",
      liquidGlassBlur: 85,
      liquidGlassRefraction: 6,
      liquidGlassDispersion: 5,
      liquidGlassTint: "ruby",
      uiFont: "outfit",
      accentColor: "#f05a28",
      glowIntensity: "medium",
      uiOpacity: 0.89,
      controlBarStyle: "capsule",
      uiRadius: "default",
      settingsStyle: "modal",
      uiScale: { mode: "compact", value: 0.85 },
      timePosition: "timeline_floating_center",
      timeFormat: "elapsed_total",
      heatmap: {
        enabled: true,
        style: "area",
        dataSource: "audio",
        palette: "sunset",
        placement: "above_controls",
        height: 30,
        opacity: 0.90,
      },
      animationsEnabled: true,
      showTrackNames: true,
      visibleButtons: {
        repeat: true,
        shuffle: false,
        alwaysOnTop: true,
        info: false,
        mediaInfo: false,
        visualizer: true,
        screenshot: true,
        playlist: true,
        fullscreen: true,
        skipOpening: true,
        speed: true,
        seekButtons: true,
      },
      utilityButtonCards: [
        ["speed", "skipOpening"],
        ["alwaysOnTop", "info", "mediaInfo", "visualizer", "playlist", "screenshot"],
        ["fullscreen"],
      ],
      ambient: {
        mode: "blur",
        blur_radius: 110,
      },
      visualizer: {
        enabled: true,
        placement: "toolbar",
        mode: "ribbon",
        theme: "fire",
        height: 24,
      },
      saveTracksToVideoDir: true,
      hotloadEnabled: false,
      skipOpeningSeconds: 90,
      seekStepSeconds: 10,
    },
  },
];

/**
 * Creates a snapshot of current player settings as a preset object.
 */
export async function captureCurrentSettings(name: string): Promise<SettingsPreset> {
  const accentColor = localStorage.getItem("l-mpv-accent-color") || "#7fc7ff";
  const glowIntensity = getGlowIntensity();
  const uiOpacity = Number(localStorage.getItem("l-mpv-ui-opacity") || 0.88);
  const animationsEnabled = localStorage.getItem("l-mpv-animations-enabled") !== "false";
  const showTrackNames = localStorage.getItem("l-mpv-show-track-names") !== "false";

  let visibleButtons: Record<string, boolean> = {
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
  try {
    const rawBtns = localStorage.getItem("l-mpv-visible-buttons");
    if (rawBtns) {
      visibleButtons = { ...visibleButtons, ...JSON.parse(rawBtns) };
    }
  } catch (e) {
    console.error("Ошибка чтения кнопок:", e);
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
  } catch (e) {
    console.error("Ошибка получения настроек Blur:", e);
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
    id: `preset_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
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

/**
 * Immediately applies all parameters of the selected preset.
 */
export async function applySettingsPreset(preset: SettingsPreset): Promise<void> {
  const { data } = preset;

  if (data.ambient) {
    const ambient = normalizeAmbientSettings(data.ambient);
    await saveAmbientSettings(ambient);
    window.dispatchEvent(new CustomEvent("l-mpv-ambient-changed", { detail: ambient }));
  }

  beginSettingsBatch();
  try {
    // 0. Main interface mode (L-MPV or Liquid Glass) and glass parameters
    const targetInterfaceTheme: PlayerTheme =
      data.playerInterfaceTheme === "glass" || data.playerInterfaceTheme === "lmpv"
        ? data.playerInterfaceTheme
        : getPlayerTheme();
    if (data.playerInterfaceTheme === "glass" || data.playerInterfaceTheme === "lmpv") {
      setPlayerTheme(data.playerInterfaceTheme);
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

    // 0.1. Player theme (L-MPV background and surface colors; ignored if absent or invalid so Glass presets keep user's palette)
    if (isKnownPlayerThemeId(data.playerTheme)) {
      savePlayerTheme(data.playerTheme);
    }

    // 1. Accent color (persist storage key before applying so event listeners read consistent state)
    if (data.accentColor) {
      if (data.accentColor === "windows") {
        localStorage.setItem("l-mpv-accent-color", "windows");
        try {
          const winHex = await invoke<string>("get_windows_accent_color");
          localStorage.setItem("l-mpv-accent-color-windows", winHex);
          applyAccentColor(winHex);
        } catch {
          applyAccentColor("#7fc7ff");
        }
      } else {
        localStorage.setItem("l-mpv-accent-color", data.accentColor);
        applyAccentColor(data.accentColor);
      }
    }

    // 2. Glow intensity
    if (data.glowIntensity) {
      saveGlowIntensity(data.glowIntensity);
    }

    // 3. UI opacity
    if (typeof data.uiOpacity === "number") {
      saveUiOpacity(data.uiOpacity);
    }

    // 3.1 UI border radius
    if (data.uiRadius) {
      if (typeof data.uiRadius === "string") {
        saveUiRadius(data.uiRadius);
      } else {
        saveUiRadius(data.uiRadius.level, data.uiRadius.value);
      }
    }

    // 3.2 UI scale
    if (data.uiScale) {
      saveUiScale(data.uiScale.mode, data.uiScale.value);
    }

    // 3.3 UI font
    if (data.uiFont) {
      saveUiFont(data.uiFont as UiFontId);
    }

    // 3.4 Playback time display position
    if (data.timePosition) {
      saveTimePosition(data.timePosition);
    }

    // 3.5 Playback time format
    if (data.timeFormat) {
      saveTimeFormat(data.timeFormat);
    }

    // 3.6 Control bar style (independent for L-MPV and Liquid Glass; legacy Glass presets never overwrite L-MPV layout)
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

    // 3.7 UI language
    if (data.language === "ru" || data.language === "en") {
      saveLocale(data.language);
    }

    // 4. Smooth animations — via unified setter (localStorage + class + data attribute)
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

    // 5. Track titles
    if (typeof data.showTrackNames === "boolean") {
      localStorage.setItem("l-mpv-show-track-names", data.showTrackNames ? "true" : "false");
    }

    // 6. Visible buttons
    if (data.visibleButtons) {
      localStorage.setItem("l-mpv-visible-buttons", JSON.stringify(data.visibleButtons));
    }
    if (Array.isArray(data.utilityButtonCards)) {
      saveUtilityCards(data.utilityButtonCards, { notify: false });
      window.dispatchEvent(new Event(UTILITY_CARDS_CHANGED_EVENT));
    }

    // 7. Custom colors
    if (data.customColors && Array.isArray(data.customColors)) {
      saveCustomColors(data.customColors);
    }

    // 9. Audio visualizer
    if (data.visualizer) {
      saveVisualizerConfig(data.visualizer);
    }

    // 9.1. Timeline heatmap
    if (data.heatmap) {
      saveHeatmapConfig(data.heatmap);
    }

    // 10. Track persistence and hotload behavior
    if (typeof data.saveTracksToVideoDir === "boolean") {
      localStorage.setItem("l-mpv-save-tracks-to-video-dir", data.saveTracksToVideoDir ? "true" : "false");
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

    // 11. Hotkeys (if saved in the preset)
    if (data.customHotkeys && Object.keys(data.customHotkeys).length > 0) {
      saveCustomHotkeys(data.customHotkeys);
    }

    // 12. Mark active preset and mark batch dirty so closing the batch emits one consolidated event
    saveActivePresetId(preset.id);
    dispatchSettingsChanged();
  } finally {
    endSettingsBatch();
  }
  window.dispatchEvent(new CustomEvent("l-mpv-preset-applied", { detail: preset }));
}

/**
 * Loads user presets from individual files in config/presets/*.json and localStorage.
 */
export async function loadUserPresets(): Promise<SettingsPreset[]> {
  const revision = userPresetsCacheRevision();
  const normalizeList = (list: unknown[]): SettingsPreset[] => {
    return list
      .filter((item): item is SettingsPreset => {
        return !!(item && typeof item === "object" && typeof (item as SettingsPreset).name === "string");
      })
      .map((item) => ({
        id: item.id || `preset_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        name: item.name,
        description: item.description,
        createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
        updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : undefined,
        isBuiltIn: false,
        data: {
          ...(item.data || {}),
          ambient: normalizeAmbientSettings(item.data?.ambient),
        },
      }));
  };

  try {
    // 1. Try reading from backend (scanning config/presets/*.json)
    const jsonFromBackend = await invoke<string>("get_settings_presets");
    if (jsonFromBackend && jsonFromBackend.trim() !== "") {
      const parsed = JSON.parse(jsonFromBackend);
      if (Array.isArray(parsed)) {
        const normalized = normalizeList(parsed);
        if (revision !== userPresetsCacheRevision()) return getUserPresetsCache() ?? normalized;
        localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(normalized));
        return normalized;
      }
    }
  } catch (e) {
    console.warn("Чтение пресетов из бэкенда не удалось, используется локальное хранилище:", e);
  }

  // 2. Fallback to localStorage
  try {
    const raw = localStorage.getItem(PRESETS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return normalizeList(parsed);
      }
    }
  } catch (e) {
    console.error("Ошибка чтения пресетов из localStorage:", e);
  }

  return [];
}

/**
 * Saves the user preset list to localStorage and config/presets.json.
 */
export async function saveUserPresets(presets: SettingsPreset[]): Promise<void> {
  const userOnly = presets.filter((p) => !p.isBuiltIn);
  const jsonStr = JSON.stringify(userOnly, null, 2);

  try {
    localStorage.setItem(PRESETS_STORAGE_KEY, jsonStr);
  } catch (e) {
    console.error("Ошибка записи пресетов в localStorage:", e);
  }

  await invoke("save_settings_presets", { presetsJson: jsonStr });

  setUserPresetsCache(userOnly);
  window.dispatchEvent(new CustomEvent("l-mpv-presets-updated"));
}

/**
 * Exports the selected preset with a mandatory save location dialog.
 */
export async function exportPresetToFile(preset: SettingsPreset): Promise<string | null> {
  const cleanName = preset.name.replace(/[\\/:*?"<>|]/g, "_").trim() || "preset";
  const defaultFileName = `l-mpv-preset-${cleanName}.json`;

  return saveTextWithDialog({
    title: `Экспорт пресета «${preset.name}»`,
    defaultFileName,
    filterName: "Пресет L-MPV (*.json)",
    extensions: ["json"],
    content: JSON.stringify(preset, null, 2),
  });
}

/**
 * Exports all user presets with a mandatory save location dialog.
 */
export async function exportAllPresetsToFile(presets: SettingsPreset[]): Promise<string | null> {
  const userOnly = presets.filter((p) => !p.isBuiltIn);
  const defaultFileName = `l-mpv-presets-all-${new Date().toISOString().slice(0, 10)}.json`;

  return saveTextWithDialog({
    title: "Экспорт всех пресетов настроек",
    defaultFileName,
    filterName: "Пресеты L-MPV (*.json)",
    extensions: ["json"],
    content: JSON.stringify(userOnly, null, 2),
  });
}

/**
 * Native preset import via Windows Explorer file picker dialog.
 */
export async function importPresetsFromNativeDialog(): Promise<SettingsPreset[]> {
  try {
    const selectedPath = await open({
      title: "Выберите файл пресета для импорта (.json)",
      multiple: false,
      directory: false,
      filters: [
        {
          name: "Файлы пресетов (*.json)",
          extensions: ["json"],
        },
      ],
    });

    if (!selectedPath || typeof selectedPath !== "string") {
      return [];
    }

    const fileContent = await invoke<string>("read_text_file", { path: selectedPath });
    return parseImportedPresets(fileContent);
  } catch (e) {
    console.error("Ошибка нативного импорта пресета:", e);
    throw e;
  }
}

/**
 * Opens the portable config/presets/ folder in Windows Explorer.
 */
export async function openPresetsFolder(): Promise<void> {
  try {
    await invoke("open_presets_folder");
  } catch (e) {
    console.error("Ошибка открытия папки пресетов:", e);
  }
}

/**
 * Parses and validates imported JSON text containing presets.
 */
export function parseImportedPresets(jsonString: string): SettingsPreset[] {
  try {
    const parsed = JSON.parse(jsonString);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const valid: SettingsPreset[] = [];

    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const d = (item.data && typeof item.data === "object") ? item.data : item;
      const rawName = typeof item.name === "string" ? item.name : "Импортированный пресет";

      valid.push({
        id: `preset_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        name: `${rawName.replace(/\s*\(Импорт\)\s*/g, "")} (Импорт)`,
        createdAt: Date.now(),
        isBuiltIn: false,
        data: {
          playerInterfaceTheme:
            d.playerInterfaceTheme === "lmpv" || d.playerInterfaceTheme === "glass"
              ? d.playerInterfaceTheme
              : undefined,
          playerTheme: isKnownPlayerThemeId(d.playerTheme)
            ? d.playerTheme
            : d.playerInterfaceTheme === "glass" && (!d.playerTheme || d.playerTheme === "transparent")
            ? undefined
            : "graphite",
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
          uiFont: typeof d.uiFont === "string" && d.uiFont.trim() ? d.uiFont : undefined,
          controlBarStyle: normalizePresetBarStyle(d.controlBarStyle),
          timePosition: ["timeline_right", "timeline_left", "volume_right", "toolbar_right", "timeline_floating_center", "titlebar"].includes(d.timePosition) ? d.timePosition : undefined,
          timeFormat: ["elapsed_total", "elapsed_remaining", "remaining_only", "finish_time"].includes(d.timeFormat) ? d.timeFormat : undefined,
          settingsStyle: d.settingsStyle === "modal" || d.settingsStyle === "sidebar" ? d.settingsStyle : undefined,
          language: d.language === "ru" || d.language === "en" ? d.language : undefined,
          accentColor: d.accentColor || "#7fc7ff",
          glowIntensity: d.glowIntensity || "medium",
          uiOpacity: typeof d.uiOpacity === "number" ? d.uiOpacity : 0.88,
          uiRadius: d.uiRadius,
          uiScale: d.uiScale,
          animationsEnabled: d.animationsEnabled !== false,
          tabAnimationStyle: isTabAnimationStyle(d.tabAnimationStyle)
            ? d.tabAnimationStyle
            : undefined,
          animationPreferences:
            d.animationPreferences && typeof d.animationPreferences === "object"
              ? normalizeAnimationPreferences(d.animationPreferences, d.tabAnimationStyle)
              : undefined,
          showTrackNames: d.showTrackNames !== false,
          visibleButtons: d.visibleButtons || {},
          utilityButtonCards: Array.isArray(d.utilityButtonCards)
            ? normalizeUtilityCards(d.utilityButtonCards, true)
            : undefined,
          customColors: d.customColors || [],
          ambient: normalizeAmbientSettings(d.ambient),
          visualizer: d.visualizer || {
            enabled: false,
            placement: "off",
            mode: "waveform",
            theme: "accent",
            height: 22,
          },
          heatmap: d.heatmap,
          saveTracksToVideoDir: d.saveTracksToVideoDir !== false,
          hotloadEnabled: d.hotloadEnabled === true,
          skipOpeningSeconds: typeof d.skipOpeningSeconds === "number" ? d.skipOpeningSeconds : 90,
          seekStepSeconds: typeof d.seekStepSeconds === "number" ? d.seekStepSeconds : 10,
          customHotkeys: d.customHotkeys,
        },
      });
    }
    return valid;
  } catch (e) {
    throw new Error("Неверный формат JSON файла пресета");
  }
}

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
  } catch (e) {
    console.error("Ошибка сохранения активного пресета:", e);
  }
}

/**
 * Checks whether current player settings match the preset configuration.
 */
export function isSettingsMatchingPreset(
  current: SettingsPresetData,
  preset: SettingsPresetData
): boolean {
  if (!current || !preset) return false;

  // 0. Interface mode (L-MPV / Liquid Glass)
  if (preset.playerInterfaceTheme) {
    if ((current.playerInterfaceTheme || "lmpv") !== preset.playerInterfaceTheme) {
      return false;
    }
  }
  const effectiveInterfaceTheme: PlayerTheme =
    preset.playerInterfaceTheme || current.playerInterfaceTheme || "lmpv";

  // 1. Player color (L-MPV) or Liquid Glass tint and blur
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
  } else {
    const curTheme = current.playerTheme || "graphite";
    const preTheme = preset.playerTheme || "graphite";
    if (curTheme !== preTheme) return false;
  }

  // 2. UI font
  const curFont = current.uiFont || "inter";
  const preFont = preset.uiFont || "inter";
  if (curFont !== preFont) return false;

  if (preset.settingsStyle) {
    if (getSavedUiSettingsStyle() !== preset.settingsStyle) return false;
  }

  if (preset.language) {
    if (getEffectiveLocale() !== preset.language) return false;
  }

  // Compare only explicit options: older presets do not constrain missing fields.
  const normalizeStyle = (value: string | undefined) => value === "floating" ? "modern" : value || "modern";
  if (preset.lmpvControlBarStyle) {
    if (
      normalizeStyle(current.lmpvControlBarStyle || current.controlBarStyle) !==
      normalizeStyle(preset.lmpvControlBarStyle)
    ) {
      return false;
    }
    if (
      preset.liquidGlassStyle &&
      normalizeStyle(current.liquidGlassStyle || current.controlBarStyle) !==
        normalizeStyle(preset.liquidGlassStyle)
    ) {
      return false;
    }
  } else if (effectiveInterfaceTheme === "glass") {
    const preGlassStyle = preset.liquidGlassStyle || preset.controlBarStyle;
    if (
      preGlassStyle &&
      normalizeStyle(current.liquidGlassStyle || current.controlBarStyle) !== normalizeStyle(preGlassStyle)
    ) {
      return false;
    }
  } else if (
    preset.controlBarStyle &&
    normalizeStyle(current.lmpvControlBarStyle || current.controlBarStyle) !== normalizeStyle(preset.controlBarStyle)
  ) {
    return false;
  }
  if (preset.timePosition && (current.timePosition || "timeline_right") !== preset.timePosition) return false;
  if (preset.timeFormat && (current.timeFormat || "elapsed_total") !== preset.timeFormat) return false;

  // 3. Accent color
  const curAccent = (current.accentColor || "#7fc7ff").toLowerCase();
  const preAccent = (preset.accentColor || "#7fc7ff").toLowerCase();
  if (curAccent !== preAccent) return false;

  // 4. Neon glow intensity
  const curGlow = current.glowIntensity || "soft";
  const preGlow = preset.glowIntensity || "soft";
  if (curGlow !== preGlow) return false;

  // 5. UI opacity (used in classic L-MPV mode)
  if (effectiveInterfaceTheme !== "glass") {
    const curOpacity = Math.round(Number(current.uiOpacity ?? 0.88) * 100);
    const preOpacity = Math.round(Number(preset.uiOpacity ?? 0.88) * 100);
    if (curOpacity !== preOpacity) return false;
  }

  // 6. Border radius
  const curRadiusLevel = typeof current.uiRadius === "string" ? current.uiRadius : current.uiRadius?.level || "default";
  const preRadiusLevel = typeof preset.uiRadius === "string" ? preset.uiRadius : preset.uiRadius?.level || "default";
  if (curRadiusLevel !== preRadiusLevel) return false;
  if (curRadiusLevel === "custom") {
    const curVal = typeof current.uiRadius === "object" ? current.uiRadius?.value : undefined;
    const preVal = typeof preset.uiRadius === "object" ? preset.uiRadius?.value : undefined;
    if (curVal !== preVal) return false;
  }

  // 7. UI scale
  const curScaleMode = current.uiScale?.mode || "auto";
  const preScaleMode = preset.uiScale?.mode || "auto";
  if (curScaleMode !== preScaleMode) return false;
  if (curScaleMode === "custom") {
    const curScaleVal = Math.round((current.uiScale?.value ?? 1.0) * 100);
    const preScaleVal = Math.round((preset.uiScale?.value ?? 1.0) * 100);
    if (curScaleVal !== preScaleVal) return false;
  }

  // 8. Smooth animations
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

  // 9. Track titles
  if (Boolean(current.showTrackNames) !== Boolean(preset.showTrackNames)) return false;

  // 10. Visible buttons and utility cards
  if (current.visibleButtons && preset.visibleButtons) {
    const allKeys = Array.from(new Set([...Object.keys(current.visibleButtons), ...Object.keys(preset.visibleButtons)]));
    for (const key of allKeys) {
      const curBtn = current.visibleButtons[key] !== false;
      const preBtn = preset.visibleButtons[key] !== false;
      if (curBtn !== preBtn) return false;
    }
  }
  if (preset.utilityButtonCards && current.utilityButtonCards) {
    if (JSON.stringify(current.utilityButtonCards) !== JSON.stringify(preset.utilityButtonCards)) {
      return false;
    }
  }

  // 10.2 Time position and format
  if (preset.timePosition && current.timePosition) {
    if (current.timePosition !== preset.timePosition) return false;
  }
  if (preset.timeFormat && current.timeFormat) {
    if (current.timeFormat !== preset.timeFormat) return false;
  }

  // 11. Blur
  if (current.ambient && preset.ambient) {
    const currentAmbient = normalizeAmbientSettings(current.ambient);
    const presetAmbient = normalizeAmbientSettings(preset.ambient);
    if (currentAmbient.mode !== presetAmbient.mode) return false;
    if (currentAmbient.mode === "blur") {
      if (currentAmbient.blur_radius !== presetAmbient.blur_radius) return false;
    }

  }

  // 12. Audio visualizer
  if (current.visualizer && preset.visualizer) {
    const curVisEnabled = Boolean(current.visualizer.enabled && current.visualizer.placement !== "off");
    const preVisEnabled = Boolean(preset.visualizer.enabled && preset.visualizer.placement !== "off");
    if (curVisEnabled !== preVisEnabled) return false;
    if (curVisEnabled) {
      if (current.visualizer.placement !== preset.visualizer.placement) return false;
      if (current.visualizer.mode !== preset.visualizer.mode) return false;
      if (preset.visualizer.theme && current.visualizer.theme !== preset.visualizer.theme) return false;
      if (typeof preset.visualizer.height === "number" && current.visualizer.height !== preset.visualizer.height) return false;
    }
  }

  // 12.1. Timeline heatmap
  if (preset.heatmap) {
    const curHeatmap = current.heatmap || DEFAULT_HEATMAP_CONFIG;
    if (Boolean(curHeatmap.enabled) !== Boolean(preset.heatmap.enabled)) return false;
    if (preset.heatmap.enabled) {
      if (curHeatmap.style !== preset.heatmap.style) return false;
      if (curHeatmap.dataSource !== preset.heatmap.dataSource) return false;
      if (curHeatmap.palette !== preset.heatmap.palette) return false;
      if (curHeatmap.placement !== preset.heatmap.placement) return false;
      if (Math.round(curHeatmap.height) !== Math.round(preset.heatmap.height)) return false;
      if (Math.round(curHeatmap.opacity * 100) !== Math.round(preset.heatmap.opacity * 100)) return false;
    }
  }

  // 13. Additional options
  if (Boolean(current.saveTracksToVideoDir) !== Boolean(preset.saveTracksToVideoDir)) return false;
  if (Boolean(current.hotloadEnabled) !== Boolean(preset.hotloadEnabled)) return false;
  if (Number(current.skipOpeningSeconds || 90) !== Number(preset.skipOpeningSeconds || 90)) return false;
  if (Number(current.seekStepSeconds || 10) !== Number(preset.seekStepSeconds || 10)) return false;

  // 14. Hotkeys (if defined in the preset)
  if (preset.customHotkeys && Object.keys(preset.customHotkeys).length > 0) {
    if (!current.customHotkeys) return false;
    for (const [key, binds] of Object.entries(preset.customHotkeys)) {
      const curBinds = current.customHotkeys[key] || [];
      if (binds.join(",") !== curBinds.join(",")) return false;
    }
  }

  return true;
}

