import type { MenuItem } from "./contextMenuBuilder";

/**
 * Description of a logical island group card inside the context menu or submenu.
 */
export interface MenuGroup {
  /** Compact title of the group card (if set). */
  header?: string;
  /** Child interactive items inside the card. */
  items: MenuItem[];
}

/** Alias for backward compatibility with legacy submenu modules. */
export type SubmenuGroup = MenuGroup;

/**
 * Pure function grouping a flat list of menu items
 * into an array of isolated island cards (Island Grouping).
 *
 * Splitting rules:
 * 1. `{ type: "divider" }` closes the current card and starts a new one.
 * 2. `{ type: "header", label }` assigns a title to the current empty card,
 *    or opens a new card with that title if items have already been added.
 * 3. Empty groups are filtered out automatically.
 */
export function groupMenuItems(items: MenuItem[]): MenuGroup[] {
  const groups: MenuGroup[] = [];
  let currentGroup: MenuGroup = { items: [] };

  const flushCurrentGroup = (): void => {
    if (currentGroup.items.length > 0) {
      groups.push(currentGroup);
      currentGroup = { items: [] };
    } else if (currentGroup.header) {
      currentGroup = { items: [] };
    }
  };

  for (const item of items) {
    if (item.type === "divider") {
      flushCurrentGroup();
      continue;
    }

    if (item.type === "header") {
      if (currentGroup.items.length > 0) {
        flushCurrentGroup();
      }
      currentGroup.header = item.label;
      continue;
    }

    currentGroup.items.push(item);
  }

  flushCurrentGroup();
  return groups;
}

/** Alias for grouping child items of a submenu. */
export const groupSubmenuChildren = groupMenuItems;
