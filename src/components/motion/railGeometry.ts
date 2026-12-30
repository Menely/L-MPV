/**
 * Shared fractional padding-box geometry helpers for `SelectionRail` and all
 * transition engines (`slide`, `gooey`, `rubber`).
 * Every overlay (`marker`, WebGL2 canvas, Rubber `clip-path` layer) is positioned
 * relative to the rail's padding edge, so normalizing `getBoundingClientRect()`
 * by the effective CSS scale (`zoom` / ancestor `transform`) and subtracting
 * `clientLeft`/`clientTop` keeps all layers aligned to subpixel accuracy.
 */

import type { RailRect } from "./gooeyPhysics";

export interface SelectedGeometry {
  rect: RailRect;
  radiusRaw: string;
  index: number;
}

export interface RailPaddingSize {
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
}

const SELECTED_SELECTOR = '[aria-current="true"], [aria-selected="true"], [aria-pressed="true"]';

/** Reads the rail's padding-box dimensions along with effective transform/zoom scale. */
export function readRailPaddingSize(
  root: HTMLDivElement,
  rootRect: DOMRect = root.getBoundingClientRect(),
): RailPaddingSize {
  const scaleX = root.offsetWidth > 0 ? rootRect.width / root.offsetWidth : 1;
  const scaleY = root.offsetHeight > 0 ? rootRect.height / root.offsetHeight : 1;
  const width = Math.max(1, root.clientWidth, root.scrollWidth);
  const height = Math.max(1, root.clientHeight, root.scrollHeight);
  return {
    width,
    height,
    scaleX: scaleX > 0.001 && Number.isFinite(scaleX) ? scaleX : 1,
    scaleY: scaleY > 0.001 && Number.isFinite(scaleY) ? scaleY : 1,
  };
}

/** Pure coordinate conversion from viewport rects into the rail's padding-box space. */
export function toRailLocalRect(
  targetRect: { left: number; top: number; width: number; height: number },
  rootRect: { left: number; top: number },
  clientLeft: number,
  clientTop: number,
  scrollLeft: number,
  scrollTop: number,
  scaleX: number,
  scaleY: number,
  borderRadiusRaw: string,
): RailRect {
  const safeScaleX = scaleX > 0.001 ? scaleX : 1;
  const safeScaleY = scaleY > 0.001 ? scaleY : 1;
  return {
    x: (targetRect.left - rootRect.left) / safeScaleX - clientLeft + scrollLeft,
    y: (targetRect.top - rootRect.top) / safeScaleY - clientTop + scrollTop,
    w: targetRect.width / safeScaleX,
    h: targetRect.height / safeScaleY,
    r: parseFloat(borderRadiusRaw) || 0,
  };
}

/** Reads the currently selected control's fractional padding-box geometry and slot index. */
export function readSelectedGeometry(
  root: HTMLDivElement,
  isOverlayNode: (node: Node) => boolean,
): SelectedGeometry | null {
  const controls = Array.from(root.children).filter(
    (child) => !isOverlayNode(child) && !child.classList.contains("selection-rail__marker"),
  );
  const index = controls.findIndex((child) => child.matches(SELECTED_SELECTOR));
  if (index === -1) return null;

  const selected = controls[index] as HTMLElement;
  const selRect = selected.getBoundingClientRect();
  if (selRect.width <= 0 || selRect.height <= 0) return null;

  const rootRect = root.getBoundingClientRect();
  const { scaleX, scaleY } = readRailPaddingSize(root, rootRect);
  const radiusRaw = getComputedStyle(selected).borderRadius;

  return {
    rect: toRailLocalRect(
      selRect,
      rootRect,
      root.clientLeft,
      root.clientTop,
      root.scrollLeft,
      root.scrollTop,
      scaleX,
      scaleY,
      radiusRaw,
    ),
    radiusRaw,
    index,
  };
}

/** Builds a stable signature string so unchanged ResizeObserver ticks do not cancel playback. */
export function formatGeometrySignature(rect: RailRect, radiusRaw: string): string {
  return `${rect.x.toFixed(2)}|${rect.y.toFixed(2)}|${rect.w.toFixed(2)}|${rect.h.toFixed(2)}|${radiusRaw}`;
}

/** Positions the resting native marker directly in padding-box coordinates. */
export function applyMarkerRect(
  marker: HTMLSpanElement,
  rect: RailRect,
  radiusRaw: string,
  animate: boolean,
  force = false,
): void {
  const signature = formatGeometrySignature(rect, radiusRaw);
  if (!force && marker.dataset.geometry === signature) return;
  marker.style.transition = animate ? "" : "none";
  marker.style.width = `${rect.w.toFixed(2)}px`;
  marker.style.height = `${rect.h.toFixed(2)}px`;
  marker.style.borderRadius = radiusRaw;
  marker.style.transform = `translate(${rect.x.toFixed(2)}px, ${rect.y.toFixed(2)}px)`;
  marker.dataset.geometry = signature;
  marker.hidden = false;
}

/** Hides the native marker and clears its cached geometry signature. */
export function hideMarker(marker: HTMLSpanElement): void {
  marker.hidden = true;
  delete marker.dataset.geometry;
}

/** Reads the selected control and snaps/tweens the resting marker in one step. */
export function placeSelection(
  root: HTMLDivElement,
  marker: HTMLSpanElement,
  isOverlayNode: (node: Node) => boolean,
  animate: boolean,
  force = false,
): SelectedGeometry | null {
  const geometry = readSelectedGeometry(root, isOverlayNode);
  if (!geometry) {
    hideMarker(marker);
    return null;
  }
  applyMarkerRect(marker, geometry.rect, geometry.radiusRaw, animate, force);
  return geometry;
}
