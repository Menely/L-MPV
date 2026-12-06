import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";

export interface SaveTextDialogOptions {
  /** Title of the native "Save As" dialog. */
  title: string;
  /** Default filename. */
  defaultFileName: string;
  /** File extension filter label (e.g., "JSON files"). */
  filterName: string;
  /** Allowed extensions (e.g., `["json"]`). */
  extensions: string[];
  /** Text content to write. */
  content: string;
}

export interface SaveBinaryDialogOptions {
  /** Title of the native "Save As" dialog. */
  title: string;
  /** Default filename. */
  defaultFileName: string;
  /** File extension filter label (e.g., "PNG Image"). */
  filterName: string;
  /** Allowed extensions (e.g., `["png"]`). */
  extensions: string[];
  /** Binary file data. */
  bytes: Uint8Array;
}

/**
 * Always prompts the user for a path via the native file picker and saves a text/JSON file.
 * Returns the selected path, or `null` if the user canceled.
 */
export async function saveTextWithDialog({
  title,
  defaultFileName,
  filterName,
  extensions,
  content,
}: SaveTextDialogOptions): Promise<string | null> {
  const selectedPath = await save({
    title,
    defaultPath: defaultFileName,
    filters: [{ name: filterName, extensions }],
  });
  if (!selectedPath) {
    return null;
  }
  await invoke("write_text_file", { path: selectedPath, content });
  return selectedPath;
}

/**
 * Always prompts the user for a path via the native file picker and saves a binary/PNG file.
 * Returns the selected path, or `null` if the user canceled.
 */
export async function saveBinaryWithDialog({
  title,
  defaultFileName,
  filterName,
  extensions,
  bytes,
}: SaveBinaryDialogOptions): Promise<string | null> {
  const selectedPath = await save({
    title,
    defaultPath: defaultFileName,
    filters: [{ name: filterName, extensions }],
  });
  if (!selectedPath) {
    return null;
  }
  await invoke("write_binary_file", {
    path: selectedPath,
    bytes: Array.from(bytes),
  });
  return selectedPath;
}
