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

/**
 * Collects visible glass surfaces in deterministic priority order up to `maxSlots`:
 * 1. Top-level dialogs & modals (Update, Settings, MediaInfo, Chapters, Screenshots, Subtitles Search)
 * 2. Floating menus, track popovers, preview cards, and transient OSD banners
 * 3. Persistent side panels (Settings panel, Playlist/Explorer drawer) and main control bar shells
 * 4. Decorative nested Capsule button islands (`f = 2`)
 */
export function collectGlassSurfaces(
  appContainer: HTMLElement | null,
  maxSlots: number = LIQUID_GLASS_MAX_SLOTS,
): CollectedGlassSurfaces {
  const root = appContainer ?? document.body;
  const opacityCache = new WeakMap<HTMLElement, number>();
  const seenElements = new Set<HTMLElement>();
  const surfaces: SurfaceRect[] = [];
  const targets: SurfaceTarget[] = [];

  const push = (
    el: Element | null,
    frost: number,
    dockedBottom = false,
    clipRect?: DOMRect | null,
  ): void => {
    if (surfaces.length >= maxSlots || !(el instanceof HTMLElement)) return;
    if (seenElements.has(el)) return;
    const item = collectElementSurface(el, root, frost, dockedBottom, clipRect, opacityCache);
    if (item) {
      seenElements.add(item.el);
      surfaces.push(item.surface);
      targets.push({
        el: item.el,
        rect: item.rect,
        clipRect,
        nested: frost >= 1.5,
      });
    }
  };

  // ─── Tier 1: Top-level modals & dialogs ───────────────────────────────────
  root.querySelectorAll(".update-modal-card").forEach((modal) => push(modal, 1));
  root.querySelectorAll(".update-modal-capsule").forEach((modal) => {
    modal.querySelectorAll(".update-card").forEach((card) => push(card, 1));
  });

  root.querySelectorAll(".modal--settings").forEach((modal) => {
    if (!(modal instanceof HTMLElement)) return;
    if (modal.classList.contains("modal--settings-capsule")) {
      modal.querySelectorAll(".settings-card").forEach((card) => push(card, 1));
    } else {
      push(modal, 1);
    }
  });

  root.querySelectorAll(".media-info-overlay").forEach((overlay) => {
    if (!(overlay instanceof HTMLElement)) return;
    if (overlay.classList.contains("media-info-overlay--capsule")) {
      push(overlay.querySelector(".media-info__header-left"), 1);
      push(overlay.querySelector(".media-info__tabs"), 1);
      push(overlay.querySelector(".media-info__header-actions"), 1);
      const bodyEl = overlay.querySelector<HTMLElement>(".media-info__body");
      const bodyClip = bodyEl ? bodyEl.getBoundingClientRect() : null;
      overlay
        .querySelectorAll(".media-info__section")
        .forEach((sec) => push(sec, 1, false, bodyClip));
    } else {
      push(overlay, 1);
    }
  });

  root.querySelectorAll(".chapters-modal-card").forEach((card) => {
    if (!(card instanceof HTMLElement)) return;
    if (card.classList.contains("chapters-modal-card--capsule")) {
      push(card.querySelector(".chapters-modal-header-left"), 1);
      push(card.querySelector(".chapters-modal-header-actions"), 1);
      push(card.querySelector(".chapters-list"), 1);
    } else {
      push(card, 1);
    }
  });

  root.querySelectorAll(".screenshots-modal-card").forEach((card) => {
    if (!(card instanceof HTMLElement)) return;
    if (card.classList.contains("screenshots-modal-card--capsule")) {
      push(card.querySelector(".screenshots-sidebar"), 1);
      push(card.querySelector(".screenshots-toolbar"), 1);
      push(card.querySelector(".screenshots-grid-panel"), 1);
    } else {
      push(card, 1);
    }
  });

  root.querySelectorAll(".subtitles-search-card").forEach((card) => {
    if (!(card instanceof HTMLElement)) return;
    if (card.classList.contains("subtitles-search-card--opaque")) return;
    if (card.classList.contains("subtitles-search-card--capsule")) {
      card.querySelectorAll(".subtitles-card").forEach((el) => push(el, 1));
      card
        .querySelectorAll(".subtitles-search-card__no-tracks:not(.subtitles-card)")
        .forEach((el) => push(el, 1));
      push(card.querySelector(".subtitles-search-card__bar"), 1);
      push(card.querySelector(".subtitles-search-card__list-surface"), 1);
    } else {
      push(card, 1);
    }
  });

  // Check control wrapper visibility once for Tier 2 popovers & Tier 3/4 control bar shells
  const wrapper = root.querySelector<HTMLElement>(".player-controls-wrapper");
  let wrapperVisible = false;
  if (wrapper) {
    const wrapperStyle = getComputedStyle(wrapper);
    const wrapperOpacity = parseFloat(wrapperStyle.opacity);
    wrapperVisible =
      wrapperStyle.display !== "none" &&
      wrapperStyle.visibility !== "hidden" &&
      (!Number.isFinite(wrapperOpacity) || wrapperOpacity > 0.005);
  }

  // ─── Tier 2: Context menu, track popovers, preview cards & OSD banners ────
  root.querySelectorAll(".context-menu").forEach((menu) => {
    if (!(menu instanceof HTMLElement)) return;
    if (menu.classList.contains("context-menu--capsule")) {
      menu.querySelectorAll(".context-menu__group--main").forEach((group) => push(group, 1));
      menu
        .querySelectorAll(".context-menu__submenu--capsule .context-menu__group")
        .forEach((group) => push(group, 1));
    } else {
      push(menu, 1);
      menu
        .querySelectorAll(".context-menu__submenu--solid")
        .forEach((submenu) => push(submenu, 1));
    }
  });

  if (wrapper && wrapperVisible) {
    wrapper.querySelectorAll(".track-popover").forEach((trackPopover) => {
      if (!(trackPopover instanceof HTMLElement)) return;
      if (trackPopover.classList.contains("track-popover--capsule")) {
        push(trackPopover.querySelector(".track-popover__heading"), 1);
        push(trackPopover.querySelector(".track-popover__header-actions"), 1);
        push(trackPopover.querySelector(".track-popover__disable-sub-card"), 1);
        push(trackPopover.querySelector(".track-popover__list-surface"), 1);
      } else {
        push(trackPopover, 1);
      }
    });

    wrapper.querySelectorAll(".controls-overflow").forEach((el) => push(el, 1));
    push(wrapper.querySelector(".timeline-preview-card"), 0.85);
    push(wrapper.querySelector(".waveform-activity-strip__badge"), 0.65);
  }

  root.querySelectorAll(".volume-feedback-osd, .glass-hud-pill, .frame-osd").forEach((pill) => {
    push(pill, 0.85);
  });

  root.querySelectorAll(".update-toast").forEach((toast) => {
    if (!(toast instanceof HTMLElement)) return;
    if (toast.classList.contains("update-toast--capsule")) {
      toast.querySelectorAll(".update-toast__island").forEach((island) => push(island, 1));
    } else {
      push(toast, 1);
    }
  });

  // ─── Tier 3: Persistent side panels & main control bar shells ─────────────
  root.querySelectorAll(".settings-side-panel").forEach((panel) => {
    if (!(panel instanceof HTMLElement)) return;
    if (panel.classList.contains("settings-side-panel--capsule")) {
      panel.querySelectorAll(".settings-card").forEach((card) => push(card, 1));
    } else {
      push(panel, 1);
    }
  });

  root.querySelectorAll(".playlist-drawer").forEach((drawer) => {
    if (!(drawer instanceof HTMLElement)) return;
    if (drawer.classList.contains("playlist-drawer--capsule")) {
      push(drawer.querySelector(".playlist-drawer__header-left"), 1);
      push(drawer.querySelector(".playlist-drawer__header-actions"), 1);

      const explorerHost = drawer.querySelector<HTMLElement>(".navigation-panel__explorer-host");
      const explorerVisible =
        explorerHost &&
        !explorerHost.hidden &&
        getComputedStyle(explorerHost).display !== "none";

      if (explorerVisible) {
        const explorer = explorerHost.querySelector(".explorer-panel");
        if (explorer instanceof HTMLElement) {
          push(explorer.querySelector(".explorer-panel__toolbar"), 1);
          push(explorer.querySelector(".playlist-drawer__search"), 1);
          push(explorer.querySelector(".playlist-drawer__list-surface"), 1);
        }
      } else {
        const saved = drawer.querySelector(".saved-playlists");
        if (saved instanceof HTMLElement) {
          push(saved.querySelector(".saved-playlists__source"), 1);
          push(saved.querySelector(".saved-playlists__info"), 1);
          saved.querySelectorAll(".playlist-drawer__search").forEach((el) => push(el, 1));
          saved.querySelectorAll(".playlist-drawer__list-surface").forEach((el) => push(el, 1));
        } else {
          drawer.querySelectorAll(".playlist-drawer__search").forEach((el) => push(el, 1));
          drawer.querySelectorAll(".playlist-drawer__list-surface").forEach((el) => push(el, 1));
        }
      }
    } else {
      push(drawer, 1);
    }
  });

  let capsuleRow: Element | null = null;
  if (wrapper && wrapperVisible) {
    const controls = wrapper.querySelector(".player-controls");
    if (controls instanceof HTMLElement) {
      if (controls.classList.contains("player-controls--capsule")) {
        push(controls.querySelector(".controls-island--timeline"), 1);
        controls.querySelectorAll(".controls-island--time").forEach((el) => push(el, 1));
        capsuleRow = controls.querySelector(".controls-islands-row");
        push(capsuleRow, 1);
      } else {
        const docked = controls.classList.contains("player-controls--docked");
        push(controls, 0, docked);
      }
    }

    const isCapsuleControls =
      controls?.classList.contains("player-controls--capsule") ?? false;
    push(wrapper.querySelector(".time-display--floating-center"), isCapsuleControls ? 1 : 0);
  }

  // ─── Tier 4: Decorative nested Capsule islands (`f = 2`) ──────────────────
  if (capsuleRow) {
    capsuleRow
      .querySelectorAll(".controls-island:not(.controls-island--visualizer)")
      .forEach((island) => push(island, 2));
  }

  return { surfaces, targets };
}

/** Measures the frosted top-scrim region behind `.titlebar`. */
export function collectTopBlur(appContainer: HTMLElement | null): TopBlurRect | null {
  const root = appContainer ?? document.body;
  if (root.classList.contains("app-container--empty")) return null;
  const titlebar = root.querySelector<HTMLElement>(".titlebar");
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
