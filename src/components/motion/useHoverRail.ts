import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type PointerEvent,
  type RefObject,
} from "react";
import { useFeatureMotionAllowed } from "./useMotionAllowed";
import {
  isDisabledTarget,
  measureTargetRect,
  resolveTargetInScope,
  type HoverRailRect,
} from "./hoverRailGeometry";

export type { HoverRailRect };

export interface UseHoverRailOptions {
  /** Container element that hosts targets and the `.hover-rail` element. */
  containerRef: RefObject<HTMLElement | null>;
  /** Selector identifying hoverable rows within `containerRef`. */
  targetSelector?: string;
  /** Optional predicate isolating targets belonging to nested hosts (e.g. submenus). */
  scopeFilter?: (container: HTMLElement, element: Element) => boolean;
  /** Optional fallback target kept highlighted when the pointer leaves (e.g. open submenu anchor). */
  fallbackTarget?: () => HTMLElement | null;
  /** Key whose change triggers layout synchronization for the active or fallback target. */
  syncKey?: unknown;
  /** Grace period (ms) before hiding when traversing non-target gaps between rows. */
  gapHideDelayMs?: number;
}

export interface UseHoverRailResult {
  railRef: RefObject<HTMLSpanElement | null>;
  hoverEnabled: boolean;
  handlePointerMove: (event: PointerEvent<HTMLElement>) => void;
  handlePointerLeave: (event: PointerEvent<HTMLElement>) => void;
  handleScroll: () => void;
}

const DEFAULT_TARGET_SELECTOR = '[data-hover-rail-target="true"]';
const DEFAULT_GAP_HIDE_DELAY_MS = 36;
const POST_HIDE_RESET_MS = 140;

/**
 * Composes `.hover-rail-host` and `.hover-rail-host--active` classes uniformly for any host container.
 */
export function hoverRailHostClass(baseClass: string, enabled: boolean): string {
  return enabled
    ? `${baseClass} hover-rail-host hover-rail-host--active`
    : `${baseClass} hover-rail-host`;
}

function formatRectSignature(rect: HoverRailRect): string {
  return `${rect.left}|${rect.top}|${rect.width}|${rect.height}`;
}

function applyRectGeometry(rail: HTMLSpanElement, rect: HoverRailRect): void {
  rail.style.width = `${rect.width}px`;
  rail.style.height = `${rect.height}px`;
  rail.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
}

function resetRailGeometry(rail: HTMLSpanElement): void {
  rail.style.width = "0px";
  rail.style.height = "0px";
  rail.style.transform = "translate3d(0px, 0px, 0)";
}

/**
 * Animates a single backdrop highlight rail between hovered rows inside a menu,
 * popover, or scrollable list without React re-renders on pointer movement.
 */
export function useHoverRail({
  containerRef,
  targetSelector = DEFAULT_TARGET_SELECTOR,
  scopeFilter,
  fallbackTarget,
  syncKey,
  gapHideDelayMs = DEFAULT_GAP_HIDE_DELAY_MS,
}: UseHoverRailOptions): UseHoverRailResult {
  const railRef = useRef<HTMLSpanElement | null>(null);
  const hoverEnabled = useFeatureMotionAllowed("hoverRail");
  const hoverEnabledRef = useRef(hoverEnabled);
  hoverEnabledRef.current = hoverEnabled;

  const targetSelectorRef = useRef(targetSelector);
  targetSelectorRef.current = targetSelector;
  const scopeFilterRef = useRef(scopeFilter);
  scopeFilterRef.current = scopeFilter;
  const fallbackTargetRef = useRef(fallbackTarget);
  fallbackTargetRef.current = fallbackTarget;

  const activeTargetRef = useRef<HTMLElement | null>(null);
  const isFallbackActiveRef = useRef(false);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const isVisibleRef = useRef(false);
  const geometrySignatureRef = useRef("");

  const revealFrameRef = useRef<number | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const gapHideTimerRef = useRef<number | null>(null);
  const postHideResetTimerRef = useRef<number | null>(null);

  const clearPendingTimers = useCallback(() => {
    if (gapHideTimerRef.current !== null) {
      window.clearTimeout(gapHideTimerRef.current);
      gapHideTimerRef.current = null;
    }
    if (postHideResetTimerRef.current !== null) {
      window.clearTimeout(postHideResetTimerRef.current);
      postHideResetTimerRef.current = null;
    }
    if (revealFrameRef.current !== null) {
      window.cancelAnimationFrame(revealFrameRef.current);
      revealFrameRef.current = null;
    }
  }, []);

  const hideRail = useCallback(
    (immediate = false) => {
      clearPendingTimers();
      activeTargetRef.current = null;
      isFallbackActiveRef.current = false;
      isVisibleRef.current = false;
      geometrySignatureRef.current = "";

      const rail = railRef.current;
      if (!rail) return;

      if (immediate) {
        rail.style.transition = "none";
        rail.style.opacity = "0";
        resetRailGeometry(rail);
        return;
      }

      rail.style.transition = "";
      rail.style.opacity = "0";
      postHideResetTimerRef.current = window.setTimeout(() => {
        postHideResetTimerRef.current = null;
        if (!isVisibleRef.current && !activeTargetRef.current && railRef.current) {
          railRef.current.style.transition = "none";
          resetRailGeometry(railRef.current);
        }
      }, POST_HIDE_RESET_MS);
    },
    [clearPendingTimers],
  );

  const showTarget = useCallback(
    (target: HTMLElement, isFallback = false) => {
      const container = containerRef.current;
      const rail = railRef.current;
      if (!container || !rail || !hoverEnabledRef.current || !container.contains(target)) {
        hideRail(true);
        return;
      }

      clearPendingTimers();
      const rect = measureTargetRect(container, target);
      if (rect.width <= 0 || rect.height <= 0) {
        hideRail(true);
        return;
      }

      const signature = formatRectSignature(rect);
      activeTargetRef.current = target;
      isFallbackActiveRef.current = isFallback;

      if (!isVisibleRef.current) {
        rail.style.transition = "none";
        rail.style.opacity = "0";
        applyRectGeometry(rail, rect);
        geometrySignatureRef.current = signature;
        // Flush snapped geometry before enabling CSS transitions so the rail fades in
        // directly on the entered row instead of flying in from (0, 0).
        void rail.offsetWidth;
        revealFrameRef.current = window.requestAnimationFrame(() => {
          revealFrameRef.current = null;
          if (
            !hoverEnabledRef.current ||
            activeTargetRef.current !== target ||
            railRef.current !== rail
          ) {
            return;
          }
          rail.style.transition = "";
          rail.style.opacity = "1";
          isVisibleRef.current = true;
        });
        return;
      }

      rail.style.transition = "";
      rail.style.opacity = "1";
      if (geometrySignatureRef.current !== signature) {
        geometrySignatureRef.current = signature;
        applyRectGeometry(rail, rect);
      }
    },
    [clearPendingTimers, containerRef, hideRail],
  );

  const syncWithFallbackOrHide = useCallback(
    (immediate = false) => {
      const fallback = fallbackTargetRef.current?.() ?? null;
      if (fallback) {
        showTarget(fallback, true);
      } else {
        hideRail(immediate);
      }
    },
    [hideRail, showTarget],
  );

  const syncTargetUnderPointer = useCallback((): boolean => {
    const container = containerRef.current;
    const pointer = lastPointerRef.current;
    if (!container || !pointer || !hoverEnabledRef.current) {
      return false;
    }
    const hit = document.elementFromPoint(pointer.x, pointer.y);
    const target = resolveTargetInScope(
      container,
      hit,
      targetSelectorRef.current,
      scopeFilterRef.current,
    );
    if (target) {
      showTarget(target, false);
      return true;
    }
    return false;
  }, [containerRef, showTarget]);

  const handlePointerMove = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (!hoverEnabledRef.current) return;
      const container = containerRef.current;
      if (!container) return;

      lastPointerRef.current = { x: event.clientX, y: event.clientY };

      const target = resolveTargetInScope(
        container,
        event.target,
        targetSelectorRef.current,
        scopeFilterRef.current,
      );

      if (target) {
        if (gapHideTimerRef.current !== null) {
          window.clearTimeout(gapHideTimerRef.current);
          gapHideTimerRef.current = null;
        }
        if (target !== activeTargetRef.current || isFallbackActiveRef.current) {
          showTarget(target, false);
        }
        return;
      }

      if (gapHideTimerRef.current !== null) {
        window.clearTimeout(gapHideTimerRef.current);
      }
      gapHideTimerRef.current = window.setTimeout(() => {
        gapHideTimerRef.current = null;
        syncWithFallbackOrHide(false);
      }, gapHideDelayMs);
    },
    [containerRef, gapHideDelayMs, showTarget, syncWithFallbackOrHide],
  );

  const handlePointerLeave = useCallback(
    (_event: PointerEvent<HTMLElement>) => {
      lastPointerRef.current = null;
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current);
        scrollFrameRef.current = null;
      }
      syncWithFallbackOrHide(false);
    },
    [syncWithFallbackOrHide],
  );

  const handleScroll = useCallback(() => {
    if (!hoverEnabledRef.current || !lastPointerRef.current) return;
    if (scrollFrameRef.current !== null) return;

    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      if (!syncTargetUnderPointer()) {
        syncWithFallbackOrHide(false);
      }
    });
  }, [syncTargetUnderPointer, syncWithFallbackOrHide]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!hoverEnabled || !container) {
      lastPointerRef.current = null;
      hideRail(true);
      return;
    }

    const active = activeTargetRef.current;
    if (active && !isFallbackActiveRef.current) {
      if (!container.contains(active) || isDisabledTarget(active)) {
        if (!syncTargetUnderPointer()) {
          syncWithFallbackOrHide(true);
        }
      } else {
        showTarget(active, false);
      }
      return;
    }

    syncWithFallbackOrHide(false);
  }, [
    containerRef,
    hideRail,
    hoverEnabled,
    showTarget,
    syncKey,
    syncTargetUnderPointer,
    syncWithFallbackOrHide,
  ]);

  useEffect(() => {
    const container = containerRef.current;
    if (!hoverEnabled || !container || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(() => {
      const active = activeTargetRef.current;
      if (active && container.contains(active) && !isDisabledTarget(active)) {
        showTarget(active, isFallbackActiveRef.current);
      }
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [containerRef, hoverEnabled, showTarget, syncKey]);

  useEffect(() => {
    if (!hoverEnabled) return;

    const handleGlobalDismiss = () => {
      lastPointerRef.current = null;
      syncWithFallbackOrHide(false);
    };

    window.addEventListener("blur", handleGlobalDismiss);
    document.addEventListener("mouseleave", handleGlobalDismiss);
    return () => {
      window.removeEventListener("blur", handleGlobalDismiss);
      document.removeEventListener("mouseleave", handleGlobalDismiss);
    };
  }, [hoverEnabled, syncWithFallbackOrHide]);

  useEffect(() => {
    return () => {
      clearPendingTimers();
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current);
        scrollFrameRef.current = null;
      }
    };
  }, [clearPendingTimers]);

  return useMemo(
    () => ({
      railRef,
      hoverEnabled,
      handlePointerMove,
      handlePointerLeave,
      handleScroll,
    }),
    [hoverEnabled, handlePointerMove, handlePointerLeave, handleScroll],
  );
}
