import { useCallback, type RefObject } from "react";
import { useHoverRail, type UseHoverRailResult } from "../../motion/useHoverRail";

export type { UseHoverRailResult as UseMenuHoverRailResult };

const CONTEXT_MENU_HOST_SELECTOR = ".context-menu__hover-rail-host";
const CONTEXT_MENU_GAP_HIDE_DELAY_MS = 36;

/**
 * Context-menu specialization of `useHoverRail` that isolates nested submenus
 * and preserves the highlight on the open parent submenu trigger.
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
        scopeFilter(container, candidate)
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
