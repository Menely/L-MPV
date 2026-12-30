import { colorAppearance, colorRgb, transformOklch } from "../colorMath";
import {
  GLASS_OPTICS_CHANGED_EVENT,
  INTERFACE_THEME_CHANGED_EVENT,
  SETTINGS_CHANGED_EVENT,
  dispatchSettingsChanged,
} from "../events";
import {
  PLAYER_THEMES,
  isPlayerThemeId,
  type PlayerThemeId,
} from "../palettes";

export type PlayerTheme = "lmpv" | "glass";
export type GlassTintId = "transparent" | PlayerThemeId;

/** Own-property type guard for Liquid Glass tint identifiers (`"transparent"` or a valid `PlayerThemeId`). */
export function isGlassTintId(value: unknown): value is GlassTintId {
  return value === "transparent" || isPlayerThemeId(value);
}

/** Normalizes arbitrary input into a valid `GlassTintId`. */
export function normalizeGlassTintId(
  value: unknown,
  fallback: GlassTintId = "transparent",
): GlassTintId {
  return isGlassTintId(value) ? value : fallback;
}

export interface GlassTintShaderParams {
  r: number;
  g: number;
  b: number;
  a: number;
  fallbackRgb: string;
}

const THEME_KEY = "l-mpv-player-interface-theme";
const LAYOUT_KEY = "l-mpv-liquid-glass-layout";
const BLUR_KEY = "l-mpv-liquid-glass-blur";
const REFRACTION_KEY = "l-mpv-liquid-glass-refraction";
const DISPERSION_KEY = "l-mpv-liquid-glass-dispersion";
const TINT_KEY = "l-mpv-liquid-glass-tint";

export const DEFAULT_GLASS_BLUR = 90;
/** Default refraction level (1.0x in shader, matching the Portable-L-MPV reference). */
export const DEFAULT_GLASS_REFRACTION = 5;
export const MAX_GLASS_REFRACTION = 10;
/** Default chromatic dispersion level (1.0x in shader). */
export const DEFAULT_GLASS_DISPERSION = 5;
export const MAX_GLASS_DISPERSION = 10;
export const DEFAULT_GLASS_TINT: GlassTintId = "transparent";

export function getGlassBlur(): number {
  const saved = localStorage.getItem(BLUR_KEY);
  if (saved === null || !Number.isFinite(Number(saved))) return DEFAULT_GLASS_BLUR;
  return Math.min(100, Math.max(0, Math.round(Number(saved))));
}

export function saveGlassBlur(value: number) {
  if (!Number.isFinite(value)) return;
  const next = Math.min(100, Math.max(0, Math.round(value)));
  localStorage.setItem(BLUR_KEY, String(next));
  window.dispatchEvent(
    new CustomEvent(GLASS_OPTICS_CHANGED_EVENT, { detail: { blur: next } }),
  );
  dispatchSettingsChanged();
}

/** Returns the current Liquid Glass refraction level (0..10, defaults to 5). */
export function getGlassRefraction(): number {
  const saved = localStorage.getItem(REFRACTION_KEY);
  if (saved === null || !Number.isFinite(Number(saved))) return DEFAULT_GLASS_REFRACTION;
  return Math.min(MAX_GLASS_REFRACTION, Math.max(0, Math.round(Number(saved))));
}

/** Saves the Liquid Glass refraction level (0..10) and notifies the shader pipeline. */
export function saveGlassRefraction(value: number) {
  if (!Number.isFinite(value)) return;
  const next = Math.min(MAX_GLASS_REFRACTION, Math.max(0, Math.round(value)));
  localStorage.setItem(REFRACTION_KEY, String(next));
  window.dispatchEvent(
    new CustomEvent(GLASS_OPTICS_CHANGED_EVENT, { detail: { refraction: next } }),
  );
  dispatchSettingsChanged();
}

/** Returns the current Liquid Glass chromatic dispersion level (0..10, defaults to 5). */
export function getGlassDispersion(): number {
  const saved = localStorage.getItem(DISPERSION_KEY);
  if (saved === null || !Number.isFinite(Number(saved))) return DEFAULT_GLASS_DISPERSION;
  return Math.min(MAX_GLASS_DISPERSION, Math.max(0, Math.round(Number(saved))));
}

/** Saves the Liquid Glass chromatic dispersion level (0..10) and notifies the shader pipeline. */
export function saveGlassDispersion(value: number) {
  if (!Number.isFinite(value)) return;
  const next = Math.min(MAX_GLASS_DISPERSION, Math.max(0, Math.round(value)));
  localStorage.setItem(DISPERSION_KEY, String(next));
  window.dispatchEvent(
    new CustomEvent(GLASS_OPTICS_CHANGED_EVENT, { detail: { dispersion: next } }),
  );
  dispatchSettingsChanged();
}

export function getPlayerTheme(): PlayerTheme {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "glass" || saved === "lmpv") return saved;
    // Early Liquid Glass builds used the palette key for the interface mode.
    if (localStorage.getItem("l-mpv-player-theme") === "glass") {
      localStorage.setItem(THEME_KEY, "glass");
      return "glass";
    }
  } catch {
    return "lmpv";
  }
  return "lmpv";
}

export function setPlayerTheme(theme: PlayerTheme): PlayerTheme {
  const normalized: PlayerTheme = theme === "glass" ? "glass" : "lmpv";
  try {
    localStorage.setItem(THEME_KEY, normalized);
  } catch {
    return getPlayerTheme();
  }
  window.dispatchEvent(
    new CustomEvent(INTERFACE_THEME_CHANGED_EVENT, { detail: normalized }),
  );
  dispatchSettingsChanged();
  return normalized;
}

export function subscribePlayerTheme(callback: () => void) {
  window.addEventListener(SETTINGS_CHANGED_EVENT, callback);
  window.addEventListener(INTERFACE_THEME_CHANGED_EVENT, callback);
  return () => {
    window.removeEventListener(SETTINGS_CHANGED_EVENT, callback);
    window.removeEventListener(INTERFACE_THEME_CHANGED_EVENT, callback);
  };
}

export function readGlassLayout() {
  return localStorage.getItem(LAYOUT_KEY);
}

export function writeGlassLayout(layout: string) {
  localStorage.setItem(LAYOUT_KEY, layout);
}

export function getGlassTint(): GlassTintId {
  try {
    const saved = localStorage.getItem(TINT_KEY);
    if (isGlassTintId(saved)) return saved;
  } catch {
    return DEFAULT_GLASS_TINT;
  }
  return DEFAULT_GLASS_TINT;
}

export function saveGlassTint(tint: GlassTintId): GlassTintId {
  const valid = normalizeGlassTintId(tint, DEFAULT_GLASS_TINT);
  try {
    localStorage.setItem(TINT_KEY, valid);
  } catch {
    return getGlassTint();
  }
  window.dispatchEvent(new CustomEvent("l-mpv-glass-tint-changed", { detail: valid }));
  dispatchSettingsChanged();
  return valid;
}

export function getGlassTintShaderParams(tint: GlassTintId = getGlassTint()): GlassTintShaderParams {
  if (!isPlayerThemeId(tint)) {
    return { r: 0, g: 0, b: 0, a: 0, fallbackRgb: "20, 22, 28" };
  }
  const theme = PLAYER_THEMES[tint];
  if (tint === "oled") {
    return { r: 0.03, g: 0.03, b: 0.045, a: 0.68, fallbackRgb: theme.tokens.bgGlassRgb };
  }
  const appearance = colorAppearance(theme.dotColor);
  const isNeutral = appearance.chroma < 0.028;
  const crystalHex = isNeutral
    ? transformOklch(theme.dotColor, 0.30, 1.15)
    : transformOklch(
        theme.dotColor,
        0.54,
        Math.min(1.52, Math.max(1.20, 0.105 / Math.max(appearance.chroma, 0.032))),
      );
  const [r, g, b] = colorRgb(crystalHex);
  return {
    r: Number((r / 255).toFixed(3)),
    g: Number((g / 255).toFixed(3)),
    b: Number((b / 255).toFixed(3)),
    a: isNeutral ? 0.42 : 0.50,
    fallbackRgb: theme.tokens.bgGlassRgb,
  };
}
