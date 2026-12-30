import type { GlowIntensity } from "../theme/colors";
import type { ControlBarStyle } from "../theme/controlBarStyle";
import type { PlayerTheme } from "../theme/liquidGlass/preferences";
import type {
  UiRadiusLevel,
  UiScaleMode,
  UiSettingsStyle,
} from "../theme/tokens";
import { normalizeAmbientSettings } from "../utils/ambientSettingsUtils";
import {
  DEFAULT_ANIMATION_PREFERENCES,
  normalizeAnimationPreferences,
  type AnimationPreferences,
  type SurfaceAnimationStyle,
  type TabAnimationStyle,
} from "../utils/animationUtils";
import type { UtilityButtonId } from "../utils/controlBarUtilityLayout";
import type {
  HeatmapDataSource,
  HeatmapPalette,
  HeatmapPlacement,
  HeatmapStyle,
} from "../utils/heatmapConfig";
import type { TimeFormatMode } from "../utils/timeFormatUtils";
import type { TimeDisplayPosition } from "../utils/timePositionUtils";
import type {
  VisualizerMode,
  VisualizerPlacement,
  VisualizerTheme,
} from "../utils/visualizerConfig";
import {
  createPresetId,
  isKnownPlayerThemeId,
  normalizePresetBarStyle,
  sanitizeImportedPresetData,
  type SettingsPreset,
  type SettingsPresetData,
} from "./types";

export const PRESET_SHARE_CODE_PREFIX = "LMPV1-";
const SHARE_SCHEMA_VERSION = 1;
const MAX_SHARE_INPUT_LENGTH = 32_768;

export type PresetShareCodeErrorReason =
  | "empty"
  | "not_a_code"
  | "too_large"
  | "unsupported_version"
  | "corrupted";

export class PresetShareCodeError extends Error {
  public readonly reason: PresetShareCodeErrorReason;

  public constructor(reason: PresetShareCodeErrorReason, message: string) {
    super(message);
    this.name = "PresetShareCodeError";
    this.reason = reason;
  }
}

const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function ownLookup<T>(map: Readonly<Record<string, T>>, key: unknown): T | undefined {
  if (typeof key !== "string") return undefined;
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

const BUTTON_KEYS = [
  "repeat",
  "shuffle",
  "alwaysOnTop",
  "info",
  "mediaInfo",
  "visualizer",
  "screenshot",
  "playlist",
  "fullscreen",
  "skipOpening",
  "speed",
  "seekButtons",
] as const;

const UTILITY_BUTTON_IDS: readonly UtilityButtonId[] = [
  "speed",
  "skipOpening",
  "alwaysOnTop",
  "info",
  "mediaInfo",
  "visualizer",
  "playlist",
  "screenshot",
  "fullscreen",
];

const ANIMATION_TOGGLE_KEYS = [
  "hoverRail",
  "iconMorph",
  "rollingDigits",
  "volumeRibbon",
  "seekRuler",
  "timelinePulse",
  "screenshotFlight",
  "hudToast",
  "liquidProgress",
  "dataCharts",
] as const;

const TIME_POSITIONS: readonly TimeDisplayPosition[] = [
  "timeline_right",
  "timeline_left",
  "volume_right",
  "toolbar_right",
  "timeline_floating_center",
  "titlebar",
];

const TIME_FORMATS: readonly TimeFormatMode[] = [
  "elapsed_total",
  "elapsed_remaining",
  "remaining_only",
  "finish_time",
];

const VIZ_PLACEMENTS: readonly VisualizerPlacement[] = [
  "above_timeline",
  "toolbar",
  "inside_timeline",
  "off",
];

const VIZ_MODES: readonly VisualizerMode[] = [
  "waveform",
  "spectrum",
  "bars",
  "matrix",
  "ribbon",
  "particles",
  "circular",
  "blob",
  "strings",
];

const HEATMAP_STYLES: readonly HeatmapStyle[] = [
  "bars",
  "spline",
  "area",
  "blocks",
  "steps",
];

const HEATMAP_SOURCES: readonly HeatmapDataSource[] = [
  "audio",
  "video_bitrate",
];

const HEATMAP_PLACEMENTS: readonly HeatmapPlacement[] = [
  "above_timeline",
  "above_controls",
];

const BAR_TO_SHORT: Record<ControlBarStyle, string> = {
  capsule: "c",
  modern: "m",
  docked: "d",
};

const SHORT_TO_BAR: Record<string, ControlBarStyle> = {
  c: "capsule",
  m: "modern",
  d: "docked",
  capsule: "capsule",
  modern: "modern",
  floating: "modern",
  docked: "docked",
};

const GLOW_TO_SHORT: Record<GlowIntensity, string> = {
  off: "o",
  soft: "s",
  medium: "m",
  intense: "i",
};

const SHORT_TO_GLOW: Record<string, GlowIntensity> = {
  o: "off",
  s: "soft",
  m: "medium",
  i: "intense",
  off: "off",
  soft: "soft",
  medium: "medium",
  intense: "intense",
};

const RADIUS_TO_SHORT: Record<UiRadiusLevel, string> = {
  none: "n",
  minimal: "m",
  default: "d",
  smooth: "s",
  pill: "p",
  custom: "c",
};

const SHORT_TO_RADIUS: Record<string, UiRadiusLevel> = {
  n: "none",
  m: "minimal",
  d: "default",
  s: "smooth",
  p: "pill",
  c: "custom",
  none: "none",
  minimal: "minimal",
  default: "default",
  smooth: "smooth",
  pill: "pill",
  custom: "custom",
};

const TAB_TO_SHORT: Record<TabAnimationStyle, string> = {
  off: "o",
  slide: "s",
  gooey: "g",
  rubber: "r",
};

const SHORT_TO_TAB: Record<string, TabAnimationStyle> = {
  o: "off",
  s: "slide",
  g: "gooey",
  r: "rubber",
  off: "off",
  slide: "slide",
  gooey: "gooey",
  rubber: "rubber",
};

const SURFACE_TO_SHORT: Record<SurfaceAnimationStyle, string> = {
  off: "o",
  slide: "s",
  fade: "f",
};

const SHORT_TO_SURFACE: Record<string, SurfaceAnimationStyle> = {
  o: "off",
  s: "slide",
  f: "fade",
  off: "off",
  slide: "slide",
  fade: "fade",
};

interface CompactPresetPayloadV1 {
  /** Preset display name */
  n: string;
  /** Optional description (user presets) */
  d?: string;
  /** Interface theme: "l" (lmpv) | "g" (glass) */
  it?: string;
  /** L-MPV player palette ID (omitted when intentionally unset in Glass presets) */
  pt?: string;
  /** L-MPV control bar style */
  ls?: string;
  /** Liquid Glass control bar style */
  gs?: string;
  /** Active control bar style */
  cs?: string;
  /** Liquid Glass blur (0..100) */
  gb?: number;
  /** Liquid Glass refraction (0..10) */
  gr?: number;
  /** Liquid Glass dispersion (0..10) */
  gd?: number;
  /** Liquid Glass tint ID */
  gt?: string;
  /** Settings window layout ("m" | "s") */
  ss?: string;
  /** UI locale ("ru" | "en") */
  lg?: string;
  /** UI font ID */
  fn?: string;
  /** Time display position index */
  tp?: number | string;
  /** Time display format index */
  tf?: number | string;
  /** Accent color */
  ac: string;
  /** Glow intensity */
  gl: string;
  /** UI opacity percent (10..100) */
  op: number;
  /** UI border radius */
  rd?: string | [string, number];
  /** UI scale */
  sc?: string | [string, number];
  /** Animations master toggle (0 when disabled, omitted when true) */
  ae?: 0 | 1;
  /** Tab animation style */
  ts?: string;
  /** Packed animation preferences [tabShort, surfaceShort, toggleBitmask10] */
  ap?: [string, string, number];
  /** Show track names (0 when disabled, omitted when true) */
  tn?: 0 | 1;
  /** 12-bit visible buttons mask */
  vb?: number;
  /** Extra non-standard visible button entries */
  vx?: Record<string, boolean>;
  /** Packed utility button cards (e.g. "01234567.8") */
  uc?: string;
  /** Custom accent colors */
  cc?: string[];
  /** Ambient settings [mode, blurRadius] */
  am?: [string, number];
  /** Visualizer [enabledBit, placementIdx, modeIdx, theme, height] */
  vz?: [0 | 1, number, number, string, number];
  /** Heatmap [enabledBit, styleIdx, sourceIdx, palette, placementIdx, height, opacityPct] */
  hm?: [0 | 1, number, number, string, number, number, number];
  /** Save tracks to video dir (0 when disabled, omitted when true) */
  sd?: 0 | 1;
  /** Hotload external tracks (1 when enabled, omitted when false) */
  hl?: 0 | 1;
  /** Skip opening seconds (omitted when 90) */
  so?: number;
  /** Seek step seconds (omitted when 10) */
  sk?: number;
  /** Custom hotkeys */
  hk?: Record<string, string[]>;
}

const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) !== 0 ? (0xedb88320 ^ (crc >>> 1)) >>> 0 : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const triplet = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      BASE64URL_ALPHABET[(triplet >>> 18) & 63] +
      BASE64URL_ALPHABET[(triplet >>> 12) & 63] +
      BASE64URL_ALPHABET[(triplet >>> 6) & 63] +
      BASE64URL_ALPHABET[triplet & 63];
  }
  const remaining = bytes.length - i;
  if (remaining === 1) {
    const byte = bytes[i];
    out +=
      BASE64URL_ALPHABET[(byte >>> 2) & 63] +
      BASE64URL_ALPHABET[(byte & 3) << 4];
  } else if (remaining === 2) {
    const pair = (bytes[i] << 8) | bytes[i + 1];
    out +=
      BASE64URL_ALPHABET[(pair >>> 10) & 63] +
      BASE64URL_ALPHABET[(pair >>> 4) & 63] +
      BASE64URL_ALPHABET[(pair & 15) << 2];
  }
  return out;
}

function base64UrlToBytes(encoded: string): Uint8Array {
  const clean = encoded.replace(/=+$/g, "");
  if (clean.length === 0 || clean.length % 4 === 1) {
    throw new PresetShareCodeError("corrupted", "Malformed Base64URL length");
  }
  const outLength = Math.floor((clean.length * 3) / 4);
  const out = new Uint8Array(outLength);
  let outIdx = 0;
  let buffer = 0;
  let bits = 0;

  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    let val = -1;
    if (code >= 65 && code <= 90) val = code - 65; // A-Z
    else if (code >= 97 && code <= 122) val = code - 71; // a-z
    else if (code >= 48 && code <= 57) val = code + 4; // 0-9
    else if (code === 45 || code === 43) val = 62; // '-' or '+'
    else if (code === 95 || code === 47) val = 63; // '_' or '/'
    else {
      throw new PresetShareCodeError("corrupted", "Invalid character in preset share code");
    }

    buffer = (buffer << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIdx++] = (buffer >>> bits) & 0xff;
    }
  }
  return out;
}

function packUtilityCards(cards: UtilityButtonId[][] | undefined): string | undefined {
  if (!Array.isArray(cards)) return undefined;
  return cards
    .map((group) =>
      group
        .map((id) => {
          const idx = UTILITY_BUTTON_IDS.indexOf(id);
          return idx >= 0 ? String(idx) : "";
        })
        .filter(Boolean)
        .join(""),
    )
    .filter((segment) => segment.length > 0)
    .join(".");
}

function unpackUtilityCards(packed: unknown): UtilityButtonId[][] | undefined {
  if (typeof packed !== "string" || !packed.trim()) return undefined;
  const groups: UtilityButtonId[][] = [];
  for (const segment of packed.split(".")) {
    const card: UtilityButtonId[] = [];
    for (const ch of segment) {
      const idx = Number.parseInt(ch, 10);
      if (Number.isInteger(idx) && idx >= 0 && idx < UTILITY_BUTTON_IDS.length) {
        card.push(UTILITY_BUTTON_IDS[idx]);
      }
    }
    if (card.length > 0) groups.push(card);
  }
  return groups.length > 0 ? groups : undefined;
}

function packAnimationPrefs(
  prefs: AnimationPreferences | undefined,
  fallbackTab: TabAnimationStyle | undefined,
): [string, string, number] | undefined {
  if (!prefs || typeof prefs !== "object") return undefined;
  const normalized = normalizeAnimationPreferences(prefs, fallbackTab);
  let mask = 0;
  for (let i = 0; i < ANIMATION_TOGGLE_KEYS.length; i++) {
    if (normalized[ANIMATION_TOGGLE_KEYS[i]]) {
      mask |= 1 << i;
    }
  }
  return [
    TAB_TO_SHORT[normalized.tabStyle] ?? "s",
    SURFACE_TO_SHORT[normalized.surfaceStyle] ?? "s",
    mask,
  ];
}

function unpackAnimationPrefs(
  packed: unknown,
): AnimationPreferences | undefined {
  if (!Array.isArray(packed) || packed.length < 3) return undefined;
  const [rawTab, rawSurface, rawMask] = packed as [unknown, unknown, unknown];
  const tabStyle =
    ownLookup(SHORT_TO_TAB, rawTab) ?? DEFAULT_ANIMATION_PREFERENCES.tabStyle;
  const surfaceStyle =
    ownLookup(SHORT_TO_SURFACE, rawSurface) ?? DEFAULT_ANIMATION_PREFERENCES.surfaceStyle;
  const mask = typeof rawMask === "number" && Number.isFinite(rawMask) ? rawMask : 0x3ff;

  const partial: Partial<AnimationPreferences> = { tabStyle, surfaceStyle };
  for (let i = 0; i < ANIMATION_TOGGLE_KEYS.length; i++) {
    partial[ANIMATION_TOGGLE_KEYS[i]] = (mask & (1 << i)) !== 0;
  }
  return normalizeAnimationPreferences(partial, tabStyle);
}

function buildCompactPayload(preset: SettingsPreset): CompactPresetPayloadV1 {
  const { data } = preset;
  const payload: CompactPresetPayloadV1 = {
    n: (preset.name || "Shared Preset").trim().slice(0, 120) || "Shared Preset",
    ac: data.accentColor || "#7fc7ff",
    gl: GLOW_TO_SHORT[data.glowIntensity] ?? "m",
    op: Math.max(10, Math.min(100, Math.round((data.uiOpacity ?? 0.88) * 100))),
  };

  if (!preset.isBuiltIn && preset.description && preset.description.trim()) {
    payload.d = preset.description.trim().slice(0, 240);
  }
  if (data.playerInterfaceTheme === "glass" || data.playerInterfaceTheme === "lmpv") {
    payload.it = data.playerInterfaceTheme === "glass" ? "g" : "l";
  }
  if (isKnownPlayerThemeId(data.playerTheme)) {
    payload.pt = data.playerTheme;
  }

  const lmpvBar = normalizePresetBarStyle(data.lmpvControlBarStyle);
  const glassBar = normalizePresetBarStyle(data.liquidGlassStyle);
  const ctrlBar = normalizePresetBarStyle(data.controlBarStyle);
  if (lmpvBar) payload.ls = BAR_TO_SHORT[lmpvBar];
  if (glassBar) payload.gs = BAR_TO_SHORT[glassBar];
  if (ctrlBar) payload.cs = BAR_TO_SHORT[ctrlBar];

  if (typeof data.liquidGlassBlur === "number" && Number.isFinite(data.liquidGlassBlur)) {
    payload.gb = Math.max(0, Math.min(100, Math.round(data.liquidGlassBlur)));
  }
  if (
    typeof data.liquidGlassRefraction === "number" &&
    Number.isFinite(data.liquidGlassRefraction)
  ) {
    payload.gr = Math.max(0, Math.min(10, Math.round(data.liquidGlassRefraction)));
  }
  if (
    typeof data.liquidGlassDispersion === "number" &&
    Number.isFinite(data.liquidGlassDispersion)
  ) {
    payload.gd = Math.max(0, Math.min(10, Math.round(data.liquidGlassDispersion)));
  }
  if (data.liquidGlassTint) {
    payload.gt = data.liquidGlassTint;
  }
  if (data.settingsStyle === "modal" || data.settingsStyle === "sidebar") {
    payload.ss = data.settingsStyle === "sidebar" ? "s" : "m";
  }
  if (data.language === "ru" || data.language === "en") {
    payload.lg = data.language;
  }
  if (data.uiFont && data.uiFont !== "inter") {
    payload.fn = data.uiFont;
  }
  if (data.timePosition) {
    const idx = TIME_POSITIONS.indexOf(data.timePosition);
    if (idx > 0) payload.tp = idx;
    else if (idx === 0) payload.tp = 0;
  }
  if (data.timeFormat) {
    const idx = TIME_FORMATS.indexOf(data.timeFormat);
    if (idx >= 0) payload.tf = idx;
  }

  if (data.uiRadius) {
    if (typeof data.uiRadius === "string") {
      payload.rd = RADIUS_TO_SHORT[data.uiRadius] ?? "d";
    } else {
      const code = RADIUS_TO_SHORT[data.uiRadius.level] ?? "d";
      payload.rd =
        data.uiRadius.level === "custom" && typeof data.uiRadius.value === "number"
          ? [code, Math.round(data.uiRadius.value)]
          : code;
    }
  }

  if (data.uiScale) {
    if (typeof data.uiScale.value === "number" && Number.isFinite(data.uiScale.value)) {
      if (!(data.uiScale.mode === "auto" && Math.round(data.uiScale.value * 100) === 100)) {
        payload.sc = [data.uiScale.mode, Math.round(data.uiScale.value * 100)];
      }
    } else if (data.uiScale.mode !== "auto") {
      payload.sc = data.uiScale.mode;
    }
  }

  if (data.animationsEnabled === false) {
    payload.ae = 0;
  }
  if (data.tabAnimationStyle && !data.animationPreferences) {
    payload.ts = TAB_TO_SHORT[data.tabAnimationStyle] ?? "s";
  }
  const packedAnim = packAnimationPrefs(data.animationPreferences, data.tabAnimationStyle);
  if (packedAnim) {
    payload.ap = packedAnim;
    if (data.tabAnimationStyle) {
      payload.ts = TAB_TO_SHORT[data.tabAnimationStyle] ?? packedAnim[0];
    }
  }
  if (data.showTrackNames === false) {
    payload.tn = 0;
  }

  if (data.visibleButtons && Object.keys(data.visibleButtons).length > 0) {
    const allStandardPresent = BUTTON_KEYS.every((key) =>
      Object.prototype.hasOwnProperty.call(data.visibleButtons, key),
    );
    if (allStandardPresent) {
      let mask = 0;
      for (let i = 0; i < BUTTON_KEYS.length; i++) {
        if (data.visibleButtons[BUTTON_KEYS[i]] !== false) {
          mask |= 1 << i;
        }
      }
      payload.vb = mask;
      const extras: Record<string, boolean> = {};
      let hasExtras = false;
      for (const [k, v] of Object.entries(data.visibleButtons)) {
        if (
          !FORBIDDEN_KEYS.has(k) &&
          !(BUTTON_KEYS as readonly string[]).includes(k) &&
          typeof v === "boolean"
        ) {
          extras[k] = v;
          hasExtras = true;
        }
      }
      if (hasExtras) payload.vx = extras;
    } else {
      const partial: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(data.visibleButtons)) {
        if (!FORBIDDEN_KEYS.has(k) && typeof v === "boolean") {
          partial[k] = v;
        }
      }
      if (Object.keys(partial).length > 0) payload.vx = partial;
    }
  }

  const packedCards = packUtilityCards(data.utilityButtonCards);
  if (packedCards) payload.uc = packedCards;

  if (Array.isArray(data.customColors) && data.customColors.length > 0) {
    payload.cc = data.customColors.slice(0, 15);
  }

  if (data.ambient) {
    const normalizedAmbient = normalizeAmbientSettings(data.ambient);
    if (!(normalizedAmbient.mode === "off" && normalizedAmbient.blur_radius === 35)) {
      payload.am = [normalizedAmbient.mode, Math.round(normalizedAmbient.blur_radius)];
    }
  }

  if (data.visualizer) {
    const pIdx = Math.max(0, VIZ_PLACEMENTS.indexOf(data.visualizer.placement));
    const mIdx = Math.max(0, VIZ_MODES.indexOf(data.visualizer.mode));
    payload.vz = [
      data.visualizer.enabled ? 1 : 0,
      pIdx,
      mIdx,
      data.visualizer.theme || "accent",
      Math.round(data.visualizer.height || 22),
    ];
  }

  if (data.heatmap) {
    const sIdx = Math.max(0, HEATMAP_STYLES.indexOf(data.heatmap.style));
    const dIdx = Math.max(0, HEATMAP_SOURCES.indexOf(data.heatmap.dataSource));
    const plIdx = Math.max(0, HEATMAP_PLACEMENTS.indexOf(data.heatmap.placement));
    payload.hm = [
      data.heatmap.enabled ? 1 : 0,
      sIdx,
      dIdx,
      data.heatmap.palette || "theme",
      plIdx,
      Math.round(data.heatmap.height || 20),
      Math.round((data.heatmap.opacity ?? 0.85) * 100),
    ];
  }

  if (data.saveTracksToVideoDir === false) payload.sd = 0;
  if (data.hotloadEnabled === true) payload.hl = 1;
  if (typeof data.skipOpeningSeconds === "number" && data.skipOpeningSeconds !== 90) {
    payload.so = Math.round(data.skipOpeningSeconds);
  }
  if (typeof data.seekStepSeconds === "number" && data.seekStepSeconds !== 10) {
    payload.sk = Math.round(data.seekStepSeconds);
  }
  if (data.customHotkeys && Object.keys(data.customHotkeys).length > 0) {
    payload.hk = data.customHotkeys;
  }

  return payload;
}

function expandCompactPayload(raw: CompactPresetPayloadV1): SettingsPresetData {
  const playerInterfaceTheme: PlayerTheme | undefined =
    raw.it === "g" || raw.it === "glass"
      ? "glass"
      : raw.it === "l" || raw.it === "lmpv"
      ? "lmpv"
      : undefined;

  let uiRadius: UiRadiusLevel | { level: UiRadiusLevel; value?: number } | undefined;
  if (typeof raw.rd === "string") {
    uiRadius = ownLookup(SHORT_TO_RADIUS, raw.rd);
  } else if (Array.isArray(raw.rd) && typeof raw.rd[0] === "string") {
    const lvl = ownLookup(SHORT_TO_RADIUS, raw.rd[0]);
    if (lvl) {
      uiRadius =
        typeof raw.rd[1] === "number" ? { level: lvl, value: raw.rd[1] } : lvl;
    }
  }

  let uiScale: { mode: UiScaleMode; value?: number } = { mode: "auto" };
  if (typeof raw.sc === "string") {
    uiScale = { mode: raw.sc as UiScaleMode };
  } else if (Array.isArray(raw.sc) && typeof raw.sc[0] === "string") {
    uiScale =
      typeof raw.sc[1] === "number"
        ? { mode: raw.sc[0] as UiScaleMode, value: raw.sc[1] / 100 }
        : { mode: raw.sc[0] as UiScaleMode };
  }

  const visibleButtons: Record<string, boolean> = {};
  if (typeof raw.vb === "number" && Number.isFinite(raw.vb)) {
    for (let i = 0; i < BUTTON_KEYS.length; i++) {
      visibleButtons[BUTTON_KEYS[i]] = (raw.vb & (1 << i)) !== 0;
    }
  }
  if (raw.vx && typeof raw.vx === "object" && !Array.isArray(raw.vx)) {
    for (const [k, v] of Object.entries(raw.vx)) {
      if (!FORBIDDEN_KEYS.has(k) && typeof v === "boolean") visibleButtons[k] = v;
    }
  }

  const timePosition =
    typeof raw.tp === "number"
      ? TIME_POSITIONS[raw.tp]
      : typeof raw.tp === "string"
      ? (raw.tp as TimeDisplayPosition)
      : undefined;

  const timeFormat =
    typeof raw.tf === "number"
      ? TIME_FORMATS[raw.tf]
      : typeof raw.tf === "string"
      ? (raw.tf as TimeFormatMode)
      : undefined;

  const settingsStyle: UiSettingsStyle | undefined =
    raw.ss === "s" || raw.ss === "sidebar"
      ? "sidebar"
      : raw.ss === "m" || raw.ss === "modal"
      ? "modal"
      : undefined;

  const animationPreferences = unpackAnimationPrefs(raw.ap);
  const tabAnimationStyle =
    ownLookup(SHORT_TO_TAB, raw.ts) ?? animationPreferences?.tabStyle;

  const expandedRecord: Record<string, unknown> = {
    playerInterfaceTheme,
    playerTheme: raw.pt,
    lmpvControlBarStyle: ownLookup(SHORT_TO_BAR, raw.ls),
    liquidGlassStyle: ownLookup(SHORT_TO_BAR, raw.gs),
    controlBarStyle: ownLookup(SHORT_TO_BAR, raw.cs),
    liquidGlassBlur: raw.gb,
    liquidGlassRefraction: raw.gr,
    liquidGlassDispersion: raw.gd,
    liquidGlassTint: raw.gt,
    settingsStyle,
    language: raw.lg,
    uiFont: raw.fn ?? "inter",
    timePosition,
    timeFormat,
    accentColor: raw.ac,
    glowIntensity: ownLookup(SHORT_TO_GLOW, raw.gl),
    uiOpacity: typeof raw.op === "number" ? raw.op / 100 : 0.88,
    uiRadius,
    uiScale,
    animationsEnabled: raw.ae !== 0,
    tabAnimationStyle,
    animationPreferences,
    showTrackNames: raw.tn !== 0,
    visibleButtons,
    utilityButtonCards: unpackUtilityCards(raw.uc),
    customColors: raw.cc,
    ambient: Array.isArray(raw.am)
      ? { mode: raw.am[0], blur_radius: raw.am[1] }
      : { mode: "off", blur_radius: 35 },
    visualizer: Array.isArray(raw.vz)
      ? {
          enabled: raw.vz[0] === 1,
          placement: VIZ_PLACEMENTS[raw.vz[1]] ?? "off",
          mode: VIZ_MODES[raw.vz[2]] ?? "waveform",
          theme: raw.vz[3] as VisualizerTheme,
          height: raw.vz[4],
        }
      : undefined,
    heatmap: Array.isArray(raw.hm)
      ? {
          enabled: raw.hm[0] === 1,
          style: HEATMAP_STYLES[raw.hm[1]] ?? "bars",
          dataSource: HEATMAP_SOURCES[raw.hm[2]] ?? "video_bitrate",
          palette: raw.hm[3] as HeatmapPalette,
          placement: HEATMAP_PLACEMENTS[raw.hm[4]] ?? "above_timeline",
          height: raw.hm[5],
          opacity: typeof raw.hm[6] === "number" ? raw.hm[6] / 100 : 0.85,
        }
      : undefined,
    saveTracksToVideoDir: raw.sd !== 0,
    hotloadEnabled: raw.hl === 1,
    skipOpeningSeconds: typeof raw.so === "number" ? raw.so : 90,
    seekStepSeconds: typeof raw.sk === "number" ? raw.sk : 10,
    customHotkeys: raw.hk,
  };

  return sanitizeImportedPresetData(expandedRecord);
}

/**
 * Extracts a `LMPV1-...` share code token from raw user text (allowing surrounding
 * message text, quotes, backticks, or whitespace).
 */
export function extractPresetShareCode(input: string): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const match = /LMPV\d+-[A-Za-z0-9+/_=-]+/i.exec(trimmed);
  return match ? match[0] : null;
}

/**
 * Checks whether a string contains a preset share code token.
 */
export function isPresetShareCode(input: string): boolean {
  return extractPresetShareCode(input) !== null;
}

/**
 * Encodes a settings preset into a compact, CRC32-verified `LMPV1-...` text code
 * suitable for sharing in chat messages without file attachments.
 */
export function encodePresetShareCode(preset: SettingsPreset): string {
  const compact = buildCompactPayload(preset);
  const jsonBytes = new TextEncoder().encode(JSON.stringify(compact));
  const crc = computeCrc32(jsonBytes);

  const packet = new Uint8Array(5 + jsonBytes.length);
  packet[0] = SHARE_SCHEMA_VERSION;
  packet[1] = (crc >>> 24) & 0xff;
  packet[2] = (crc >>> 16) & 0xff;
  packet[3] = (crc >>> 8) & 0xff;
  packet[4] = crc & 0xff;
  packet.set(jsonBytes, 5);

  return `${PRESET_SHARE_CODE_PREFIX}${bytesToBase64Url(packet)}`;
}

/**
 * Decodes and validates a `LMPV1-...` share code into a ready-to-apply `SettingsPreset`.
 */
export function decodePresetShareCode(input: string): SettingsPreset {
  if (typeof input !== "string" || !input.trim()) {
    throw new PresetShareCodeError("empty", "Preset share code is empty");
  }
  if (input.length > MAX_SHARE_INPUT_LENGTH) {
    throw new PresetShareCodeError("too_large", "Preset share code exceeds maximum length");
  }

  const token = extractPresetShareCode(input);
  if (!token) {
    throw new PresetShareCodeError("not_a_code", "No LMPV preset code found in input");
  }

  const dashIndex = token.indexOf("-");
  const prefix = token.slice(0, dashIndex + 1).toUpperCase();
  if (prefix !== PRESET_SHARE_CODE_PREFIX) {
    const versionMatch = /^LMPV(\d+)-$/.exec(prefix);
    if (versionMatch && Number.parseInt(versionMatch[1], 10) > SHARE_SCHEMA_VERSION) {
      throw new PresetShareCodeError(
        "unsupported_version",
        `Unsupported preset share code version: ${prefix}`,
      );
    }
    throw new PresetShareCodeError("not_a_code", "Unrecognized preset share code prefix");
  }

  const body = token.slice(dashIndex + 1).replace(/\s+/g, "");
  const packet = base64UrlToBytes(body);
  if (packet.length < 7) {
    throw new PresetShareCodeError("corrupted", "Preset share code payload is truncated");
  }

  const version = packet[0];
  if (version !== SHARE_SCHEMA_VERSION) {
    throw new PresetShareCodeError(
      version > SHARE_SCHEMA_VERSION ? "unsupported_version" : "corrupted",
      `Unsupported preset packet version: ${version}`,
    );
  }

  const expectedCrc =
    ((packet[1] << 24) | (packet[2] << 16) | (packet[3] << 8) | packet[4]) >>> 0;
  const jsonBytes = packet.subarray(5);
  const actualCrc = computeCrc32(jsonBytes);
  if (actualCrc !== expectedCrc) {
    throw new PresetShareCodeError("corrupted", "Preset share code checksum mismatch");
  }

  let parsed: unknown;
  try {
    const jsonText = new TextDecoder("utf-8", { fatal: true }).decode(jsonBytes);
    parsed = JSON.parse(jsonText);
  } catch {
    throw new PresetShareCodeError("corrupted", "Failed to decode preset share code JSON");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new PresetShareCodeError("corrupted", "Invalid preset share code structure");
  }

  const payload = parsed as CompactPresetPayloadV1;
  const cleanName =
    typeof payload.n === "string" && payload.n.trim()
      ? payload.n.trim().slice(0, 120)
      : "Shared Preset";
  const cleanDescription =
    typeof payload.d === "string" && payload.d.trim()
      ? payload.d.trim().slice(0, 240)
      : undefined;

  return {
    id: createPresetId(),
    name: cleanName,
    description: cleanDescription,
    createdAt: Date.now(),
    isBuiltIn: false,
    data: expandCompactPayload(payload),
  };
}

/**
 * Generates a share code for a preset and copies it to the system clipboard.
 */
export async function copyPresetShareCode(preset: SettingsPreset): Promise<string> {
  const code = encodePresetShareCode(preset);
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(code);
    return code;
  }
  if (typeof document !== "undefined" && document.body) {
    const textarea = document.createElement("textarea");
    textarea.value = code;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    try {
      textarea.select();
      const copied = document.execCommand("copy");
      if (copied) return code;
    } finally {
      document.body.removeChild(textarea);
    }
  }
  throw new Error("Clipboard write is unavailable");
}
