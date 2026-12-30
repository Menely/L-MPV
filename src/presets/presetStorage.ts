import { invoke } from "@tauri-apps/api/core";
import { normalizeAmbientSettings } from "../utils/ambientSettingsUtils";
import {
  getUserPresetsCache,
  setUserPresetsCache,
  userPresetsCacheRevision,
} from "../utils/userPresetsCache";
import { createPresetId, type SettingsPreset } from "./types";

export const PRESETS_STORAGE_KEY = "l-mpv-settings-presets";

function normalizeStoredPresets(list: unknown[]): SettingsPreset[] {
  return list
    .filter((item): item is SettingsPreset => {
      return Boolean(
        item &&
          typeof item === "object" &&
          typeof (item as SettingsPreset).name === "string",
      );
    })
    .map((item) => ({
      id: item.id || createPresetId(),
      name: item.name,
      description: item.description,
      createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
      updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : undefined,
      isBuiltIn: false,
      data: {
        ...(item.data || {}),
        ambient: normalizeAmbientSettings(item.data?.ambient),
      },
    }));
}

/**
 * Loads user presets from individual files in `config/presets/*.json` and `localStorage`.
 */
export async function loadUserPresets(): Promise<SettingsPreset[]> {
  const revision = userPresetsCacheRevision();

  try {
    const jsonFromBackend = await invoke<string>("get_settings_presets");
    if (jsonFromBackend && jsonFromBackend.trim() !== "") {
      const parsed: unknown = JSON.parse(jsonFromBackend);
      if (Array.isArray(parsed)) {
        const normalized = normalizeStoredPresets(parsed);
        if (revision !== userPresetsCacheRevision()) {
          return getUserPresetsCache() ?? normalized;
        }
        localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(normalized));
        return normalized;
      }
    }
  } catch (error) {
    console.warn("Failed to read presets from backend, falling back to localStorage:", error);
  }

  try {
    const raw = localStorage.getItem(PRESETS_STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return normalizeStoredPresets(parsed);
      }
    }
  } catch (error) {
    console.error("Failed to read presets from localStorage:", error);
  }

  return [];
}

/**
 * Saves the user preset list to `localStorage` and `config/presets/*.json`.
 */
export async function saveUserPresets(presets: SettingsPreset[]): Promise<void> {
  const userOnly = presets.filter((p) => !p.isBuiltIn);
  const jsonStr = JSON.stringify(userOnly, null, 2);

  try {
    localStorage.setItem(PRESETS_STORAGE_KEY, jsonStr);
  } catch (error) {
    console.error("Failed to save presets to localStorage:", error);
  }

  await invoke("save_settings_presets", { presetsJson: jsonStr });

  setUserPresetsCache(userOnly);
  window.dispatchEvent(new CustomEvent("l-mpv-presets-updated"));
}

/**
 * Opens the portable `config/presets/` folder in Windows Explorer.
 */
export async function openPresetsFolder(): Promise<void> {
  try {
    await invoke("open_presets_folder");
  } catch (error) {
    console.error("Failed to open presets folder:", error);
    throw error;
  }
}
