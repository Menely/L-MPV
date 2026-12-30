import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { saveTextWithDialog } from "../utils/saveDialogExport";
import {
  decodePresetShareCode,
  isPresetShareCode,
} from "./presetShareCode";
import {
  createPresetId,
  sanitizeImportedPresetData,
  type SettingsPreset,
} from "./types";

/**
 * Exports the selected preset with a mandatory save location dialog.
 */
export async function exportPresetToFile(preset: SettingsPreset): Promise<string | null> {
  const cleanName = preset.name.replace(/[\\/:*?"<>|]/g, "_").trim() || "preset";
  const defaultFileName = `l-mpv-preset-${cleanName}.json`;

  return saveTextWithDialog({
    title: `Экспорт пресета «${preset.name}»`,
    defaultFileName,
    filterName: "Пресет L-MPV (*.json)",
    extensions: ["json"],
    content: JSON.stringify(preset, null, 2),
  });
}

/**
 * Exports all user presets with a mandatory save location dialog.
 */
export async function exportAllPresetsToFile(
  presets: SettingsPreset[],
): Promise<string | null> {
  const userOnly = presets.filter((p) => !p.isBuiltIn);
  const defaultFileName = `l-mpv-presets-all-${new Date().toISOString().slice(0, 10)}.json`;

  return saveTextWithDialog({
    title: "Экспорт всех пресетов настроек",
    defaultFileName,
    filterName: "Пресеты L-MPV (*.json)",
    extensions: ["json"],
    content: JSON.stringify(userOnly, null, 2),
  });
}

/**
 * Parses and validates imported JSON text (or a `LMPV1-...` share code) containing presets.
 */
export function parseImportedPresets(rawInput: string): SettingsPreset[] {
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[") && isPresetShareCode(trimmed)) {
    return [decodePresetShareCode(trimmed)];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawInput);
  } catch {
    throw new Error("Invalid preset JSON format");
  }

  if (typeof parsed === "string" && isPresetShareCode(parsed)) {
    return [decodePresetShareCode(parsed)];
  }

  const list = Array.isArray(parsed) ? parsed : [parsed];
  const valid: SettingsPreset[] = [];

  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const rawData =
      record.data && typeof record.data === "object" && !Array.isArray(record.data)
        ? (record.data as Record<string, unknown>)
        : record;
    const rawName =
      typeof record.name === "string" && record.name.trim()
        ? record.name.trim()
        : "Импортированный пресет";

    valid.push({
      id: createPresetId(),
      name: `${rawName.replace(/\s*\(Импорт\)\s*/g, "")} (Импорт)`,
      description:
        typeof record.description === "string" && record.description.trim()
          ? record.description.trim()
          : undefined,
      createdAt: Date.now(),
      isBuiltIn: false,
      data: sanitizeImportedPresetData(rawData),
    });
  }

  return valid;
}

/**
 * Native preset import via Windows Explorer file picker dialog.
 */
export async function importPresetsFromNativeDialog(): Promise<SettingsPreset[]> {
  try {
    const selectedPath = await open({
      title: "Выберите файл пресета для импорта (.json)",
      multiple: false,
      directory: false,
      filters: [
        {
          name: "Файлы пресетов (*.json)",
          extensions: ["json"],
        },
      ],
    });

    if (!selectedPath || typeof selectedPath !== "string") {
      return [];
    }

    const fileContent = await invoke<string>("read_text_file", { path: selectedPath });
    return parseImportedPresets(fileContent);
  } catch (error) {
    console.error("Failed to import preset via native dialog:", error);
    throw error;
  }
}
