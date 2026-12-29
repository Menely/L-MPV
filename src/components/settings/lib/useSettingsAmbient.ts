import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { applyAmbientPreview, saveAmbientSettings } from "../../../utils/ambientPreviewQueue";
import {
  createDefaultAmbientSettings, normalizeAmbientSettings, type AmbientSettings,
} from "../../../utils/ambientSettingsUtils";

const AMBIENT_CHANGED = "l-mpv-ambient-changed";
const SAVE_DELAY_MS = 400;
const RETRY_DELAY_MS = 1000;

export function useSettingsAmbient() {
  const [ambientSettings, setAmbientSettings] = useState(createDefaultAmbientSettings);
  const latest = useRef(ambientSettings);
  const revision = useRef(0);
  const mounted = useRef(false);
  const dirty = useRef(false);
  const localEvent = useRef(false);
  const previewFrame = useRef<number | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelPreview = useCallback(() => {
    if (previewFrame.current === null) return;
    cancelAnimationFrame(previewFrame.current);
    previewFrame.current = null;
  }, []);

  const cancelSave = useCallback(() => {
    if (saveTimer.current === null) return;
    clearTimeout(saveTimer.current);
    saveTimer.current = null;
  }, []);

  const apply = useCallback((settings: AmbientSettings) => {
    latest.current = settings;
    setAmbientSettings(settings);
  }, []);

  const save = useCallback(async function persistAmbient(settings: AmbientSettings, version: number) {
    dirty.current = false;
    try {
      await saveAmbientSettings(settings);
    } catch (error) {
      console.error("Failed to save Ambient settings:", error);
      if (!mounted.current || version !== revision.current) return;
      dirty.current = true;
      cancelSave();
      saveTimer.current = setTimeout(() => {
        saveTimer.current = null;
        if (mounted.current && version === revision.current) void persistAmbient(settings, version);
      }, RETRY_DELAY_MS);
    }
  }, [cancelSave]);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    let refreshRequest = 0;
    const accept = (settings: unknown) => {
      revision.current += 1;
      cancelPreview();
      cancelSave();
      dirty.current = false;
      apply(normalizeAmbientSettings(settings));
    };
    const onChanged = (event: Event) => {
      if (localEvent.current) return;
      const { detail } = event as CustomEvent<unknown>;
      if (detail) {
        accept(detail);
        return;
      }
      if (dirty.current) return;
      const version = revision.current;
      const request = ++refreshRequest;
      void invoke<unknown>("get_ambient_settings").then(settings => {
        if (active && request === refreshRequest && version === revision.current) accept(settings);
      }).catch(error => console.error("Failed to load Ambient settings:", error));
    };
    window.addEventListener(AMBIENT_CHANGED, onChanged);
    return () => {
      active = false;
      mounted.current = false;
      window.removeEventListener(AMBIENT_CHANGED, onChanged);
      cancelPreview();
      cancelSave();
      // Saving also applies the final setting in mpv and supersedes queued previews.
      if (dirty.current) void save(latest.current, revision.current);
    };
  }, [apply, cancelPreview, cancelSave, save]);

  const applyAmbientSnapshot = useCallback((settings: unknown) => {
    if (revision.current === 0) apply(normalizeAmbientSettings(settings));
  }, [apply]);

  const updateAmbient = useCallback(async (patch: Partial<AmbientSettings>, immediateSave = false) => {
    const settings = normalizeAmbientSettings({ ...latest.current, ...patch });
    const version = ++revision.current;
    apply(settings);
    localEvent.current = true;
    try {
      window.dispatchEvent(new CustomEvent(AMBIENT_CHANGED, { detail: settings }));
    } finally {
      localEvent.current = false;
    }

    cancelSave();
    if (immediateSave) {
      cancelPreview();
      await save(settings, version);
      return;
    }
    if (previewFrame.current === null) {
      previewFrame.current = requestAnimationFrame(() => {
        previewFrame.current = null;
        void applyAmbientPreview(latest.current)
          .catch(error => console.error("Failed to apply Ambient preview:", error));
      });
    }
    dirty.current = true;
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      void save(settings, version);
    }, SAVE_DELAY_MS);
  }, [apply, cancelPreview, cancelSave, save]);

  return { ambientSettings, applyAmbientSnapshot, updateAmbient };
}
