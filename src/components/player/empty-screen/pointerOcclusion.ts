const OVERLAY_CHROME_SELECTOR = [
  ".titlebar",
  ".modal-backdrop",
  ".modal",
  ".settings-side-panel",
  ".playlist-drawer",
  ".context-menu",
  ".mediainfo-floating-window",
  ".update-toast",
].join(", ");

/**
 * Returns `true` only when the event target lies directly on the player's
 * `.video-area` surface and is not occluded by floating UI chrome or modals.
 */
export function isDirectVideoAreaEvent(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  if (!target.closest(".video-area")) {
    return false;
  }
  return !target.closest(OVERLAY_CHROME_SELECTOR);
}
