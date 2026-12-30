import {
  CLIP_SELECTOR,
  CONTROLS_WRAPPER_SELECTOR,
  SURFACE_SELECTOR,
  TITLE_BAR_SELECTOR,
  surfaceProfiles,
} from "./surfaceRoles";
import {
  LIQUID_GLASS_MAX_SLOTS,
  type CollectedGlassSurfaces,
  type SurfaceRect,
  type SurfaceTarget,
  type TopBlurRect,
} from "./types";

interface CollectedElementSurface {
  surface: SurfaceRect;
  rect: DOMRect;
  el: HTMLElement;
}

function measureEffectiveOpacity(
  el: HTMLElement,
  root: HTMLElement,
  opacityCache?: WeakMap<HTMLElement, number>,
): number {
  let opacity = 1;
  let current: HTMLElement | null = el;
  while (current) {
    let localOpacity = opacityCache?.get(current);
    if (localOpacity === undefined) {
      const raw = parseFloat(getComputedStyle(current).opacity);
      localOpacity = Number.isFinite(raw) ? raw : 1;
      opacityCache?.set(current, localOpacity);
    }
    opacity *= localOpacity;
    if (opacity <= 0.005 || current === root) break;
    current = current.parentElement;
  }
  return opacity;
}

function collectElementSurface(
  el: Element | null,
  root: HTMLElement,
  frost: number,
  dockedBottom = false,
  clipRect?: DOMRect | null,
  opacityCache?: WeakMap<HTMLElement, number>,
): CollectedElementSurface | null {
  if (!(el instanceof HTMLElement)) return null;
  const style = getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return null;
  const localOpacity = parseFloat(style.opacity);
  opacityCache?.set(el, Number.isFinite(localOpacity) ? localOpacity : 1);

  const rect = el.getBoundingClientRect();
  let left = rect.left;
  let top = rect.top;
  let right = rect.right;
  let bottom = rect.bottom;
  if (clipRect) {
    left = Math.max(left, clipRect.left);
    top = Math.max(top, clipRect.top);
    right = Math.min(right, clipRect.right);
    bottom = Math.min(bottom, clipRect.bottom);
  }
  const width = right - left;
  const height = bottom - top;
  if (width <= 1 || height <= 1) return null;

  const opacity = measureEffectiveOpacity(el, root, opacityCache);
  if (opacity <= 0.005) return null;

  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);
  const layoutWidth = el.offsetWidth;
  const zoomScale = layoutWidth > 0 ? rect.width / layoutWidth : 1;
  const rawRadius = parseFloat(style.borderTopLeftRadius) || 0;
  const radiusPx = Math.min(rawRadius * zoomScale, width / 2, height / 2);

  const surface: SurfaceRect = {
    x: Number((left / vw).toFixed(5)),
    y: Number((top / vh).toFixed(5)),
    w: Number((width / vw).toFixed(5)),
    h: Number((height / vh).toFixed(5)),
    r: Number(radiusPx.toFixed(2)),
    a: Number(Math.min(1, Math.max(0, opacity)).toFixed(3)),
    f: frost,
  };
  if (dockedBottom) surface.dockedBottom = true;
  return { surface, rect, el };
}

function controlsCanContribute(wrapper: HTMLElement): boolean {
  const { display, visibility, opacity } = getComputedStyle(wrapper);
  const localOpacity = parseFloat(opacity);
  return display !== "none" && visibility !== "hidden" &&
    (!Number.isFinite(localOpacity) || localOpacity > 0.005);
}

/** Collects visible, explicitly declared surfaces in shader priority and DOM order. */
export function collectGlassSurfaces(
  appContainer: HTMLElement | null,
  maxSlots: number = LIQUID_GLASS_MAX_SLOTS,
): CollectedGlassSurfaces {
  const root = appContainer ?? document.body;
  const opacityCache = new WeakMap<HTMLElement, number>();
  const clipCache = new Map<HTMLElement, DOMRect>();
  const surfaces: SurfaceRect[] = [];
  const targets: SurfaceTarget[] = [];
  const wrapper = root.querySelector<HTMLElement>(CONTROLS_WRAPPER_SELECTOR);
  const visibleWrapper = wrapper && controlsCanContribute(wrapper) ? wrapper : null;

  const candidates = Array.from(root.querySelectorAll<HTMLElement>(SURFACE_SELECTOR)).flatMap((element) => {
    const profile = surfaceProfiles.get(element.dataset.lgSurface ?? "");
    if (!profile || (profile.controls && !visibleWrapper?.contains(element))) return [];
    return [{ element, profile }];
  });
  candidates.sort((a, b) => a.profile.priority - b.profile.priority);

  for (const { element, profile } of candidates) {
    if (surfaces.length >= maxSlots) break;
    let clipRect: DOMRect | undefined;
    if (profile.clipped) {
      const viewport = element.closest<HTMLElement>(CLIP_SELECTOR);
      if (!viewport || !root.contains(viewport)) continue;
      clipRect = clipCache.get(viewport) ?? viewport.getBoundingClientRect();
      clipCache.set(viewport, clipRect);
    }

    const item = collectElementSurface(
      element, root, profile.frost ?? 1, profile.dockedBottom, clipRect, opacityCache,
    );
    if (!item) continue;
    surfaces.push(item.surface);
    targets.push({ el: item.el, rect: item.rect, clipRect, nested: profile.nested ?? false });
  }
  return { surfaces, targets };
}

/** Measures the title bar's frosted top scrim. */
export function collectTopBlur(appContainer: HTMLElement | null): TopBlurRect | null {
  const root = appContainer ?? document.body;
  if (root.dataset.lgRoot === "idle") return null;
  const titlebar = root.querySelector<HTMLElement>(TITLE_BAR_SELECTOR);
  if (!titlebar) return null;

  const style = getComputedStyle(titlebar);
  if (style.display === "none" || style.visibility === "hidden") return null;

  const opacity = measureEffectiveOpacity(titlebar, root);
  if (opacity <= 0.005) return null;

  const rect = titlebar.getBoundingClientRect();
  const zoomScale = titlebar.offsetWidth > 0 ? rect.width / titlebar.offsetWidth : 1;
  const heightPx = 50 * zoomScale;
  if (heightPx <= 1) return null;

  const vh = Math.max(1, window.innerHeight);
  return {
    y: Number((rect.top / vh).toFixed(5)),
    h: Number((heightPx / vh).toFixed(5)),
    a: Number(Math.min(1, Math.max(0, opacity)).toFixed(3)),
  };
}

/**
 * Synchronizes `data-lg-slot="true"` exclusively on elements that hold an active GLSL slot.
 * Elements beyond `LIQUID_GLASS_MAX_SLOTS` (or when GLSL is unconfirmed) do not receive the
 * attribute, keeping their readable smoky CSS fallback backdrop.
 */
export function syncAssignedSlotAttributes(
  trackedSlots: Set<HTMLElement>,
  activeTargets: SurfaceTarget[],
  shaderConfirmed: boolean,
): void {
  if (!shaderConfirmed) {
    trackedSlots.forEach((el) => {
      if (el.hasAttribute("data-lg-slot")) {
        el.removeAttribute("data-lg-slot");
      }
    });
    trackedSlots.clear();
    return;
  }

  const nextSet = new Set<HTMLElement>();
  for (const { el } of activeTargets) {
    nextSet.add(el);
    if (el.getAttribute("data-lg-slot") !== "true") {
      el.setAttribute("data-lg-slot", "true");
    }
  }

  trackedSlots.forEach((el) => {
    if (!nextSet.has(el) && el.hasAttribute("data-lg-slot")) {
      el.removeAttribute("data-lg-slot");
    }
  });
  trackedSlots.clear();
  nextSet.forEach((el) => trackedSlots.add(el));
}
