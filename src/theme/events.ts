/**
 * Coalescing event helper for `l-mpv-settings-changed` notifications.
 *
 * Individual setters dispatch `l-mpv-settings-changed` immediately, whereas
 * multi-field operations (such as applying a full settings preset) wrap updates
 * in `beginSettingsBatch()` / `endSettingsBatch()` so listeners and disk sync
 * receive a single consolidated notification.
 */

export const SETTINGS_CHANGED_EVENT = "l-mpv-settings-changed";
export const GLASS_OPTICS_CHANGED_EVENT = "l-mpv-glass-optics-changed";
export const INTERFACE_THEME_CHANGED_EVENT = "l-mpv-interface-theme-changed";

let batchDepth = 0;
let batchDirty = false;

function createDomEvent(type: string): Event {
  if (typeof Event === "function") {
    return new Event(type);
  }
  return new CustomEvent(type);
}

/** Begins a settings mutation batch, deferring `l-mpv-settings-changed` until `endSettingsBatch()`. */
export function beginSettingsBatch(): void {
  batchDepth += 1;
}

/** Ends a settings mutation batch and emits at most one coalesced `l-mpv-settings-changed`. */
export function endSettingsBatch(): void {
  if (batchDepth <= 0) {
    batchDepth = 0;
    return;
  }
  batchDepth -= 1;
  if (batchDepth === 0 && batchDirty) {
    batchDirty = false;
    if (typeof window !== "undefined") {
      window.dispatchEvent(createDomEvent(SETTINGS_CHANGED_EVENT));
    }
  }
}

/** Returns true while a multi-setting batch update is in progress. */
export function isSettingsBatchActive(): boolean {
  return batchDepth > 0;
}

/** Dispatches `l-mpv-settings-changed` immediately or marks the active batch dirty. */
export function dispatchSettingsChanged(): void {
  if (batchDepth > 0) {
    batchDirty = true;
    return;
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(createDomEvent(SETTINGS_CHANGED_EVENT));
  }
}
