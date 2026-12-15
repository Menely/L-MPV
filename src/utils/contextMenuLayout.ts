/**
 * Storage schema for the custom right-click menu layout.
 *
 * The layout is an ordered array of LayoutEntry items,
 * where each entry is either a menu item or a divider.
 * Persisted in localStorage under STORAGE_KEY.
 */

import { invoke } from "@tauri-apps/api/core";
import { type MenuItemId, isMenuItemId } from "./contextMenuRegistry";

/** Menu layout entry: item or divider. */
export type LayoutEntry =
  | { type: "item"; id: MenuItemId }
  | { type: "divider" };

const STORAGE_KEY = "l-mpv-context-menu-layout";

/** Event dispatched when the menu layout changes. */
export const LAYOUT_CHANGED_EVENT = "l-mpv-context-menu-layout-changed";

/**
 * Default layout matching the legacy hardcoded menuItems in ContextMenu.tsx.
 */
export const DEFAULT_LAYOUT: LayoutEntry[] = [
  { type: "item", id: "open_file" },
  { type: "divider" },
  { type: "item", id: "audio_track" },
  { type: "item", id: "subtitle_track" },
  { type: "divider" },
  { type: "item", id: "screenshot" },
  { type: "item", id: "screenshots_gallery" },
  { type: "item", id: "chapters" },
  { type: "divider" },
  { type: "item", id: "control_buttons_visibility" },
  { type: "item", id: "presets" },
  { type: "divider" },
  { type: "item", id: "detailed_media_info" },
  { type: "item", id: "settings" },
];

/** In-memory layout cache for instant synchronous access. */
let cachedLayout: LayoutEntry[] | null = null;

/**
 * Validates the saved layout by filtering out obsolete or invalid entries.
 */
function validateLayout(raw: unknown): LayoutEntry[] {
  if (!Array.isArray(raw)) return [...DEFAULT_LAYOUT];
  const valid: LayoutEntry[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.type === "divider") {
      valid.push({ type: "divider" });
    } else if (entry.type === "item" && isMenuItemId(entry.id)) {
      valid.push({ type: "item", id: entry.id });
    }
  }
  // Defaults apply only to new/reset menus. Preserve existing heatmap entries.
  return valid.some((e) => e.type === "item") ? valid : [...DEFAULT_LAYOUT];
}

/** Loads the saved layout from portable file or cache. */
export function getSavedLayout(): LayoutEntry[] {
  if (cachedLayout) return [...cachedLayout];

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      cachedLayout = validateLayout(JSON.parse(raw));
      return [...cachedLayout];
    }
  } catch {
    // Ignore local cache read error
  }

  cachedLayout = [...DEFAULT_LAYOUT];
  return [...DEFAULT_LAYOUT];
}

/**
 * Initializes and synchronizes the layout from portable
 * config/context_menu.json on disk.
 */
export async function initLayoutFromBackend(): Promise<LayoutEntry[]> {
  try {
    const json = await invoke<string>("get_context_menu_layout");
    if (json && json.trim().length > 0) {
      const parsed = JSON.parse(json);
      const validated = validateLayout(parsed);
      // Persist validation repairs, without removing valid saved menu items.
      if (JSON.stringify(validated) !== JSON.stringify(parsed)) {
        await invoke("save_context_menu_layout", {
          layoutJson: JSON.stringify(validated, null, 2),
        });
      }
      cachedLayout = validated;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(validated));
      window.dispatchEvent(new Event(LAYOUT_CHANGED_EVENT));
      return [...validated];
    }
  } catch (err) {
    console.error("Ошибка чтения портативного файла config/context_menu.json:", err);
  }
  return getSavedLayout();
}

/** Automatic background request to read layout from the portable config/ folder. */
if (typeof window !== "undefined") {
  initLayoutFromBackend().catch(() => {});
}

/**
 * Saves the layout to the portable config/context_menu.json file
 * and dispatches the UI update event.
 */
export function saveLayout(layout: LayoutEntry[]): void {
  cachedLayout = [...layout];
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Ignore local cache error
  }

  // Persist directly to the portable player directory
  invoke("save_context_menu_layout", {
    layoutJson: JSON.stringify(layout, null, 2),
  }).catch((err) => {
    console.error("Ошибка сохранения в config/context_menu.json:", err);
  });

  window.dispatchEvent(new Event(LAYOUT_CHANGED_EVENT));
}

/** Resets the layout to default and saves to the portable file. */
export function resetLayout(): LayoutEntry[] {
  const layout = [...DEFAULT_LAYOUT];
  saveLayout(layout);
  return layout;
}

