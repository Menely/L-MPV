import type { SurfaceTarget, VideoBoundsTuple } from "./types";

export interface HybridBackdropManager {
  apply: (
    targets: SurfaceTarget[],
    bounds: VideoBoundsTuple | null,
    shaderConfirmed: boolean,
    vw: number,
    vh: number,
  ) => void;
  clearAll: () => void;
}

/**
 * Manages hybrid CSS backdrop attributes (`data-lg-bar="full" | "partial"`) and edge CSS variables
 * (`--lg-bar-t/b/l/r`) for slotted glass surfaces that protrude into letterbox/pillarbox regions
 * outside the active mpv `//!HOOK OUTPUT` frame.
 */
export function createHybridBackdropManager(
  root: HTMLElement,
  markSelfStyled: (node: Node) => void,
  scheduleClearSelfStyled: () => void,
): HybridBackdropManager {
  const trackedBarTargets = new Set<HTMLElement>();
  const lastBarStyleCache = new WeakMap<HTMLElement, string>();

  const clearTargetHybrid = (el: HTMLElement): void => {
    if (el.hasAttribute("data-lg-bar")) {
      el.removeAttribute("data-lg-bar");
    }
    if (el.hasAttribute("data-lg-nested")) {
      el.removeAttribute("data-lg-nested");
    }
    if (lastBarStyleCache.has(el)) {
      markSelfStyled(el);
      el.style.removeProperty("--lg-bar-t");
      el.style.removeProperty("--lg-bar-b");
      el.style.removeProperty("--lg-bar-l");
      el.style.removeProperty("--lg-bar-r");
      lastBarStyleCache.delete(el);
    }
  };

  const clearAll = (): void => {
    if (root.hasAttribute("data-lg-top-bar")) {
      root.removeAttribute("data-lg-top-bar");
    }
    trackedBarTargets.forEach((el) => clearTargetHybrid(el));
    trackedBarTargets.clear();
    scheduleClearSelfStyled();
  };

  const setBarMode = (el: HTMLElement, mode: "full" | "partial", nested: boolean): void => {
    if (el.getAttribute("data-lg-bar") !== mode) {
      el.setAttribute("data-lg-bar", mode);
    }
    if (nested) {
      if (el.getAttribute("data-lg-nested") !== "true") {
        el.setAttribute("data-lg-nested", "true");
      }
    } else if (el.hasAttribute("data-lg-nested")) {
      el.removeAttribute("data-lg-nested");
    }
  };

  return {
    clearAll,
    apply(targets, bounds, shaderConfirmed, vw, vh) {
      if (!shaderConfirmed || !bounds) {
        clearAll();
        return;
      }

      const [nl, nt, nr, nb] = bounds;
      const vL = nl * vw;
      const vT = nt * vh;
      const vR = nr * vw;
      const vB = nb * vh;

      const hasTopBar = vT > 8;
      if (hasTopBar) {
        if (root.getAttribute("data-lg-top-bar") !== "true") {
          root.setAttribute("data-lg-top-bar", "true");
        }
      } else if (root.hasAttribute("data-lg-top-bar")) {
        root.removeAttribute("data-lg-top-bar");
      }

      const hasBars = vL > 1.5 || vT > 1.5 || vw - vR > 1.5 || vh - vB > 1.5;
      if (!hasBars) {
        trackedBarTargets.forEach((el) => clearTargetHybrid(el));
        trackedBarTargets.clear();
        scheduleClearSelfStyled();
        return;
      }

      const nextTracked = new Set<HTMLElement>();
      for (const { el, rect, clipRect, nested } of targets) {
        const eL = clipRect ? Math.max(rect.left, clipRect.left) : rect.left;
        const eT = clipRect ? Math.max(rect.top, clipRect.top) : rect.top;
        const eR = clipRect ? Math.min(rect.right, clipRect.right) : rect.right;
        const eB = clipRect ? Math.min(rect.bottom, clipRect.bottom) : rect.bottom;

        const insideAll =
          eL >= vL - 1 && eR <= vR + 1 && eT >= vT - 1 && eB <= vB + 1;
        if (insideAll) {
          if (trackedBarTargets.has(el)) {
            clearTargetHybrid(el);
          }
          continue;
        }

        const outsideAll =
          eR <= vL + 1 || eL >= vR - 1 || eB <= vT + 1 || eT >= vB - 1;
        if (outsideAll) {
          nextTracked.add(el);
          setBarMode(el, "full", nested);
          if (lastBarStyleCache.has(el)) {
            markSelfStyled(el);
            el.style.removeProperty("--lg-bar-t");
            el.style.removeProperty("--lg-bar-b");
            el.style.removeProperty("--lg-bar-l");
            el.style.removeProperty("--lg-bar-r");
            lastBarStyleCache.delete(el);
          }
          continue;
        }

        const rawT = Math.max(0, Math.min(rect.height, vT - rect.top));
        const rawB = Math.max(0, Math.min(rect.height, rect.bottom - vB));
        const rawL = Math.max(0, Math.min(rect.width, vL - rect.left));
        const rawR = Math.max(0, Math.min(rect.width, rect.right - vR));

        if (rawT < 1 && rawB < 1 && rawL < 1 && rawR < 1) {
          if (trackedBarTargets.has(el)) {
            clearTargetHybrid(el);
          }
          continue;
        }

        const almostFull =
          rawT >= rect.height - 1 ||
          rawB >= rect.height - 1 ||
          rawL >= rect.width - 1 ||
          rawR >= rect.width - 1;
        if (almostFull) {
          nextTracked.add(el);
          setBarMode(el, "full", nested);
          if (lastBarStyleCache.has(el)) {
            markSelfStyled(el);
            el.style.removeProperty("--lg-bar-t");
            el.style.removeProperty("--lg-bar-b");
            el.style.removeProperty("--lg-bar-l");
            el.style.removeProperty("--lg-bar-r");
            lastBarStyleCache.delete(el);
          }
          continue;
        }

        const rawZoom = el.offsetWidth > 0 ? rect.width / el.offsetWidth : 1;
        const zoomScale = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
        const tStr = `${(rawT < 1 ? 0 : rawT / zoomScale).toFixed(1)}px`;
        const bStr = `${(rawB < 1 ? 0 : rawB / zoomScale).toFixed(1)}px`;
        const lStr = `${(rawL < 1 ? 0 : rawL / zoomScale).toFixed(1)}px`;
        const rStr = `${(rawR < 1 ? 0 : rawR / zoomScale).toFixed(1)}px`;
        const cacheKey = `${tStr}|${bStr}|${lStr}|${rStr}`;

        nextTracked.add(el);
        setBarMode(el, "partial", nested);
        if (lastBarStyleCache.get(el) !== cacheKey) {
          markSelfStyled(el);
          el.style.setProperty("--lg-bar-t", tStr);
          el.style.setProperty("--lg-bar-b", bStr);
          el.style.setProperty("--lg-bar-l", lStr);
          el.style.setProperty("--lg-bar-r", rStr);
          lastBarStyleCache.set(el, cacheKey);
        }
      }

      trackedBarTargets.forEach((el) => {
        if (!nextTracked.has(el)) {
          clearTargetHybrid(el);
        }
      });
      trackedBarTargets.clear();
      nextTracked.forEach((el) => trackedBarTargets.add(el));
      scheduleClearSelfStyled();
    },
  };
}
