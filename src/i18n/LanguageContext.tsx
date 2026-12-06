/**
 * React Context and useTranslation hook for the L-MPV i18n system.
 *
 * Provides reactive updates across all components on language change
 * without page reloads. Subscribes to l-mpv-settings-changed
 * to stay in sync with the player's settings mechanism.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { Locale, TranslationDict } from "./types";
import {
  getDict,
  getEffectiveLocale,
  saveLocale,
  getSavedLocale,
} from "./index";

// ─── Context types ─────────────────────────────────────────────────────────

interface LanguageContextValue {
  /** Currently active locale. */
  locale: Locale;
  /** Translation dictionary for the current locale. */
  dict: TranslationDict;
  /**
   * Switch UI language.
   * Persists the selection to localStorage and updates subscribed components.
   */
  setLocale: (locale: Locale) => void;
}

// ─── Context creation ──────────────────────────────────────────────────────

const LanguageContext = createContext<LanguageContextValue | null>(null);

// ─── Provider ──────────────────────────────────────────────────────────────

interface LanguageProviderProps {
  children: React.ReactNode;
}

/**
 * Application localization provider.
 *
 * Wraps the component tree and exposes the current translation dictionary
 * via context. Subscribes to the l-mpv-settings-changed event
 * to synchronize on external settings changes (e.g., loaded from file).
 */
export function LanguageProvider({
  children,
}: LanguageProviderProps): React.ReactElement {
  const [locale, setLocaleState] = useState<Locale>(
    () => getEffectiveLocale(),
  );

  /**
   * Change locale: update React state and persist in localStorage.
   */
  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    saveLocale(next);
  }, []);

  /**
   * Sync with external settings updates — e.g., when loading
   * config from config/settings.json in UiSettingsSync.
   */
  useEffect(() => {
    const handleSettingsChanged = () => {
      const saved = getSavedLocale();
      if (saved && saved !== locale) {
        setLocaleState(saved);
      }
    };

    window.addEventListener(
      "l-mpv-settings-changed",
      handleSettingsChanged,
    );
    return () => {
      window.removeEventListener(
        "l-mpv-settings-changed",
        handleSettingsChanged,
      );
    };
  }, [locale]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const dict = useMemo(() => getDict(locale), [locale]);

  const value = useMemo<LanguageContextValue>(
    () => ({ locale, dict, setLocale }),
    [locale, dict, setLocale],
  );

  return (
    <LanguageContext.Provider value={value}>
      {children}
    </LanguageContext.Provider>
  );
}

// ─── Hook ──────────────────────────────────────────────────────────────────

/**
 * Hook for accessing translations in components.
 *
 * Usage:
 * ```tsx
 * const { dict, locale, setLocale } = useTranslation();
 * // dict.controls.audioTracks -> "Audio Tracks" (or localized equivalent)
 * ```
 *
 * Automatically re-renders the component when the language changes.
 */
export function useTranslation(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  if (!ctx) {
    throw new Error(
      "useTranslation: компонент должен находиться внутри LanguageProvider",
    );
  }
  return ctx;
}
