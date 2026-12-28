/**
 * Granular animation preferences domain model, validation, DOM attribute
 * synchronization, and persistence helpers.
 *
 * Keeps global `animationsEnabled` (`html.no-animations`) as the master kill-switch
 * while allowing users to choose variations (`off` + presets) for multi-style
 * animations and toggle single-style animations individually.
 */

import { dispatchSettingsChanged } from "../theme/events";

export type TabAnimationStyle = "off" | "slide" | "gooey" | "rubber";
export type SurfaceAnimationStyle = "off" | "slide" | "fade";
export type EmptyScreenAnimationStyle = "off" | "full" | "grid" | "logo";

export type AnimationToggleKey =
  | "hoverRail"
  | "iconMorph"
  | "rollingDigits"
  | "volumeRibbon"
  | "seekRuler"
  | "timelinePulse"
  | "screenshotFlight"
  | "hudToast"
  | "liquidProgress"
  | "dataCharts";

export type AnimationFeatureKey =
  | AnimationToggleKey
  | "tabs"
  | "surfaces"
  | "emptyScreen";

export interface AnimationPreferences {
  tabStyle: TabAnimationStyle;
  surfaceStyle: SurfaceAnimationStyle;
  emptyScreenStyle: EmptyScreenAnimationStyle;
  hoverRail: boolean;
  iconMorph: boolean;
  rollingDigits: boolean;
  volumeRibbon: boolean;
  seekRuler: boolean;
  timelinePulse: boolean;
  screenshotFlight: boolean;
  hudToast: boolean;
  liquidProgress: boolean;
  dataCharts: boolean;
}

/** Rust / JSON snake_case representation stored inside `config/settings.json`. */
export interface AnimationPreferencesDto {
  tab_style?: TabAnimationStyle;
  surface_style?: SurfaceAnimationStyle;
  empty_screen_style?: EmptyScreenAnimationStyle;
  hover_rail?: boolean;
  icon_morph?: boolean;
  rolling_digits?: boolean;
  volume_ribbon?: boolean;
  seek_ruler?: boolean;
  timeline_pulse?: boolean;
  screenshot_flight?: boolean;
  hud_toast?: boolean;
  liquid_progress?: boolean;
  data_charts?: boolean;
}

export const DEFAULT_TAB_ANIMATION_STYLE: TabAnimationStyle = "slide";
export const DEFAULT_SURFACE_ANIMATION_STYLE: SurfaceAnimationStyle = "slide";
export const DEFAULT_EMPTY_SCREEN_ANIMATION_STYLE: EmptyScreenAnimationStyle = "full";

export const DEFAULT_ANIMATION_PREFERENCES: Readonly<AnimationPreferences> = Object.freeze({
  tabStyle: DEFAULT_TAB_ANIMATION_STYLE,
  surfaceStyle: DEFAULT_SURFACE_ANIMATION_STYLE,
  emptyScreenStyle: DEFAULT_EMPTY_SCREEN_ANIMATION_STYLE,
  hoverRail: true,
  iconMorph: true,
  rollingDigits: true,
  volumeRibbon: true,
  seekRuler: true,
  timelinePulse: true,
  screenshotFlight: true,
  hudToast: true,
  liquidProgress: true,
  dataCharts: true,
});

export const ANIMATION_TOGGLE_KEYS: ReadonlyArray<AnimationToggleKey> = [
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
];

const PREFS_STORAGE_KEY = "l-mpv-animation-preferences";
const LEGACY_TAB_ANIM_KEY = "l-mpv-tab-animation-style";

export const ANIMATION_PREFERENCES_CHANGED_EVENT = "l-mpv-animation-preferences-changed";
export const TAB_ANIMATION_STYLE_CHANGED_EVENT = "l-mpv-tab-animation-style-changed";

const TOGGLE_DOM_ATTRIBUTES: Readonly<Record<AnimationToggleKey, string>> = {
  hoverRail: "data-anim-hover-rail",
  iconMorph: "data-anim-icons",
  rollingDigits: "data-anim-digits",
  volumeRibbon: "data-anim-volume",
  seekRuler: "data-anim-seek",
  timelinePulse: "data-anim-timeline-pulse",
  screenshotFlight: "data-anim-screenshot",
  hudToast: "data-anim-hud",
  liquidProgress: "data-anim-liquid-progress",
  dataCharts: "data-anim-charts",
};

/** Type guard matching supported tab switching animation styles. */
export function isTabAnimationStyle(value: unknown): value is TabAnimationStyle {
  return value === "off" || value === "slide" || value === "gooey" || value === "rubber";
}

/** Validates an arbitrary input as a supported tab switching animation style. */
export function normalizeTabAnimationStyle(value: unknown): TabAnimationStyle {
  return isTabAnimationStyle(value) ? value : DEFAULT_TAB_ANIMATION_STYLE;
}

/** Type guard matching supported window/menu/panel surface animation styles. */
export function isSurfaceAnimationStyle(value: unknown): value is SurfaceAnimationStyle {
  return value === "off" || value === "slide" || value === "fade";
}

/** Validates an arbitrary input as a supported surface animation style. */
export function normalizeSurfaceAnimationStyle(value: unknown): SurfaceAnimationStyle {
  return isSurfaceAnimationStyle(value) ? value : DEFAULT_SURFACE_ANIMATION_STYLE;
}

/** Type guard matching supported idle splash screen animation styles. */
export function isEmptyScreenAnimationStyle(value: unknown): value is EmptyScreenAnimationStyle {
  return value === "off" || value === "full" || value === "grid" || value === "logo";
}

/** Validates an arbitrary input as a supported idle splash screen animation style. */
export function normalizeEmptyScreenAnimationStyle(value: unknown): EmptyScreenAnimationStyle {
  return isEmptyScreenAnimationStyle(value) ? value : DEFAULT_EMPTY_SCREEN_ANIMATION_STYLE;
}

/** Normalizes any untrusted partial object into a complete valid `AnimationPreferences` snapshot. */
export function normalizeAnimationPreferences(
  raw: unknown,
  legacyTabStyle?: unknown,
): AnimationPreferences {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const boolOrTrue = (key: AnimationToggleKey): boolean =>
    typeof src[key] === "boolean" ? (src[key] as boolean) : DEFAULT_ANIMATION_PREFERENCES[key];

  const fallbackTab = isTabAnimationStyle(legacyTabStyle)
    ? legacyTabStyle
    : DEFAULT_TAB_ANIMATION_STYLE;

  return {
    tabStyle: isTabAnimationStyle(src.tabStyle) ? src.tabStyle : fallbackTab,
    surfaceStyle: normalizeSurfaceAnimationStyle(src.surfaceStyle),
    emptyScreenStyle: normalizeEmptyScreenAnimationStyle(src.emptyScreenStyle),
    hoverRail: boolOrTrue("hoverRail"),
    iconMorph: boolOrTrue("iconMorph"),
    rollingDigits: boolOrTrue("rollingDigits"),
    volumeRibbon: boolOrTrue("volumeRibbon"),
    seekRuler: boolOrTrue("seekRuler"),
    timelinePulse: boolOrTrue("timelinePulse"),
    screenshotFlight: boolOrTrue("screenshotFlight"),
    hudToast: boolOrTrue("hudToast"),
    liquidProgress: boolOrTrue("liquidProgress"),
    dataCharts: boolOrTrue("dataCharts"),
  };
}

/** Checks equality across all fields of two `AnimationPreferences` snapshots. */
export function areAnimationPreferencesEqual(
  a: AnimationPreferences,
  b: AnimationPreferences,
): boolean {
  return (
    a.tabStyle === b.tabStyle &&
    a.surfaceStyle === b.surfaceStyle &&
    a.emptyScreenStyle === b.emptyScreenStyle &&
    ANIMATION_TOGGLE_KEYS.every((key) => a[key] === b[key])
  );
}

/** Converts camelCase preferences into snake_case DTO for `config/settings.json`. */
export function toAnimationPreferencesDto(prefs: AnimationPreferences): AnimationPreferencesDto {
  return {
    tab_style: prefs.tabStyle,
    surface_style: prefs.surfaceStyle,
    empty_screen_style: prefs.emptyScreenStyle,
    hover_rail: prefs.hoverRail,
    icon_morph: prefs.iconMorph,
    rolling_digits: prefs.rollingDigits,
    volume_ribbon: prefs.volumeRibbon,
    seek_ruler: prefs.seekRuler,
    timeline_pulse: prefs.timelinePulse,
    screenshot_flight: prefs.screenshotFlight,
    hud_toast: prefs.hudToast,
    liquid_progress: prefs.liquidProgress,
    data_charts: prefs.dataCharts,
  };
}

/** Merges a snake_case DTO from `config/settings.json` with an optional legacy tab field. */
export function fromAnimationPreferencesDto(
  dto: AnimationPreferencesDto | null | undefined,
  legacyTabStyle?: unknown,
): Partial<AnimationPreferences> {
  const patch: Partial<AnimationPreferences> = {};
  if (isTabAnimationStyle(legacyTabStyle)) {
    patch.tabStyle = legacyTabStyle;
  }
  if (!dto || typeof dto !== "object") {
    return patch;
  }
  if (isTabAnimationStyle(dto.tab_style)) patch.tabStyle = dto.tab_style;
  if (isSurfaceAnimationStyle(dto.surface_style)) patch.surfaceStyle = dto.surface_style;
  if (isEmptyScreenAnimationStyle(dto.empty_screen_style)) {
    patch.emptyScreenStyle = dto.empty_screen_style;
  }
  if (typeof dto.hover_rail === "boolean") patch.hoverRail = dto.hover_rail;
  if (typeof dto.icon_morph === "boolean") patch.iconMorph = dto.icon_morph;
  if (typeof dto.rolling_digits === "boolean") patch.rollingDigits = dto.rolling_digits;
  if (typeof dto.volume_ribbon === "boolean") patch.volumeRibbon = dto.volume_ribbon;
  if (typeof dto.seek_ruler === "boolean") patch.seekRuler = dto.seek_ruler;
  if (typeof dto.timeline_pulse === "boolean") patch.timelinePulse = dto.timeline_pulse;
  if (typeof dto.screenshot_flight === "boolean") patch.screenshotFlight = dto.screenshot_flight;
  if (typeof dto.hud_toast === "boolean") patch.hudToast = dto.hud_toast;
  if (typeof dto.liquid_progress === "boolean") patch.liquidProgress = dto.liquid_progress;
  if (typeof dto.data_charts === "boolean") patch.dataCharts = dto.data_charts;
  return patch;
}

let cachedRawJson: string | null = null;
let cachedLegacyTab: string | null = null;
let cachedPreferences: Readonly<AnimationPreferences> = DEFAULT_ANIMATION_PREFERENCES;

/** Reads and memoizes the active `AnimationPreferences` snapshot from `localStorage`. */
export function getAnimationPreferences(): Readonly<AnimationPreferences> {
  try {
    const rawJson = localStorage.getItem(PREFS_STORAGE_KEY);
    const legacyTab = localStorage.getItem(LEGACY_TAB_ANIM_KEY);
    if (rawJson === cachedRawJson && legacyTab === cachedLegacyTab) {
      return cachedPreferences;
    }
    const parsed = rawJson ? (JSON.parse(rawJson) as unknown) : null;
    const normalized = Object.freeze(normalizeAnimationPreferences(parsed, legacyTab));
    cachedRawJson = rawJson;
    cachedLegacyTab = legacyTab;
    cachedPreferences = normalized;
    return normalized;
  } catch {
    return DEFAULT_ANIMATION_PREFERENCES;
  }
}

/** Raw JSON stamp string used by `settingsSync` to detect changes without reparsing. */
export function getAnimationPreferencesRawStamp(): string {
  try {
    const rawJson = localStorage.getItem(PREFS_STORAGE_KEY) ?? "";
    const legacyTab = localStorage.getItem(LEGACY_TAB_ANIM_KEY) ?? "";
    return `${rawJson}|${legacyTab}`;
  } catch {
    return "";
  }
}

/** Mirrors all active animation preference attributes onto `document.documentElement`. */
export function applyAnimationPreferencesToDom(
  prefs: Readonly<AnimationPreferences> = getAnimationPreferences(),
): void {
  try {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    root.setAttribute("data-tab-animation", normalizeTabAnimationStyle(prefs.tabStyle));
    root.setAttribute("data-anim-surfaces", normalizeSurfaceAnimationStyle(prefs.surfaceStyle));
    root.setAttribute(
      "data-anim-empty-screen",
      normalizeEmptyScreenAnimationStyle(prefs.emptyScreenStyle),
    );

    for (let i = 0; i < ANIMATION_TOGGLE_KEYS.length; i += 1) {
      const key = ANIMATION_TOGGLE_KEYS[i];
      const attr = TOGGLE_DOM_ATTRIBUTES[key];
      if (prefs[key]) {
        root.removeAttribute?.(attr);
      } else {
        root.setAttribute(attr, "off");
      }
    }
  } catch {
    /* ignore in headless test environments */
  }
}

/** Persists a partial update to `AnimationPreferences`, updates DOM attributes, and notifies listeners. */
export function updateAnimationPreferences(
  patch: Partial<AnimationPreferences>,
): Readonly<AnimationPreferences> {
  const prev = getAnimationPreferences();
  const next = Object.freeze(normalizeAnimationPreferences({ ...prev, ...patch }, patch.tabStyle ?? prev.tabStyle));
  const serialized = JSON.stringify(next);

  try {
    localStorage.setItem(PREFS_STORAGE_KEY, serialized);
    localStorage.setItem(LEGACY_TAB_ANIM_KEY, next.tabStyle);
    cachedRawJson = serialized;
    cachedLegacyTab = next.tabStyle;
    cachedPreferences = next;
  } catch {
    cachedPreferences = next;
  }

  applyAnimationPreferencesToDom(next);

  if (prev.tabStyle !== next.tabStyle || Object.prototype.hasOwnProperty.call(patch, "tabStyle")) {
    try {
      window.dispatchEvent(
        new CustomEvent(TAB_ANIMATION_STYLE_CHANGED_EVENT, { detail: next.tabStyle }),
      );
    } catch {
      /* ignore */
    }
  }

  if (!areAnimationPreferencesEqual(prev, next)) {
    try {
      window.dispatchEvent(
        new CustomEvent(ANIMATION_PREFERENCES_CHANGED_EVENT, { detail: next }),
      );
    } catch {
      /* ignore */
    }
    try {
      dispatchSettingsChanged();
    } catch {
      /* ignore */
    }
  }

  return next;
}

/** Resets all granular animation preferences (styles + individual toggles) back to defaults. */
export function resetAnimationPreferences(): Readonly<AnimationPreferences> {
  return updateAnimationPreferences({ ...DEFAULT_ANIMATION_PREFERENCES });
}

/** Resets only the 10 boolean individual toggles back to `true`, keeping style selections intact. */
export function resetAnimationToggles(): Readonly<AnimationPreferences> {
  const patch: Partial<AnimationPreferences> = {};
  for (let i = 0; i < ANIMATION_TOGGLE_KEYS.length; i += 1) {
    patch[ANIMATION_TOGGLE_KEYS[i]] = true;
  }
  return updateAnimationPreferences(patch);
}

/** Reads the saved tab switching animation style. */
export function getTabAnimationStyle(): TabAnimationStyle {
  return getAnimationPreferences().tabStyle;
}

/** Mirrors the active tab switching animation style onto `document.documentElement`. */
export function applyTabAnimationStyleToDom(
  style: TabAnimationStyle = getTabAnimationStyle(),
): void {
  try {
    document.documentElement.setAttribute("data-tab-animation", normalizeTabAnimationStyle(style));
  } catch {
    /* ignore */
  }
}

/** Persists the selected tab switching animation style and notifies listeners. */
export function setTabAnimationStyle(style: TabAnimationStyle): TabAnimationStyle {
  const normalized = normalizeTabAnimationStyle(style);
  updateAnimationPreferences({ tabStyle: normalized });
  return normalized;
}

/** Evaluates whether a specific animation subsystem is enabled inside `prefs`. */
export function isAnimationPreferenceEnabled(
  feature: AnimationFeatureKey,
  prefs: Readonly<AnimationPreferences> = getAnimationPreferences(),
): boolean {
  switch (feature) {
    case "tabs":
      return prefs.tabStyle !== "off";
    case "surfaces":
      return prefs.surfaceStyle !== "off";
    case "emptyScreen":
      return prefs.emptyScreenStyle !== "off";
    default:
      return Boolean(prefs[feature]);
  }
}
