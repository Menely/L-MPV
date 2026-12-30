/**
 * Appearance and UI parameter management module for L-MPV.
 *
 * Provides functions and tokens for configuring border radius,
 * UI scale, and UI opacity.
 */

import { dispatchSettingsChanged } from "./events";

// ─── UI Border Radius ───────────────────────────────────────────────────────

export type UiRadiusLevel = "none" | "minimal" | "default" | "smooth" | "pill" | "custom";

export interface UiRadiusTokens {
  xs: string;
  sm: string;
  md: string;
  lg: string;
  xl: string;
  pill: string;
  controls: string;
}

export interface UiRadiusPreset {
  id: Exclude<UiRadiusLevel, "custom">;
  label: string;
  badge: string;
  desc: string;
  controlsRadius: number;
  tokens: UiRadiusTokens;
}

/**
 * Compute harmonious CSS border-radius token proportions from the control bar radius.
 */
export function calculateRadiusTokens(controlsRadius: number): UiRadiusTokens {
  const r = Math.max(0, Math.min(48, Math.round(controlsRadius)));
  if (r === 0) {
    return { xs: "0px", sm: "0px", md: "0px", lg: "0px", xl: "0px", pill: "0px", controls: "0px" };
  }
  return {
    xs: `${Math.max(1, Math.round(r * 0.25))}px`,
    sm: `${Math.max(2, Math.round(r * 0.38))}px`,
    md: `${Math.max(4, Math.round(r * 0.62))}px`,
    lg: `${Math.max(6, Math.round(r * 0.88))}px`,
    xl: `${Math.max(8, Math.round(r * 1.25))}px`,
    pill: r >= 26 ? "9999px" : `${Math.max(12, r * 2)}px`,
    controls: `${r}px`,
  };
}

/**
 * Design-token border-radius presets for each level.
 */
export const UI_RADIUS_PRESETS: Record<Exclude<UiRadiusLevel, "custom">, UiRadiusPreset> = {
  none: {
    id: "none",
    label: "Прямоугольный",
    badge: "0 px",
    desc: "Строгие прямые углы в духе классических медиаплееров",
    controlsRadius: 0,
    tokens: calculateRadiusTokens(0),
  },
  minimal: {
    id: "minimal",
    label: "Минимальный",
    badge: "8 px",
    desc: "Сдержанные строгие скругления элементов и окон",
    controlsRadius: 8,
    tokens: calculateRadiusTokens(8),
  },
  default: {
    id: "default",
    label: "Стандартный",
    badge: "16 px (Стандарт)",
    desc: "Фирменный сбалансированный стиль L-MPV по умолчанию",
    controlsRadius: 16,
    tokens: calculateRadiusTokens(16),
  },
  smooth: {
    id: "smooth",
    label: "Мягкий",
    badge: "22 px",
    desc: "Выразительные плавные грани панелей, кнопок и окон",
    controlsRadius: 22,
    tokens: calculateRadiusTokens(22),
  },
  pill: {
    id: "pill",
    label: "Капсульный",
    badge: "30 px",
    desc: "Максимально округлые овальные формы и капсулы",
    controlsRadius: 30,
    tokens: calculateRadiusTokens(30),
  },
};

export const UI_RADIUS_STORAGE_KEY = "l-mpv-ui-radius";
export const UI_RADIUS_VALUE_STORAGE_KEY = "l-mpv-ui-radius-value";

function isPresetRadiusLevel(
  value: unknown,
): value is Exclude<UiRadiusLevel, "custom"> {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(UI_RADIUS_PRESETS, value)
  );
}

const appliedRadiusStamps = new WeakMap<object, string>();
const appliedScaleStamps = new WeakMap<object, string>();
const appliedOpacityStamps = new WeakMap<object, number>();
const appliedFontStamps = new WeakMap<object, string>();

/** Returns whether the active DOM root already has the given radius configuration applied. */
export function isUiRadiusApplied(level: UiRadiusLevel, value: number): boolean {
  if (typeof document === "undefined" || !document.documentElement) return false;
  return appliedRadiusStamps.get(document.documentElement) === `${level}:${value}`;
}

/** Returns whether the active DOM root already has the given scale configuration applied. */
export function isUiScaleApplied(mode: UiScaleMode, value: number): boolean {
  if (typeof document === "undefined" || !document.documentElement) return false;
  return appliedScaleStamps.get(document.documentElement) === `${mode}:${value.toFixed(2)}`;
}

/** Returns whether the active DOM root already has the given UI opacity applied. */
export function isUiOpacityApplied(opacity: number): boolean {
  if (typeof document === "undefined" || !document.documentElement) return false;
  const clamped = Math.max(0.1, Math.min(1.0, Number(opacity.toFixed(2))));
  return appliedOpacityStamps.get(document.documentElement) === clamped;
}

/** Returns whether the active DOM root already has the given UI font applied. */
export function isUiFontApplied(fontId: UiFontId): boolean {
  if (typeof document === "undefined" || !document.documentElement) return false;
  const family = fontId.startsWith("custom:")
    ? localStorage.getItem(UI_FONT_FAMILY_STORAGE_KEY) ?? ""
    : "";
  return appliedFontStamps.get(document.documentElement) === `${fontId}|${family}`;
}

/**
 * Get the currently saved border-radius level and numeric value.
 */
export function getSavedUiRadius(): { level: UiRadiusLevel; value: number } {
  try {
    const saved = localStorage.getItem(UI_RADIUS_STORAGE_KEY) as UiRadiusLevel | null;
    const rawVal = localStorage.getItem(UI_RADIUS_VALUE_STORAGE_KEY);

    if (saved && (isPresetRadiusLevel(saved) || saved === "custom")) {
      let value: number;
      if (rawVal !== null) {
        const parsed = parseInt(rawVal, 10);
        value = Number.isFinite(parsed) && parsed >= 0 && parsed <= 48 ? parsed : 16;
      } else {
        value = isPresetRadiusLevel(saved)
          ? UI_RADIUS_PRESETS[saved].controlsRadius
          : 16;
      }
      return { level: saved, value };
    }
  } catch (e) {
    console.error("Ошибка загрузки скругления UI из localStorage:", e);
  }
  return { level: "default", value: 16 };
}

/**
 * Apply the border-radius level to the root application document.
 */
export function applyUiRadius(level: UiRadiusLevel, customValue?: number): void {
  const root = document.documentElement;
  const isCustom = level === "custom";
  const val = typeof customValue === "number" && Number.isFinite(customValue) ? customValue : 16;
  const resolvedLevel: UiRadiusLevel = isCustom
    ? "custom"
    : isPresetRadiusLevel(level)
    ? level
    : "default";
  const tokens = isCustom
    ? calculateRadiusTokens(val)
    : UI_RADIUS_PRESETS[resolvedLevel as Exclude<UiRadiusLevel, "custom">].tokens;

  root.setAttribute("data-ui-radius", resolvedLevel);
  root.style.setProperty("--radius-xs", tokens.xs);
  root.style.setProperty("--radius-sm", tokens.sm);
  root.style.setProperty("--radius-md", tokens.md);
  root.style.setProperty("--radius-lg", tokens.lg);
  root.style.setProperty("--radius-xl", tokens.xl);
  root.style.setProperty("--radius-pill", tokens.pill);
  root.style.setProperty("--radius-controls", tokens.controls);
  appliedRadiusStamps.set(root, `${resolvedLevel}:${val}`);
}

/**
 * Save and immediately apply the border-radius level.
 */
export function saveUiRadius(level: UiRadiusLevel, customValue?: number): void {
  const resolvedLevel: UiRadiusLevel =
    level === "custom" || isPresetRadiusLevel(level) ? level : "default";
  const value =
    typeof customValue === "number" && Number.isFinite(customValue)
      ? customValue
      : (isPresetRadiusLevel(resolvedLevel)
          ? UI_RADIUS_PRESETS[resolvedLevel].controlsRadius
          : 16);

  try {
    localStorage.setItem(UI_RADIUS_STORAGE_KEY, resolvedLevel);
    localStorage.setItem(UI_RADIUS_VALUE_STORAGE_KEY, value.toString());
  } catch (e) {
    console.error("Ошибка сохранения скругления UI в localStorage:", e);
  }
  applyUiRadius(resolvedLevel, value);
  window.dispatchEvent(
    new CustomEvent("l-mpv-ui-radius-changed", { detail: { level: resolvedLevel, value } })
  );
  dispatchSettingsChanged();
}

// ─── UI Scale ───────────────────────────────────────────────────────────────

export type UiScaleMode =
  | "auto"
  | "compact"
  | "standard"
  | "medium"
  | "large"
  | "maximum"
  | "custom";

export interface UiScalePreset {
  id: UiScaleMode;
  label: string;
  badge: string;
  desc: string;
  value: number | null; // null means adaptive auto-scaling
}

export const UI_SCALE_PRESETS: UiScalePreset[] = [
  {
    id: "auto",
    label: "Авто (Адаптивно)",
    badge: "Авто (Стандарт)",
    desc: "Автоматический подбор масштаба под разрешение экрана (1.0 – 1.5x)",
    value: null,
  },
  {
    id: "compact",
    label: "Компактный",
    badge: "85%",
    desc: "Экономия пространства, максимум полезной площади видео",
    value: 0.85,
  },
  {
    id: "standard",
    label: "Стандартный",
    badge: "100%",
    desc: "Классический исходный размер элементов интерфейса 1:1",
    value: 1.0,
  },
  {
    id: "medium",
    label: "Увеличенный",
    badge: "115%",
    desc: "Комфортный масштаб для мониторов 1080p и 1440p",
    value: 1.15,
  },
  {
    id: "large",
    label: "Крупный",
    badge: "130%",
    desc: "Крупные кнопки и легко читаемые надписи с расстояния",
    value: 1.3,
  },
  {
    id: "maximum",
    label: "Максимальный",
    badge: "150%",
    desc: "Оптимально для 4K экранов, телевизоров и диванного просмотра",
    value: 1.5,
  },
];

export const UI_SCALE_MODE_STORAGE_KEY = "l-mpv-ui-scale-mode";
export const UI_SCALE_VALUE_STORAGE_KEY = "l-mpv-ui-scale-value";

/**
 * Get current UI scaling settings.
 */
export function getSavedUiScale(): { mode: UiScaleMode; value: number } {
  try {
    const savedMode = (localStorage.getItem(UI_SCALE_MODE_STORAGE_KEY) as UiScaleMode) || "auto";
    const rawVal = localStorage.getItem(UI_SCALE_VALUE_STORAGE_KEY);
    const parsedVal = rawVal ? parseFloat(rawVal) : 1.0;
    const value = Number.isFinite(parsedVal) && parsedVal >= 0.7 && parsedVal <= 2.0 ? parsedVal : 1.0;
    return { mode: savedMode, value };
  } catch (e) {
    console.error("Ошибка загрузки масштаба UI из localStorage:", e);
  }
  return { mode: "auto", value: 1.0 };
}

/**
 * Apply scale to the root DOM element.
 */
export function applyUiScale(mode: UiScaleMode, customValue?: number): void {
  const root = document.documentElement;
  let effectiveVal = typeof customValue === "number" && Number.isFinite(customValue) ? customValue : 1.0;
  if (mode === "auto") {
    root.style.removeProperty("--ui-scale");
    root.setAttribute("data-ui-scale-mode", "auto");
  } else {
    let scale = customValue;
    if (typeof scale !== "number" || !Number.isFinite(scale)) {
      const foundPreset = UI_SCALE_PRESETS.find((p) => p.id === mode);
      scale = foundPreset && foundPreset.value !== null ? foundPreset.value : 1.0;
    }
    const clampedScale = Math.max(0.7, Math.min(2.0, Number(scale.toFixed(2))));
    effectiveVal = clampedScale;
    root.style.setProperty("--ui-scale", clampedScale.toString());
    root.setAttribute("data-ui-scale-mode", mode);
  }
  appliedScaleStamps.set(root, `${mode}:${effectiveVal.toFixed(2)}`);
}

/**
 * Save and immediately apply UI scale.
 */
export function saveUiScale(mode: UiScaleMode, value?: number): void {
  const scale =
    typeof value === "number" && Number.isFinite(value)
      ? value
      : (UI_SCALE_PRESETS.find((p) => p.id === mode)?.value ?? 1.0);

  try {
    localStorage.setItem(UI_SCALE_MODE_STORAGE_KEY, mode);
    localStorage.setItem(UI_SCALE_VALUE_STORAGE_KEY, scale.toFixed(2));
  } catch (e) {
    console.error("Ошибка сохранения масштаба UI в localStorage:", e);
  }
  applyUiScale(mode, scale);
  window.dispatchEvent(new CustomEvent("l-mpv-ui-scale-changed", { detail: { mode, value: scale } }));
  dispatchSettingsChanged();
}

/**
 * Get the active UI scale factor from the --ui-scale CSS variable.
 * Returns 1.0 if unset or outside a browser environment.
 */
export function getActiveUiScale(): number {
  if (typeof window === "undefined" || typeof document === "undefined") return 1.0;
  const zoomStr = getComputedStyle(document.documentElement)
    .getPropertyValue("--ui-scale")
    .trim();
  const zoom = zoomStr ? parseFloat(zoomStr) : 1.0;
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1.0;
}

// ─── UI Opacity ─────────────────────────────────────────────────────────────

export const UI_OPACITY_STORAGE_KEY = "l-mpv-ui-opacity";
export const DEFAULT_UI_OPACITY = 0.88;

/**
 * Get the saved UI opacity value (defaults to 0.88).
 */
export function getSavedUiOpacity(): number {
  try {
    const raw = localStorage.getItem(UI_OPACITY_STORAGE_KEY);
    if (raw) {
      const parsed = parseFloat(raw);
      if (Number.isFinite(parsed) && parsed >= 0.1 && parsed <= 1.0) {
        return parsed;
      }
    }
  } catch (e) {
    console.error("Ошибка загрузки прозрачности UI из localStorage:", e);
  }
  return DEFAULT_UI_OPACITY;
}

/**
 * Apply the UI opacity value to the --ui-opacity CSS variable.
 * Also adaptively scales shadow density (--shadow-alpha) to prevent
 * dark shadows from bleeding through translucent surfaces.
 */
export function applyUiOpacity(opacity: number): void {
  const clamped = Math.max(0.1, Math.min(1.0, Number(opacity.toFixed(2))));
  const root = document.documentElement;
  root.style.setProperty("--ui-opacity", clamped.toString());

  // Update inline backgrounds with the new opacity for the active player theme
  const computed = getComputedStyle(root);
  const themeGlassRgb = (root.style.getPropertyValue("--bg-glass-rgb") || computed.getPropertyValue("--bg-glass-rgb")).trim() || "18, 22, 32";
  const themePillRgb = (root.style.getPropertyValue("--bg-pill-rgb") || computed.getPropertyValue("--bg-pill-rgb")).trim() || "14, 18, 26";
  root.style.setProperty("--bg-pill", `rgba(${themePillRgb}, ${clamped})`);
  root.style.setProperty("--bg-glass", `rgba(${themeGlassRgb}, ${clamped})`);
  const elevatedRgb = (root.style.getPropertyValue("--bg-elevated-rgb") || computed.getPropertyValue("--bg-elevated-rgb")).trim() || themeGlassRgb;
  root.style.setProperty("--bg-elevated", `rgba(${elevatedRgb}, ${clamped})`);

  // Scale shadow alpha proportionally to UI opacity:
  // At ui-opacity = 1.0 -> soft natural shadow (0.35 / 0.18)
  // At ui-opacity = 0.5 -> delicate muted shadow (0.18 / 0.09)
  // At ui-opacity = 0.1 -> ultra-airy shadow (0.04 / 0.02)
  const shadowAlpha = (clamped * 0.35).toFixed(2);
  const shadowAmbientAlpha = (clamped * 0.18).toFixed(2);
  root.style.setProperty("--shadow-alpha", shadowAlpha);
  root.style.setProperty("--shadow-ambient-alpha", shadowAmbientAlpha);
  appliedOpacityStamps.set(root, clamped);
}

/**
 * Save and immediately apply UI opacity.
 */
export function saveUiOpacity(opacity: number): void {
  const clamped = Math.max(0.1, Math.min(1.0, Number(opacity.toFixed(2))));
  try {
    localStorage.setItem(UI_OPACITY_STORAGE_KEY, clamped.toString());
  } catch (e) {
    console.error("Ошибка сохранения прозрачности UI в localStorage:", e);
  }
  applyUiOpacity(clamped);
  window.dispatchEvent(new CustomEvent("l-mpv-ui-opacity-changed", { detail: clamped }));
  dispatchSettingsChanged();
}




// ─── UI Font ecosystem ──────────────────────────────────────────────────────

import { invoke } from "@tauri-apps/api/core";

export type BuiltinFontId = "inter" | "system" | "outfit" | "jakarta" | "manrope" | "mono";
export type UiFontId = BuiltinFontId | string;

export interface UiFontPreset {
  id: BuiltinFontId;
  label: string;
  desc: string;
  fontFamilyVar: string;
}

export interface CustomFontItem {
  id: string;
  name: string;
  family: string;
  file_name: string;
  format: string;
  is_builtin: boolean;
}

export const UI_FONT_PRESETS: UiFontPreset[] = [
  {
    id: "inter",
    label: "Inter",
    desc: "Строгий эталон читаемости и нейтральности для любых интерфейсов",
    fontFamilyVar: "var(--font-inter)",
  },
  {
    id: "system",
    label: "Системный",
    desc: "Нативный системный шрифт интерфейса (Segoe UI / San Francisco)",
    fontFamilyVar: "var(--font-system)",
  },
  {
    id: "outfit",
    label: "Outfit",
    desc: "Футуристичный, технологичный и геометрический стиль",
    fontFamilyVar: "var(--font-outfit)",
  },
  {
    id: "jakarta",
    label: "Plus Jakarta Sans",
    desc: "Утончённый, плавный и мягкий нео-гротеск европейского стиля",
    fontFamilyVar: "var(--font-jakarta)",
  },
  {
    id: "manrope",
    label: "Manrope",
    desc: "Сбалансированный современный полугеометрический гротеск",
    fontFamilyVar: "var(--font-manrope)",
  },
  {
    id: "mono",
    label: "JetBrains Mono",
    desc: "Прецизионный моноширинный шрифт для точных цифровых данных",
    fontFamilyVar: "var(--font-mono)",
  },
];

export const UI_FONT_STORAGE_KEY = "l-mpv-ui-font";
export const UI_FONT_FAMILY_STORAGE_KEY = "l-mpv-ui-font-family";

/** Cache of font families already loaded and registered in the DOM. */
const registeredFamilies = new Set<string>();
const pendingFontLoads = new Map<string, Promise<boolean>>();

/**
 * Dynamically registers a custom font in the browser via the W3C FontFace API.
 */
export async function registerCustomFont(font: {
  family: string;
  file_name: string;
  format: string;
}): Promise<boolean> {
  if (typeof document === "undefined" || !("fonts" in document)) {
    return false;
  }
  if (registeredFamilies.has(font.family)) {
    return true;
  }
  const pending = pendingFontLoads.get(font.family);
  if (pending) return pending;

  const request = (async () => {
    try {
      const base64Data = await invoke<string>("load_font_data", { fileName: font.file_name });
      const mime =
        font.format === "opentype"
          ? "font/otf"
          : font.format === "woff2"
          ? "font/woff2"
          : font.format === "woff"
          ? "font/woff"
          : "font/ttf";
      const fontFace = new FontFace(
        font.family,
        `url(data:${mime};charset=utf-8;base64,${base64Data})`
      );
      const loadedFace = await fontFace.load();
      document.fonts.add(loadedFace);
      registeredFamilies.add(font.family);
      return true;
    } catch (err) {
      console.error(`[Fonts] Ошибка динамической загрузки шрифта ${font.family}:`, err);
      return false;
    }
  })().finally(() => {
    pendingFontLoads.delete(font.family);
  });

  pendingFontLoads.set(font.family, request);
  return request;
}

/**
 * Registers the selected font file independently of applying its CSS family.
 */
export async function initActiveCustomFont(savedFont = getSavedUiFont()): Promise<void> {
  if (!savedFont.startsWith("custom:")) {
    return;
  }
  const fileName = savedFont.slice("custom:".length);
  const ext = fileName.split(".").pop()?.toLowerCase() || "ttf";
  const format =
    ext === "otf"
      ? "opentype"
      : ext === "woff2"
      ? "woff2"
      : ext === "woff"
      ? "woff"
      : "truetype";
  const family =
    localStorage.getItem(UI_FONT_FAMILY_STORAGE_KEY) ||
    `LMPV_Custom_${fileName.replace(/\.[^/.]+$/, "").replace(/[\s-]/g, "_")}`;

  await registerCustomFont({ family, file_name: fileName, format });
}

/**
 * Get the saved UI font identifier.
 */
export function getSavedUiFont(): UiFontId {
  try {
    const raw = localStorage.getItem(UI_FONT_STORAGE_KEY);
    if (raw) {
      if (UI_FONT_PRESETS.some((f) => f.id === raw) || raw.startsWith("custom:")) {
        return raw;
      }
    }
  } catch (e) {
    console.error("Ошибка загрузки шрифта UI из localStorage:", e);
  }
  return "inter";
}

/**
 * Apply the selected font to the --active-font CSS variable on :root.
 */
export function applyUiFont(fontId: UiFontId, customFamily?: string): void {
  const root = document.documentElement;
  const preset = UI_FONT_PRESETS.find((f) => f.id === fontId);
  if (preset) {
    root.style.setProperty("--active-font", preset.fontFamilyVar);
    root.setAttribute("data-ui-font", fontId);
    appliedFontStamps.set(root, `${fontId}|`);
    return;
  }

  if (fontId.startsWith("custom:")) {
    const storedFamily = customFamily || localStorage.getItem(UI_FONT_FAMILY_STORAGE_KEY) || "";
    const family =
      storedFamily ||
      `LMPV_Custom_${fontId.replace(/^custom:/, "").replace(/\.[^/.]+$/, "").replace(/[\s-]/g, "_")}`;

    root.style.setProperty("--active-font", `'${family}', sans-serif`);
    root.setAttribute("data-ui-font", "custom");
    appliedFontStamps.set(root, `${fontId}|${storedFamily}`);
    return;
  }

  // Fallback to Inter by default
  root.style.setProperty("--active-font", "var(--font-inter)");
  root.setAttribute("data-ui-font", "inter");
  appliedFontStamps.set(root, "inter|");
}

/**
 * Save and immediately apply the UI font.
 */
export function saveUiFont(fontId: UiFontId, customFamily?: string): void {
  try {
    const prevFont = localStorage.getItem(UI_FONT_STORAGE_KEY);
    localStorage.setItem(UI_FONT_STORAGE_KEY, fontId);
    if (customFamily) {
      localStorage.setItem(UI_FONT_FAMILY_STORAGE_KEY, customFamily);
    } else if (UI_FONT_PRESETS.some((f) => f.id === fontId) || prevFont !== fontId) {
      localStorage.removeItem(UI_FONT_FAMILY_STORAGE_KEY);
    }
  } catch (e) {
    console.error("Ошибка сохранения шрифта UI в localStorage:", e);
  }
  applyUiFont(fontId, customFamily);
  window.dispatchEvent(new CustomEvent("l-mpv-ui-font-changed", { detail: fontId }));
  dispatchSettingsChanged();
}


// ─── Settings Window Style (Settings Style) ────────────────────────────────

export type UiSettingsStyle = "modal" | "sidebar";
const UI_SETTINGS_STYLE_KEY = "l-mpv-ui-settings-style";

export function getSavedUiSettingsStyle(): UiSettingsStyle {
  try {
    const val = localStorage.getItem(UI_SETTINGS_STYLE_KEY);
    if (val === "modal" || val === "sidebar") {
      return val;
    }
  } catch (e) {
    console.error("Ошибка чтения стиля окна настроек из localStorage:", e);
  }
  return "modal"; // Default value
}

export function saveUiSettingsStyle(style: UiSettingsStyle): void {
  try {
    localStorage.setItem(UI_SETTINGS_STYLE_KEY, style);
  } catch (e) {
    console.error("Ошибка сохранения стиля окна настроек в localStorage:", e);
  }
  window.dispatchEvent(new CustomEvent("l-mpv-ui-settings-style-changed", { detail: style }));
  dispatchSettingsChanged();
}
