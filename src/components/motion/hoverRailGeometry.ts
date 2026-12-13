export interface HoverRailRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Checks whether a candidate target should be ignored by hover-rail tracking.
 */
export function isDisabledTarget(target: HTMLElement): boolean {
  if ((target as HTMLButtonElement).disabled === true) {
    return true;
  }
  return target.getAttribute("aria-disabled") === "true";
}

/**
 * Resolves the nearest hover-rail target belonging strictly to `container`.
 */
export function resolveTargetInScope(
  container: HTMLElement,
  rawTarget: EventTarget | Element | null,
  targetSelector: string,
  scopeFilter?: (container: HTMLElement, element: Element) => boolean,
): HTMLElement | null {
  if (!(rawTarget instanceof Element)) return null;
  const candidate = rawTarget.closest<HTMLElement>(targetSelector);
  if (!candidate || !container.contains(candidate) || isDisabledTarget(candidate)) {
    return null;
  }
  if (scopeFilter && !scopeFilter(container, candidate)) {
    return null;
  }
  return candidate;
}

/**
 * Computes `target` bounds in `container` local scroll coordinates, normalizing CSS `zoom`.
 */
export function measureTargetRect(container: HTMLElement, target: HTMLElement): HoverRailRect {
  const containerRect = container.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();

  // Normalize CSS zoom while keeping transform translations in local layout pixels.
  const rawZoomX = container.offsetWidth > 0 ? containerRect.width / container.offsetWidth : 1;
  const rawZoomY = container.offsetHeight > 0 ? containerRect.height / container.offsetHeight : 1;
  const zoomX = Number.isFinite(rawZoomX) && rawZoomX > 0.1 ? rawZoomX : 1;
  const zoomY = Number.isFinite(rawZoomY) && rawZoomY > 0.1 ? rawZoomY : 1;

  return {
    left:
      (targetRect.left - containerRect.left) / zoomX - container.clientLeft + container.scrollLeft,
    top:
      (targetRect.top - containerRect.top) / zoomY - container.clientTop + container.scrollTop,
    width: targetRect.width / zoomX,
    height: targetRect.height / zoomY,
  };
}
