/**
 * Centralized animation timing controller for L-MPV.
 *
 * Problem solved by this module:
 * - previously, close durations (120/140/200ms) were hardcoded in each
 *   `setTimeout` separately from CSS variables `--t-close-*`,
 *   causing clipped or stuck animations on desync.
 *
 * Now: single source of truth. CSS variables in `variables.css` are the baseline,
 * and the constants below are their JS mirror. Keep in sync when updating timings.
 *
 * Kinetic model (5 levels):
 *   instant -> fast -> pop -> panel -> modal
 * Exit rule: exit ≈ 70% of entry (frees the screen faster).
 */

import { dispatchSettingsChanged } from "../theme/events";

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
    /* backward compatibility */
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
const TAB_ANIM_KEY = "l-mpv-tab-animation-style";

export type TabAnimationStyle = "slide" | "gooey" | "rubber";
export const DEFAULT_TAB_ANIMATION_STYLE: TabAnimationStyle = "slide";
export const TAB_ANIMATION_STYLE_CHANGED_EVENT = "l-mpv-tab-animation-style-changed";

/** Type guard matching only supported tab switching animation styles. */
export function isTabAnimationStyle(value: unknown): value is TabAnimationStyle {
  return value === "slide" || value === "gooey" || value === "rubber";
}

/** Validates an arbitrary input as a supported tab switching animation style. */
export function normalizeTabAnimationStyle(value: unknown): TabAnimationStyle {
  return isTabAnimationStyle(value) ? value : DEFAULT_TAB_ANIMATION_STYLE;
}

/** Reads the saved tab switching animation style from localStorage. */
export function getTabAnimationStyle(): TabAnimationStyle {
  try {
    return normalizeTabAnimationStyle(localStorage.getItem(TAB_ANIM_KEY));
  } catch {
    return DEFAULT_TAB_ANIMATION_STYLE;
  }
}

/** Mirrors the active tab switching animation style onto `document.documentElement`. */
export function applyTabAnimationStyleToDom(style: TabAnimationStyle = getTabAnimationStyle()): void {
  try {
    document.documentElement.setAttribute("data-tab-animation", normalizeTabAnimationStyle(style));
  } catch {
    /* ignore */
  }
}

/** Persists the selected tab switching animation style and notifies listeners. */
export function setTabAnimationStyle(style: TabAnimationStyle): TabAnimationStyle {
  const normalized = normalizeTabAnimationStyle(style);
  try {
    localStorage.setItem(TAB_ANIM_KEY, normalized);
  } catch {
    /* ignore */
  }
  applyTabAnimationStyleToDom(normalized);
  try {
    window.dispatchEvent(
      new CustomEvent(TAB_ANIMATION_STYLE_CHANGED_EVENT, { detail: normalized }),
    );
  } catch {
    /* ignore */
  }
  try {
    dispatchSettingsChanged();
  } catch {
    /* ignore */
  }
  return normalized;
}

/** Are animations allowed? Respects manual toggle and system prefers-reduced-motion. */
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

export function isAnimationsEnabled(): boolean {
  try {
    return localStorage.getItem(ANIM_KEY) !== "false";
  } catch {
    return true;
  }
}

/**
 * Single toggle point for animations.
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

/** Apply the current flag value to the DOM (call on startup/hydration). */
export function applyAnimationsFlagToDom(): void {
  const enabled = isAnimationsEnabled();
  try {
    document.documentElement.classList.toggle("no-animations", !enabled);
    document.documentElement.setAttribute("data-animations", enabled ? "on" : "off");
  } catch {
    /* ignore */
  }
}
