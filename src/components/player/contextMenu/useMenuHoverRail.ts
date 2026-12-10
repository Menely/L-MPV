import { useCallback, useEffect, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { useMotionAllowed } from "../../motion/useMotionAllowed";

const HOVER_TARGET_SELECTOR = '[data-menu-hover-target="true"]';
const GAP_HIDE_DELAY_MS = 36;

function belongsToSameMenuScope(
  container: HTMLElement,
  element: Element,
): boolean {
  return element.closest(".context-menu__submenu") === container.closest(".context-menu__submenu");
}

function isElementInChildSubmenu(
  container: HTMLElement,
  element: Element | null,
): boolean {
  if (!element || !container.contains(element)) return false;
  return Boolean(element.closest(".context-menu__submenu") && !belongsToSameMenuScope(container, element));
}

function isPointerInTriggerSubmenu(openTrigger: HTMLElement | null): boolean {
  if (!openTrigger) return false;
  const host = openTrigger.parentElement;
  if (!host) return false;
  return Boolean(host.querySelector(".context-menu__submenu:hover"));
}

function measureTargetRect(container: HTMLElement, target: HTMLElement) {
  const containerRect = container.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const zoomX = container.offsetWidth > 0 ? containerRect.width / container.offsetWidth : 1;
  const zoomY = container.offsetHeight > 0 ? containerRect.height / container.offsetHeight : 1;
  const scaleX = Number.isFinite(zoomX) && zoomX > 0 ? zoomX : 1;
  const scaleY = Number.isFinite(zoomY) && zoomY > 0 ? zoomY : 1;

  const left = (targetRect.left - containerRect.left) / scaleX - container.clientLeft + container.scrollLeft;
  const top = (targetRect.top - containerRect.top) / scaleY - container.clientTop + container.scrollTop;
  const width = target.offsetWidth;
  const height = target.offsetHeight;

  return { left, top, width, height };
}

/**
 * Manages a GPU-accelerated sliding hover highlight (`context-menu__hover-rail`) inside a single
 * menu card or Capsule group with zero React re-renders during pointer movement.
 */
export function useMenuHoverRail(
  containerRef: RefObject<HTMLElement | null>,
  openAnchorKey: string | null = null,
) {
  const hoverEnabled = useMotionAllowed();
  const railRef = useRef<HTMLSpanElement | null>(null);
  const hoveredTargetRef = useRef<HTMLElement | null>(null);
  const activeTargetRef = useRef<HTMLElement | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const gapHideTimerRef = useRef<number | null>(null);
  const lastSizeRef = useRef<{ width: number; height: number } | null>(null);

  const cancelPendingRaf = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const cancelGapHideTimer = useCallback(() => {
    if (gapHideTimerRef.current !== null) {
      window.clearTimeout(gapHideTimerRef.current);
      gapHideTimerRef.current = null;
    }
  }, []);

  const hideRail = useCallback(() => {
    cancelPendingRaf();
    cancelGapHideTimer();
    activeTargetRef.current = null;
    const rail = railRef.current;
    if (!rail) return;
    rail.dataset.visible = "false";
    rail.style.opacity = "0";
  }, [cancelGapHideTimer, cancelPendingRaf]);

  const placeRailOnTarget = useCallback(
    (target: HTMLElement, allowGlide: boolean) => {
      const container = containerRef.current;
      const rail = railRef.current;
      if (!container || !rail || !hoverEnabled) return;

      cancelGapHideTimer();
      const { left, top, width, height } = measureTargetRect(container, target);
      const isAlreadyVisible = rail.dataset.visible === "true";
      const nextTransform = `translate3d(${Math.round(left * 10) / 10}px, ${Math.round(top * 10) / 10}px, 0)`;
      const sizeChanged =
        !lastSizeRef.current ||
        lastSizeRef.current.width !== width ||
        lastSizeRef.current.height !== height;

      activeTargetRef.current = target;
      lastSizeRef.current = { width, height };

      if (isAlreadyVisible && allowGlide) {
        rail.style.transition = "";
        rail.style.transform = nextTransform;
        if (sizeChanged) {
          rail.style.width = `${width}px`;
          rail.style.height = `${height}px`;
        }
        rail.style.opacity = "1";
        return;
      }

      // Snap geometry silently on initial entry, then fade in without flying from (0, 0).
      cancelPendingRaf();
      rail.style.transition = "none";
      rail.style.transform = nextTransform;
      if (sizeChanged) {
        rail.style.width = `${width}px`;
        rail.style.height = `${height}px`;
      }
      rail.style.opacity = "0";
      rail.dataset.visible = "true";

      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null;
        if (!railRef.current || activeTargetRef.current !== target) return;
        railRef.current.style.transition = "";
        railRef.current.style.opacity = "1";
      });
    },
    [cancelGapHideTimer, cancelPendingRaf, containerRef, hoverEnabled],
  );

  const findOpenSubmenuTrigger = useCallback((): HTMLElement | null => {
    const container = containerRef.current;
    if (!container) return null;
    const candidates = container.querySelectorAll<HTMLElement>('[data-submenu-open="true"]');
    for (const candidate of candidates) {
      if (belongsToSameMenuScope(container, candidate)) {
        return candidate;
      }
    }
    return null;
  }, [containerRef]);

  const syncFallbackTarget = useCallback(() => {
    if (!hoverEnabled) {
      hideRail();
      return;
    }
    const container = containerRef.current;
    const hovered = hoveredTargetRef.current;
    if (hovered && container?.contains(hovered)) {
      placeRailOnTarget(hovered, true);
      return;
    }
    const openTrigger = findOpenSubmenuTrigger();
    if (openTrigger && isPointerInTriggerSubmenu(openTrigger)) {
      placeRailOnTarget(openTrigger, true);
      return;
    }
    hideRail();
  }, [containerRef, findOpenSubmenuTrigger, hideRail, hoverEnabled, placeRailOnTarget]);

  const scheduleGapHide = useCallback(() => {
    if (gapHideTimerRef.current !== null) return;
    gapHideTimerRef.current = window.setTimeout(() => {
      gapHideTimerRef.current = null;
      if (!hoveredTargetRef.current) {
        hideRail();
      }
    }, GAP_HIDE_DELAY_MS);
  }, [hideRail]);

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!hoverEnabled) return;
      const container = containerRef.current;
      if (!container) return;

      const rawTarget = event.target as Element | null;
      const hoverTarget = rawTarget?.closest<HTMLElement>(HOVER_TARGET_SELECTOR) ?? null;

      if (hoverTarget && belongsToSameMenuScope(container, hoverTarget)) {
        hoveredTargetRef.current = hoverTarget;
        cancelGapHideTimer();
        if (activeTargetRef.current !== hoverTarget || railRef.current?.dataset.visible !== "true") {
          placeRailOnTarget(hoverTarget, true);
        }
        return;
      }

      // Events bubbling from a child submenu keep the parent trigger anchored only while actually inside it.
      if (isElementInChildSubmenu(container, rawTarget)) {
        hoveredTargetRef.current = null;
        cancelGapHideTimer();
        return;
      }

      hoveredTargetRef.current = null;
      // Fade in place after crossing intra-menu gaps/dividers rather than flying to a closing submenu trigger.
      scheduleGapHide();
    },
    [cancelGapHideTimer, containerRef, hoverEnabled, placeRailOnTarget, scheduleGapHide],
  );

  const handlePointerLeave = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      hoveredTargetRef.current = null;
      if (!hoverEnabled) return;
      const container = containerRef.current;
      const related = event.relatedTarget as Element | null;
      const openTrigger = findOpenSubmenuTrigger();
      if (
        openTrigger &&
        container &&
        (isElementInChildSubmenu(container, related) || isPointerInTriggerSubmenu(openTrigger))
      ) {
        cancelGapHideTimer();
        placeRailOnTarget(openTrigger, true);
        return;
      }
      hideRail();
    },
    [cancelGapHideTimer, containerRef, findOpenSubmenuTrigger, hideRail, hoverEnabled, placeRailOnTarget],
  );

  useLayoutEffect(() => {
    syncFallbackTarget();
  }, [openAnchorKey, hoverEnabled, syncFallbackTarget]);

  useEffect(() => {
    if (!hoverEnabled) return;
    const handleWindowExit = () => {
      hoveredTargetRef.current = null;
      hideRail();
    };
    const handleDocumentMouseLeave = (event: MouseEvent) => {
      if (!event.relatedTarget) {
        handleWindowExit();
      }
    };
    window.addEventListener("blur", handleWindowExit);
    document.addEventListener("mouseleave", handleDocumentMouseLeave);
    return () => {
      window.removeEventListener("blur", handleWindowExit);
      document.removeEventListener("mouseleave", handleDocumentMouseLeave);
    };
  }, [hideRail, hoverEnabled]);

  useEffect(() => {
    return () => {
      cancelPendingRaf();
      cancelGapHideTimer();
    };
  }, [cancelGapHideTimer, cancelPendingRaf]);

  return {
    railRef,
    hoverEnabled,
    handlePointerMove,
    handlePointerLeave,
  };
}
