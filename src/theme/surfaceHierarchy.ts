/** Existing CSS/JSX cards share one depth model, including independent capsules. */
export const MAX_SURFACE_DEPTH = 4;

const ROOTS = [
  ".glass-panel", ".modal__content", ".modal--settings", ".settings-side-panel", ".settings-card", ".subtitles-card", ".update-card",
  ".update-toast", ".update-toast__island",
  ".controls-island", ".controls-timeline-island", ".controls-time-island", ".player-controls",
  ".context-menu", ".context-menu__submenu", ".track-popover", ".version-picker-popover", ".controls-overflow",
  ".subtitles-search-card__track-picker-menu", ".confirm-dialog",
  ".playlist-drawer__header-left", ".playlist-drawer__header-actions", ".playlist-drawer__search-wrapper",
  ".mediainfo-standalone__body", ".mediainfo-standalone__titlebar-left", ".mediainfo-standalone__actions",
  ".mediainfo-standalone__tabs-bar", ".mediainfo-standalone__search-wrapper", ".color-picker-modal",
  ".color-picker-card", "[data-surface-root]",
].join(", ");

const CARDS = [
  ".theme-card", ".glass-section", ".glass-tile", ".option-card", ".settings-accordion",
  ".color-column-card", ".settings-preview-card", ".cmenu-entry", ".presets-creator", ".preset-card",
  ".system-diagnostics__card",
].join(", ");

const isSvgElement = (node: Element): boolean =>
  typeof SVGElement !== "undefined" && node instanceof SVGElement;

/** Wrappers do not add depth; an independent overlay always starts a new stack. */
export function assignSurfaceDepths(root: Element, inheritedDepth = 0): void {
  if (isSvgElement(root)) return;
  const isRoot = root.matches(ROOTS);
  const isCard = root.matches(CARDS);
  const depth = isRoot ? 0 : isCard ? Math.min(MAX_SURFACE_DEPTH, inheritedDepth + 1) : inheritedDepth;
  if (isRoot || isCard) {
    if (root.getAttribute("data-surface-depth") !== String(depth)) root.setAttribute("data-surface-depth", String(depth));
  } else if (root.hasAttribute("data-surface-depth")) {
    root.removeAttribute("data-surface-depth");
  }
  for (let i = 0; i < root.children.length; i++) {
    assignSurfaceDepths(root.children[i], depth);
  }
}

function resolveInheritedDepth(element: Element): number {
  let current = element.parentElement;
  while (current) {
    if (current.matches(ROOTS)) return 0;
    const raw = current.getAttribute("data-surface-depth");
    if (raw !== null) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isFinite(parsed)) return parsed;
    }
    current = current.parentElement;
  }
  return 0;
}

/** Observe structural/card-class changes only; clocks and theme tokens cost no scan. */
export function initSurfaceHierarchy(root: Element = document.body): () => void {
  assignSurfaceDepths(root);
  let queued = false;
  let disposed = false;
  const pendingTargets = new Set<Element>();

  const observer = new MutationObserver(records => {
    let changed = false;
    for (const record of records) {
      if (record.type === "childList") {
        for (const added of record.addedNodes) {
          if (added instanceof Element && !isSvgElement(added)) {
            pendingTargets.add(added);
            changed = true;
          }
        }
      } else {
        const target = record.target;
        if (
          target instanceof Element
          && !isSvgElement(target)
          && (target.hasAttribute("data-surface-depth") || target.matches(`${ROOTS}, ${CARDS}`))
        ) {
          pendingTargets.add(target);
          changed = true;
        }
      }
    }
    if (!changed || queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (disposed) {
        pendingTargets.clear();
        return;
      }
      const targets = Array.from(pendingTargets).filter(target => {
        if (!root.contains(target)) return false;
        let parent = target.parentElement;
        while (parent) {
          if (pendingTargets.has(parent)) return false;
          parent = parent.parentElement;
        }
        return true;
      });
      pendingTargets.clear();
      for (const target of targets) {
        assignSurfaceDepths(target, target === root ? 0 : resolveInheritedDepth(target));
      }
    });
  });
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  return () => {
    disposed = true;
    pendingTargets.clear();
    observer.disconnect();
  };
}
