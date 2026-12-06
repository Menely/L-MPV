/**
 * Seek step and pop-up Seek Indicator management module.
 * Provides a single source of truth for video seek step (in seconds)
 * and an event bus for UI overlays.
 */

export const DEFAULT_SEEK_STEP_SECONDS = 10;
export const MIN_SEEK_STEP_SECONDS = 1;
export const MAX_SEEK_STEP_SECONDS = 300;

export const SEEK_STEP_STORAGE_KEY = "l-mpv-seek-step-seconds";
export const DEFAULT_SKIP_OPENING_SECONDS = 90;
export const MIN_SKIP_OPENING_SECONDS = 1;
export const MAX_SKIP_OPENING_SECONDS = 600;
export const SKIP_OPENING_STORAGE_KEY = "l-mpv-skip-opening-seconds";
export const SEEK_INDICATOR_EVENT = "l-mpv-seek-action";

export interface SeekActionDetail {
  /** Seek direction: backward ('left') or forward ('right') */
  direction: "left" | "right";
  /** Number of seconds in the current step */
  seconds: number;
}

/** Clamps seek step to the valid range [1..300] sec. */
export function normalizeSeekStepSeconds(seconds: number): number {
  if (!Number.isFinite(seconds)) return DEFAULT_SEEK_STEP_SECONDS;
  return Math.max(MIN_SEEK_STEP_SECONDS, Math.min(MAX_SEEK_STEP_SECONDS, Math.round(seconds)));
}

/** Clamps skip-opening step to the valid range [1..600] sec. */
export function normalizeSkipOpeningSeconds(seconds: number): number {
  if (!Number.isFinite(seconds)) return DEFAULT_SKIP_OPENING_SECONDS;
  return Math.max(MIN_SKIP_OPENING_SECONDS, Math.min(MAX_SKIP_OPENING_SECONDS, Math.round(seconds)));
}

/**
 * Reads the saved seek step from localStorage.
 * Returns the default (10 sec) if missing or invalid.
 */
export function getSavedSeekStepSeconds(): number {
  try {
    const val = localStorage.getItem(SEEK_STEP_STORAGE_KEY);
    if (val !== null) {
      const parsed = parseInt(val, 10);
      if (!Number.isNaN(parsed) && parsed >= MIN_SEEK_STEP_SECONDS && parsed <= MAX_SEEK_STEP_SECONDS) {
        return parsed;
      }
    }
  } catch (e) {
    console.error("Ошибка чтения шага перемотки из localStorage:", e);
  }
  return DEFAULT_SEEK_STEP_SECONDS;
}

/**
 * Saves the custom seek step to localStorage and optionally notifies the system.
 */
export function saveSeekStepSeconds(seconds: number, notify: boolean = true): void {
  try {
    const clamped = normalizeSeekStepSeconds(seconds);
    localStorage.setItem(SEEK_STEP_STORAGE_KEY, clamped.toString());
    if (notify) {
      window.dispatchEvent(new Event("l-mpv-settings-changed"));
    }
  } catch (e) {
    console.error("Ошибка сохранения шага перемотки в localStorage:", e);
  }
}

/**
 * Reads the saved skip-opening step from localStorage.
 * Returns the default (90 sec) if missing or invalid.
 */
export function getSavedSkipOpeningSeconds(): number {
  try {
    const val = localStorage.getItem(SKIP_OPENING_STORAGE_KEY);
    if (val !== null) {
      const parsed = parseInt(val, 10);
      if (!Number.isNaN(parsed) && parsed >= MIN_SKIP_OPENING_SECONDS && parsed <= MAX_SKIP_OPENING_SECONDS) {
        return parsed;
      }
    }
  } catch (e) {
    console.error("Ошибка чтения шага перемотки опенинга из localStorage:", e);
  }
  return DEFAULT_SKIP_OPENING_SECONDS;
}

/**
 * Saves the custom skip-opening step to localStorage and notifies the system.
 */
export function saveSkipOpeningSeconds(seconds: number, notify: boolean = true): void {
  try {
    const clamped = normalizeSkipOpeningSeconds(seconds);
    localStorage.setItem(SKIP_OPENING_STORAGE_KEY, clamped.toString());
    if (notify) {
      window.dispatchEvent(new Event("l-mpv-settings-changed"));
    }
  } catch (e) {
    console.error("Ошибка сохранения шага перемотки опенинга в localStorage:", e);
  }
}

/**
 * Triggers the pop-up seek indicator (YouTube-style).
 */
export function triggerSeekIndicator(direction: "left" | "right", seconds: number): void {
  try {
    window.dispatchEvent(
      new CustomEvent<SeekActionDetail>(SEEK_INDICATOR_EVENT, {
        detail: { direction, seconds },
      })
    );
  } catch (e) {
    console.error("Ошибка отправки события индикатора перемотки:", e);
  }
}
