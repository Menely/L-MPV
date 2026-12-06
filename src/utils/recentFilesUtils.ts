/**
 * Utilities for managing recently played file history in L-MPV.
 */

export interface RecentFile {
  path: string;
  title: string;
  timestamp: number;
}

export const RECENT_FILES_STORAGE_KEY = "l-mpv-recent-files";
export const MAX_RECENT_FILES = 8;

/**
 * Extracts a readable filename from an absolute path (supports Windows and POSIX separators).
 */
export function extractFileNameFromPath(fullPath: string): string {
  if (!fullPath) return "";
  const normalized = fullPath.replace(/\\/g, "/");
  const parts = normalized.split("/");
  return parts.pop() || fullPath;
}

/**
 * Retrieves the list of recently played files from localStorage.
 */
export function getRecentFiles(): RecentFile[] {
  try {
    const raw = localStorage.getItem(RECENT_FILES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item) => item && typeof item.path === "string" && item.path.trim().length > 0)
          .slice(0, MAX_RECENT_FILES);
      }
    }
  } catch (e) {
    console.error("Ошибка чтения недавних файлов из localStorage:", e);
  }
  return [];
}

/**
 * Adds a file to playback history with deduplication and move-to-front ordering.
 */
export function addRecentFile(fullPath: string): void {
  if (
    !fullPath ||
    typeof fullPath !== "string" ||
    fullPath.trim().length <= 1 ||
    fullPath === "-" ||
    fullPath.toLowerCase() === "null" ||
    fullPath.toLowerCase() === "undefined"
  ) {
    return;
  }
  try {
    const current = getRecentFiles();
    const title = extractFileNameFromPath(fullPath);
    const filtered = current.filter(
      (item) => item.path.toLowerCase() !== fullPath.toLowerCase()
    );

    const updated: RecentFile[] = [
      {
        path: fullPath,
        title,
        timestamp: Date.now(),
      },
      ...filtered,
    ].slice(0, MAX_RECENT_FILES);

    localStorage.setItem(RECENT_FILES_STORAGE_KEY, JSON.stringify(updated));
    window.dispatchEvent(new Event("l-mpv-recent-files-changed"));
  } catch (e) {
    console.error("Ошибка добавления недавнего файла в localStorage:", e);
  }
}

/**
 * Clears the entire recent files list.
 */
export function clearRecentFiles(): void {
  try {
    localStorage.removeItem(RECENT_FILES_STORAGE_KEY);
    window.dispatchEvent(new Event("l-mpv-recent-files-changed"));
  } catch (e) {
    console.error("Ошибка очистки недавних файлов в localStorage:", e);
  }
}
