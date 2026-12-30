/**
 * Entry point for the L-MPV internationalization (i18n) system.
 *
 * Exports locale dictionaries, formatting helpers, and utilities
 * for managing the active locale. Has no React dependencies —
 * pure logic used by both components and utilities.
 */

import type { Locale, TranslationDict } from "./types";
import { ru } from "./locales/ru";
import { en } from "./locales/en";
import { dispatchSettingsChanged } from "../theme/events";

/** Registry of all available dictionaries. */
const locales: Record<Locale, TranslationDict> = { ru, en };

/** Storage key for the selected language in localStorage. */
const LOCALE_STORAGE_KEY = "l-mpv-language";

/**
 * Returns the user-saved locale from localStorage,
 * or undefined if not set.
 */
export function getSavedLocale(): Locale | undefined {
  try {
    const raw = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (raw === "ru" || raw === "en") return raw;
  } catch {
    // localStorage unavailable
  }
  return undefined;
}

/**
 * Saves the user-selected locale to localStorage and
 * dispatches the settings update event across the app.
 */
export function saveLocale(locale: Locale): void {
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    dispatchSettingsChanged();
  } catch {
    // localStorage unavailable
  }
}

let cachedSystemLocale: Locale | null = null;

/**
 * Auto-detects the preferred system locale.
 * Returns "ru" if Russian is among system/browser languages,
 * and falls back to English ("en") for all other locales.
 */
export function detectSystemLocale(): Locale {
  if (cachedSystemLocale) return cachedSystemLocale;
  try {
    const lang = navigator.language?.toLowerCase() ?? "";
    if (lang.startsWith("ru")) {
      cachedSystemLocale = "ru";
      return "ru";
    }
    if (Array.isArray(navigator.languages)) {
      if (navigator.languages.some((l) => l.toLowerCase().startsWith("ru"))) {
        cachedSystemLocale = "ru";
        return "ru";
      }
    }
  } catch {
    // navigator unavailable
  }
  cachedSystemLocale = "en";
  return "en";
}

/**
 * Returns the effective locale: explicitly saved by the user,
 * or auto-detected from the user's system language.
 */
export function getEffectiveLocale(): Locale {
  return getSavedLocale() ?? detectSystemLocale();
}

/**
 * Returns the BCP-47 locale tag for formatting numbers and dates (Intl / toLocale*).
 * When a non-Russian UI language is active and the system browser locale is not Russian,
 * preserves the user's regional format; otherwise uses "en-US" or "ru-RU".
 */
export function getIntlLocale(locale?: Locale): string {
  const active = locale ?? getEffectiveLocale();
  if (active === "ru") {
    return "ru-RU";
  }
  try {
    const sys = typeof navigator !== "undefined" ? navigator.language : "";
    if (sys && !sys.toLowerCase().startsWith("ru")) {
      return sys;
    }
  } catch {
    // navigator unavailable
  }
  return "en-US";
}

/**
 * Returns the translation dictionary for the specified locale.
 * Type-safe access to any dictionary field via TypeScript.
 */
export function getDict(locale: Locale): TranslationDict {
  return locales[locale];
}

export type { Locale, TranslationDict };
export { locales };
