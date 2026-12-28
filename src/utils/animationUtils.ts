/**
 * Centralized animation timing controller for L-MPV.
 *
 * CSS variables in `variables.css` are the baseline, and the constants below
 * are their JS mirror. Keep in sync when updating timings.
 *
 * Kinetic model (5 levels):
 *   instant -> fast -> pop -> panel -> modal
 * Exit rule: exit ≈ 70% of entry (frees the screen faster).
 */

import { dispatchSettingsChanged } from "../theme/events";
import {
  ANIMATION_PREFERENCES_CHANGED_EVENT,
  ANIMATION_TOGGLE_KEYS,
  DEFAULT_ANIMATION_PREFERENCES,
  DEFAULT_EMPTY_SCREEN_ANIMATION_STYLE,
  DEFAULT_SURFACE_ANIMATION_STYLE,
  DEFAULT_TAB_ANIMATION_STYLE,
  TAB_ANIMATION_STYLE_CHANGED_EVENT,
  applyAnimationPreferencesToDom,
  applyTabAnimationStyleToDom,
  areAnimationPreferencesEqual,
  fromAnimationPreferencesDto,
  getAnimationPreferences,
  getAnimationPreferencesRawStamp,
  getTabAnimationStyle,
  isAnimationPreferenceEnabled,
  isEmptyScreenAnimationStyle,
  isSurfaceAnimationStyle,
  isTabAnimationStyle,
  normalizeAnimationPreferences,
  normalizeEmptyScreenAnimationStyle,
  normalizeSurfaceAnimationStyle,
  normalizeTabAnimationStyle,
  resetAnimationPreferences,
  resetAnimationToggles,
  setTabAnimationStyle,
  toAnimationPreferencesDto,
  updateAnimationPreferences,
  type AnimationFeatureKey,
  type AnimationPreferences,
  type AnimationPreferencesDto,
  type AnimationToggleKey,
  type EmptyScreenAnimationStyle,
  type SurfaceAnimationStyle,
  type TabAnimationStyle,
} from "./animationPreferences";

export {
  ANIMATION_PREFERENCES_CHANGED_EVENT,
  ANIMATION_TOGGLE_KEYS,
  DEFAULT_ANIMATION_PREFERENCES,
  DEFAULT_EMPTY_SCREEN_ANIMATION_STYLE,
  DEFAULT_SURFACE_ANIMATION_STYLE,
  DEFAULT_TAB_ANIMATION_STYLE,
  TAB_ANIMATION_STYLE_CHANGED_EVENT,
  applyAnimationPreferencesToDom,
  applyTabAnimationStyleToDom,
  areAnimationPreferencesEqual,
  fromAnimationPreferencesDto,
  getAnimationPreferences,
  getAnimationPreferencesRawStamp,
  getTabAnimationStyle,
  isAnimationPreferenceEnabled,
  isEmptyScreenAnimationStyle,
  isSurfaceAnimationStyle,
  isTabAnimationStyle,
  normalizeAnimationPreferences,
  normalizeEmptyScreenAnimationStyle,
  normalizeSurfaceAnimationStyle,
  normalizeTabAnimationStyle,
  resetAnimationPreferences,
  resetAnimationToggles,
  setTabAnimationStyle,
  toAnimationPreferencesDto,
  updateAnimationPreferences,
  type AnimationFeatureKey,
  type AnimationPreferences,
  type AnimationPreferencesDto,
  type AnimationToggleKey,
  type EmptyScreenAnimationStyle,
  type SurfaceAnimationStyle,
  type TabAnimationStyle,
};

/* ─── Entry durations (ms) — mirrors CSS --t-* ───────── */
export const T_INSTANT_MS = 100;  // = --t-instant  (tactile feedback)
export const T_FAST_MS    = 160;  // = --t-fast     (hovers, tooltips)
export const T_POP_MS     = 220;  // = --t-pop      (popovers, menus)
export const T_PANEL_MS   = 280;  // = --t-panel    (playlist, drawer)
export const T_MODAL_MS   = 320;  // = --t-modal    (settings, MediaInfo)

/* ─── Exit durations (ms) — mirrors CSS --t-close-* ──── */
export const CLOSE_FAST_MS  = 120;  // = --t-close-fast  (hover states)
export const CLOSE_POP_MS   = 155;  // = --t-close-pop   (popovers, context menu)
export const CLOSE_PANEL_MS = 200;  // = --t-close-panel (playlist, side panels)
export const CLOSE_MODAL_MS = 230;  // = --t-close-modal (modal windows)

/** Buffer for frame skip / rAF jitter (added to CSS duration in setTimeout). */
export const CLOSE_BUFFER_MS = 40;

/* Backward compatibility: legacy exports -> aliases */
/** @deprecated Use CLOSE_POP_MS */
export const CLOSE_BASE_MS = CLOSE_POP_MS;
/** @deprecated Use CLOSE_POP_MS */
export const CLOSE_OSD_MS  = CLOSE_POP_MS;

export type CloseKind = "fast" | "pop" | "panel" | "modal" | "base" | "osd";

export function getCloseCssMs(kind: CloseKind): number {
  switch (kind) {
    case "fast":  return CLOSE_FAST_MS;
    case "pop":   return CLOSE_POP_MS;
    case "panel": return CLOSE_PANEL_MS;
    case "modal": return CLOSE_MODAL_MS;
    case "base":  return CLOSE_POP_MS;
    case "osd":   return CLOSE_OSD_MS;
    default:      return CLOSE_POP_MS;
  }
}

/** Full timeout for JS (CSS + buffer). Use everywhere instead of magic numbers. */
export function getCloseTimeoutMs(kind: CloseKind): number {
  return getCloseCssMs(kind) + CLOSE_BUFFER_MS;
}

const ANIM_KEY = "l-mpv-animations-enabled";

/** Are animations allowed globally? Respects manual toggle and system prefers-reduced-motion. */
export function isMotionAllowed(): boolean {
  try {
    if (typeof document !== "undefined") {
      if (document.documentElement.classList.contains("no-animations")) return false;
    }
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
    }
  } catch {
    /* ignore — assume motion is allowed */
  }
  return true;
}

/**
 * Checks whether both global motion (`isMotionAllowed()`) AND the specified
 * granular animation feature are enabled.
 */
export function isFeatureMotionAllowed(feature: AnimationFeatureKey): boolean {
  return isMotionAllowed() && isAnimationPreferenceEnabled(feature);
}

export function isAnimationsEnabled(): boolean {
  try {
    return localStorage.getItem(ANIM_KEY) !== "false";
  } catch {
    return true;
  }
}

/**
 * Single toggle point for global animations.
 * Syncs localStorage + class + data attribute + event.
 * Performs no IPC — persistence to settings.json happens via existing uiSettingsSync.
 */
export function setAnimationsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(ANIM_KEY, enabled ? "true" : "false");
  } catch {
    /* ignore */
  }
  try {
    document.documentElement.classList.toggle("no-animations", !enabled);
    document.documentElement.setAttribute("data-animations", enabled ? "on" : "off");
  } catch {
    /* ignore */
  }
  try {
    dispatchSettingsChanged();
  } catch {
    /* ignore */
  }
}

/** Apply the current global flag value to the DOM (call on startup/hydration). */
export function applyAnimationsFlagToDom(): void {
  const enabled = isAnimationsEnabled();
  try {
    document.documentElement.classList.toggle("no-animations", !enabled);
    document.documentElement.setAttribute("data-animations", enabled ? "on" : "off");
  } catch {
    /* ignore */
  }
}
