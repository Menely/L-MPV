import { useCallback, type RefObject } from "react";
import { useHoverRail, type UseHoverRailResult } from "../../motion/useHoverRail";

export type { UseHoverRailResult as UseMenuHoverRailResult };

const CONTEXT_MENU_HOST_SELECTOR = ".context-menu__hover-rail-host";
const OPEN_SUBMENU_HOVER_SELECTOR = '.context-menu__submenu:not([data-submenu-exiting="true"]):hover';
const CONTEXT_MENU_GAP_HIDE_DELAY_MS = 36;

function isPointerInTriggerSubmenu(anchor: HTMLElement): boolean {
  const wrapper = anchor.parentElement;
  if (!wrapper) return false;
  return Boolean(wrapper.querySelector(OPEN_SUBMENU_HOVER_SELECTOR));
}

/**
 * Context-menu specialization of `useHoverRail` that isolates nested submenus
 * and preserves the highlight on the open parent submenu trigger while the
 * pointer is inside its child submenu.
 */
export function useMenuHoverRail(
  containerRef: RefObject<HTMLElement | null>,
  openAnchorKey?: string | null,
): UseHoverRailResult {
  const scopeFilter = useCallback(
    (container: HTMLElement, element: Element) =>
      element.closest(CONTEXT_MENU_HOST_SELECTOR) === container,
    [],
  );

  const fallbackTarget = useCallback((): HTMLElement | null => {
    const container = containerRef.current;
    if (!container || !openAnchorKey) return null;

    const anchors = container.querySelectorAll<HTMLElement>("[data-context-menu-anchor]");
    for (const candidate of anchors) {
      if (
        candidate.dataset.contextMenuAnchor === openAnchorKey &&
        scopeFilter(container, candidate) &&
        isPointerInTriggerSubmenu(candidate)
      ) {
        return candidate;
      }
    }
    return null;
  }, [containerRef, openAnchorKey, scopeFilter]);

  return useHoverRail({
    containerRef,
    targetSelector: '[data-hover-rail-target="true"]',
    scopeFilter,
    fallbackTarget,
    syncKey: openAnchorKey ?? null,
    gapHideDelayMs: CONTEXT_MENU_GAP_HIDE_DELAY_MS,
  });
}
