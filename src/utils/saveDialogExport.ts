import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";

export interface SaveTextDialogOptions {
  /** Заголовок системного диалога «Сохранить как». */
  title: string;
  /** Имя файла по умолчанию. */
  defaultFileName: string;
  /** Подпись фильтра расширений (например, «JSON файлы»). */
  filterName: string;
  /** Разрешённые расширения (например, `["json"]`). */
  extensions: string[];
  /** Текстовое содержимое для записи. */
  content: string;
}

export interface SaveBinaryDialogOptions {
  /** Заголовок системного диалога «Сохранить как». */
  title: string;
  /** Имя файла по умолчанию. */
  defaultFileName: string;
  /** Подпись фильтра расширений (например, «Изображение PNG»). */
  filterName: string;
  /** Разрешённые расширения (например, `["png"]`). */
  extensions: string[];
  /** Бинарные данные файла. */
  bytes: Uint8Array;
}

/**
 * Всегда запрашивает у пользователя путь через нативный проводник и сохраняет текстовый/JSON файл.
 * Возвращает выбранный путь либо `null`, если пользователь отменил сохранение.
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
 * Всегда запрашивает у пользователя путь через нативный проводник и сохраняет бинарный/PNG файл.
 * Возвращает выбранный путь либо `null`, если пользователь отменил сохранение.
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
