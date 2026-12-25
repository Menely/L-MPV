export interface ScreenshotFolderNode {
  rel_path: string;
  parent_rel_path: string | null;
  name: string;
  direct_file_count: number;
  total_file_count: number;
  latest_modified_ms: number;
}

export interface ScreenshotFileItem {
  rel_path: string;
  name: string;
  size_bytes: number;
  modified_ms: number;
  ext: string;
}

export interface ScreenshotsFolderSnapshot {
  root_path: string;
  root_name: string;
  current_rel_path: string;
  folders: ScreenshotFolderNode[];
  files: ScreenshotFileItem[];
  truncated_folders: boolean;
}

export interface DeleteScreenshotsResult {
  deleted: string[];
  failed: string[];
}

export type ScreenshotGridCols = 3 | 4 | 5;
export type FolderSortMode = "recent" | "alpha";
export type FileSortMode = "newest" | "oldest";

export const SCREENSHOT_SAVED_EVENT = "l-mpv-screenshot-saved";
export const SCREENSHOTS_COLS_STORAGE_KEY = "l-mpv-screenshots-cols";
export const SCREENSHOTS_FOLDER_SORT_KEY = "l-mpv-screenshots-folder-sort";
export const SCREENSHOTS_FILE_SORT_KEY = "l-mpv-screenshots-file-sort";

export function emitScreenshotSaved(): void {
  window.dispatchEvent(new Event(SCREENSHOT_SAVED_EVENT));
}

export function getSavedGridCols(): ScreenshotGridCols {
  try {
    const raw = Number(localStorage.getItem(SCREENSHOTS_COLS_STORAGE_KEY));
    if (raw === 3 || raw === 4 || raw === 5) return raw;
  } catch {
    // Ignore storage read errors
  }
  return 4;
}

export function saveGridCols(cols: ScreenshotGridCols): void {
  try {
    localStorage.setItem(SCREENSHOTS_COLS_STORAGE_KEY, String(cols));
  } catch {
    // Ignore storage write errors
  }
}

export function getSavedFolderSort(): FolderSortMode {
  try {
    return localStorage.getItem(SCREENSHOTS_FOLDER_SORT_KEY) === "alpha" ? "alpha" : "recent";
  } catch {
    return "recent";
  }
}

export function saveFolderSort(mode: FolderSortMode): void {
  try {
    localStorage.setItem(SCREENSHOTS_FOLDER_SORT_KEY, mode);
  } catch {
    // Ignore storage write errors
  }
}

export function getSavedFileSort(): FileSortMode {
  try {
    return localStorage.getItem(SCREENSHOTS_FILE_SORT_KEY) === "oldest" ? "oldest" : "newest";
  } catch {
    return "newest";
  }
}

export function saveFileSort(mode: FileSortMode): void {
  try {
    localStorage.setItem(SCREENSHOTS_FILE_SORT_KEY, mode);
  } catch {
    // Ignore storage write errors
  }
}

export function sortFolders(
  folders: ScreenshotFolderNode[],
  mode: FolderSortMode,
  locale: string,
): ScreenshotFolderNode[] {
  return [...folders].sort((a, b) => {
    if (mode === "recent") {
      if (b.latest_modified_ms !== a.latest_modified_ms) {
        return b.latest_modified_ms - a.latest_modified_ms;
      }
    }
    return a.name.localeCompare(b.name, locale, { sensitivity: "base", numeric: true });
  });
}

export function buildFolderChildrenMap(
  folders: ScreenshotFolderNode[],
  sortMode: FolderSortMode,
  locale: string,
): Map<string, ScreenshotFolderNode[]> {
  const map = new Map<string, ScreenshotFolderNode[]>();
  for (const folder of folders) {
    const key = folder.parent_rel_path ?? "";
    const existing = map.get(key);
    if (existing) existing.push(folder);
    else map.set(key, [folder]);
  }
  for (const [key, list] of map.entries()) {
    map.set(key, sortFolders(list, sortMode, locale));
  }
  return map;
}

export function getBreadcrumbSegments(
  relPath: string,
): Array<{ label: string; relPath: string }> {
  if (!relPath) return [];
  const parts = relPath.split("/").filter(Boolean);
  const result: Array<{ label: string; relPath: string }> = [];
  let acc = "";
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    result.push({ label: part, relPath: acc });
  }
  return result;
}

export function getAncestorRelPaths(relPath: string): string[] {
  const segments = getBreadcrumbSegments(relPath);
  if (segments.length <= 1) return [];
  return segments.slice(0, -1).map((s) => s.relPath);
}

export function formatShortDate(ms: number, locale: string): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const date = new Date(ms);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (sameDay) {
    return date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  }
  return date.toLocaleDateString(locale, { day: "2-digit", month: "short" });
}

export function formatFileSize(bytes: number, locale = "en"): string {
  const isRu = locale.toLowerCase().startsWith("ru");
  const units = isRu ? { b: "Б", kb: "КБ", mb: "МБ" } : { b: "B", kb: "KB", mb: "MB" };
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} ${units.b}`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(0)} ${units.kb}`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb >= 10 ? 0 : 1)} ${units.mb}`;
}
