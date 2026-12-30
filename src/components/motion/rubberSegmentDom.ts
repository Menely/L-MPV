import { getRailTravelDistance, type RailRect } from "./gooeyPhysics";
import { readRailPaddingSize } from "./railGeometry";
import { RubberSegmentSimulation } from "./rubberSegmentPhysics";

export const RUBBER_OVERLAY_CLASS = "selection-rail__rubber-overlay";

export interface RubberAnimationHandle {
  play: (from: RailRect, to: RailRect, slotSpan: number) => boolean;
  cancel: (restoreMarker: boolean) => void;
  currentRect: () => RailRect | null;
  dispose: () => void;
}

function writeClippedGeometry(
  overlay: HTMLSpanElement,
  rect: RailRect,
  padW: number,
  padH: number,
): void {
  const top = Math.max(0, rect.y);
  const left = Math.max(0, rect.x);
  const right = Math.max(0, padW - (rect.x + rect.w));
  const bottom = Math.max(0, padH - (rect.y + rect.h));
  const radius = Math.max(0, rect.r);
  overlay.style.clipPath = `inset(${top.toFixed(2)}px ${right.toFixed(2)}px ${bottom.toFixed(2)}px ${left.toFixed(2)}px round ${radius.toFixed(2)}px)`;
}

/**
 * Animates React Bits RubberSegment motion on an isolated padding-box overlay via
 * GPU-composited `clip-path: inset(...)` while the native `.selection-rail__marker`
 * remains parked at the exact target rect (hidden during flight).
 * Uses `readRailPaddingSize()` so borders, fractional grid widths, and CSS `zoom`
 * stay pixel-exact with zero end-of-animation resize pop.
 */
export function createRubberAnimationHandle(
  root: HTMLDivElement,
  marker: HTMLSpanElement,
): RubberAnimationHandle {
  const sim = new RubberSegmentSimulation();
  let overlay: HTMLSpanElement | null = null;
  let rafId = 0;
  let activeRect: RailRect | null = null;
  let padW = 0;
  let padH = 0;

  const ensureOverlay = (): HTMLSpanElement => {
    if (overlay) return overlay;
    const node = document.createElement("span");
    node.className = RUBBER_OVERLAY_CLASS;
    node.setAttribute("aria-hidden", "true");
    node.style.display = "none";
    root.insertBefore(node, marker);
    overlay = node;
    return node;
  };

  const stop = (restoreMarker: boolean): void => {
    if (rafId !== 0) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (overlay) {
      overlay.style.display = "none";
      overlay.style.willChange = "auto";
    }
    if (restoreMarker) {
      marker.style.opacity = "";
    }
    activeRect = null;
  };

  const tick = (nowMs: number): void => {
    rafId = 0;
    if (!overlay) {
      stop(true);
      return;
    }
    const snap = sim.step(nowMs);
    activeRect = snap.rect;
    if (snap.settled) {
      stop(true);
      return;
    }
    writeClippedGeometry(overlay, snap.rect, padW, padH);
    rafId = window.requestAnimationFrame(tick);
  };

  return {
    currentRect() {
      return activeRect;
    },

    cancel(restoreMarker: boolean) {
      stop(restoreMarker);
    },

    play(from, to, slotSpan) {
      if (getRailTravelDistance(from, to) < 2 || from.w <= 1 || from.h <= 1 || to.w <= 1 || to.h <= 1) {
        stop(true);
        return false;
      }
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }

      const paddingSize = readRailPaddingSize(root);
      padW = paddingSize.width;
      padH = paddingSize.height;
      activeRect = from;

      const node = ensureOverlay();
      node.style.width = `${padW}px`;
      node.style.height = `${padH}px`;

      const nowMs = performance.now();
      sim.start(from, to, slotSpan, nowMs);
      const initialSnap = sim.step(nowMs);
      activeRect = initialSnap.rect;

      if (initialSnap.settled) {
        stop(true);
        return false;
      }

      // Compute clip-path before revealing the overlay so it is never painted unclipped.
      node.style.willChange = "clip-path";
      writeClippedGeometry(node, initialSnap.rect, padW, padH);
      marker.style.opacity = "0";
      node.style.display = "block";
      rafId = window.requestAnimationFrame(tick);
      return true;
    },

    dispose() {
      stop(true);
      if (overlay && overlay.parentNode) {
        overlay.parentNode.removeChild(overlay);
      }
      overlay = null;
    },
  };
}
