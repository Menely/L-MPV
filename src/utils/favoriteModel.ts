/**
 * Favorite upscaling model (issue #7).
 * Stored as filename in localStorage so it survives model list reordering.
 * Only one model can be marked as favorite.
 */

export const FAVORITE_MODEL_STORAGE_KEY = "l-mpv-upscale-favorite-model";

export const FAVORITE_MODEL_CHANGED_EVENT = "l-mpv-favorite-model-changed";

/** Filename of the favorite model, or empty string if none selected. */
export function getFavoriteModel(): string {
  try {
    return localStorage.getItem(FAVORITE_MODEL_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

/** Saves the favorite model (empty string clears selection). */
export function setFavoriteModel(filename: string): void {
  try {
    if (filename) {
      localStorage.setItem(FAVORITE_MODEL_STORAGE_KEY, filename);
    } else {
      localStorage.removeItem(FAVORITE_MODEL_STORAGE_KEY);
    }
    window.dispatchEvent(new Event("l-mpv-settings-changed"));
    window.dispatchEvent(
      new CustomEvent<string>(FAVORITE_MODEL_CHANGED_EVENT, { detail: filename })
    );
  } catch (e) {
    console.error("Ошибка сохранения избранной модели:", e);
  }
}

/** Toggles favorite status: clicking the active model's star clears it, another selects it. */
export function toggleFavoriteModel(filename: string): string {
  const next = getFavoriteModel() === filename ? "" : filename;
  setFavoriteModel(next);
  return next;
}
