import { useEffect, useRef } from "react";
import { CLOSE_BUFFER_MS, T_PANEL_MS } from "../../utils/animationUtils";
import {
  GLASS_OPTICS_CHANGED_EVENT,
  INTERFACE_THEME_CHANGED_EVENT,
  SETTINGS_CHANGED_EVENT,
} from "../events";
import { createHybridBackdropManager } from "./hybridBackdrop";
import {
  getGlassBlur,
  getGlassDispersion,
  getGlassRefraction,
  getGlassTint,
  getGlassTintShaderParams,
  getPlayerTheme,
} from "./preferences";
import {
  collectGlassSurfaces,
  collectTopBlur,
  syncAssignedSlotAttributes,
} from "./surfaceCollector";
import {
  createLiquidGlassSyncController,
  type LiquidGlassSyncController,
} from "./syncController";
import { createLiquidGlassTransport } from "./transport";
import type { LiquidGlassDomStatus, SurfaceTarget } from "./types";

interface Props {
  /** Liquid Glass theme is active and a media file is playing. */
  enabled: boolean;
  /** Control bar should currently be visible (not idle). */
  visible: boolean;
  /** Whether mpv video output is ready (triggers re-sync right after file open). */
  videoReady?: boolean;
  /** Current media file path. */
  mediaPath?: string;
}

const ANIMATION_TRACK_MS = T_PANEL_MS + CLOSE_BUFFER_MS + 120;

const sharedTransport = createLiquidGlassTransport();

let immediateFlushCallback: (() => void) | null = null;
let animationFlushCallback: ((durationMs?: number) => void) | null = null;

/**
 * Immediately synchronizes glass surface coordinates with mpv
 * (used during rapid movement of the timeline preview card).
 */
export function notifyLiquidGlassSync(): void {
  immediateFlushCallback?.();
}

/**
 * Starts per-frame geometry and opacity tracking for the duration of a JS/WAAPI animation
 * (used by MotionSurface when opening and closing popovers and panels).
 */
export function notifyLiquidGlassAnimation(durationMs = 280): void {
  animationFlushCallback?.(durationMs);
}

// Ignore high-frequency mutations of progress bar, timeline thumb, time counter, and visualizer
// to avoid spinning an unnecessary 144Hz RAF loop during steady playback.
function isHighFrequencyPlaybackMutation(record: MutationRecord): boolean {
  const target =
    record.target instanceof HTMLElement ? record.target : record.target.parentElement;
  if (!target) return true;
  if (
    target.closest(
      ".timeline__track, .timeline__segments, .timeline__thumb, .volume-slider, .audio-visualizer, .media-info__sparkline, .screenshots-icon-btn__spin",
    )
  ) {
    return true;
  }
  if (
    record.type === "childList" &&
    target.closest(".time-display, .media-info__value, .volume-slider__value")
  ) {
    return true;
  }
  if (
    record.type === "attributes" &&
    target.classList.contains("playlist-item__progress-fill")
  ) {
    return true;
  }
  return false;
}

// Ignore inner-content mutations inside already-tracked glass surfaces that only scroll
// or toggle local controls without changing outer window bounds directly.
function isInnerScrollContentMutation(record: MutationRecord): boolean {
  const target =
    record.target instanceof HTMLElement ? record.target : record.target.parentElement;
  if (!target) return false;
  return Boolean(
    target.closest(
      ".settings-accordion__body, .cmenu-editor__list, .cmenu-editor__available-list, .chapters-list, .subtitles-search-card__list, .playlist-drawer__content, .explorer-panel__entries, .saved-playlists__entries, .screenshots-sidebar__list, .screenshots-grid-scroll, .screenshots-subfolders-strip, .screenshots-viewer",
    ),
  );
}

/**
 * Synchronizes geometry of visible React glass surfaces with the Liquid Glass GLSL shader in mpv,
 * attributing active GLSL slots (`data-lg-slot="true"`) and falling back to CSS glass where needed.
 */
export function LiquidGlassSync({
  enabled,
  visible,
  videoReady = false,
  mediaPath = "",
}: Props) {
  const animateUntilRef = useRef(0);
  const wasActiveRef = useRef(false);
  const controllerRef = useRef<LiquidGlassSyncController | null>(null);
  const initialSessionRef = useRef({ mediaPath, videoReady });
  initialSessionRef.current = { mediaPath, videoReady };

  useEffect(() => {
    const root = document.documentElement;

    if (!enabled) {
      controllerRef.current = null;
      sharedTransport.cancelPending();
      root.removeAttribute("data-liquid-glass-active");
      root.removeAttribute("data-lg-top-bar");
      if (getPlayerTheme() === "glass") {
        root.setAttribute("data-interface-theme", "glass");
        root.style.setProperty(
          "--glass-tint-rgb",
          getGlassTintShaderParams(getGlassTint()).fallbackRgb,
        );
      } else {
        root.removeAttribute("data-interface-theme");
        root.style.removeProperty("--glass-tint-rgb");
      }
      if (wasActiveRef.current) {
        wasActiveRef.current = false;
        sharedTransport.send({
          active: false,
          blur: 0,
          viewportH: 0,
          surfaces: [],
        });
      }
      return;
    }

    const trackedSlotElements = new Set<HTMLElement>();
    const selfStyledNodes = new Set<Node>();
    let clearSelfStyledScheduled = false;

    const markSelfStyled = (node: Node): void => {
      selfStyledNodes.add(node);
    };

    const scheduleClearSelfStyled = (): void => {
      if (selfStyledNodes.size === 0 || clearSelfStyledScheduled) return;
      clearSelfStyledScheduled = true;
      queueMicrotask(() => {
        clearSelfStyledScheduled = false;
        selfStyledNodes.clear();
      });
    };

    const hybridManager = createHybridBackdropManager(
      root,
      markSelfStyled,
      scheduleClearSelfStyled,
    );

    wasActiveRef.current = true;
    root.setAttribute("data-interface-theme", "glass");
    if (root.getAttribute("data-liquid-glass-active") !== "true") {
      root.setAttribute("data-liquid-glass-active", "pending");
    }

    let disposed = false;
    let rafId = 0;
    let boundsRefreshTimer = 0;
    let settingsCoalesceScheduled = false;
    let lastTintRgbApplied = "";
    let lastCollectedTargets: SurfaceTarget[] = [];

    const setDomStatus = (status: LiquidGlassDomStatus): void => {
      if (root.getAttribute("data-liquid-glass-active") !== status) {
        root.setAttribute("data-liquid-glass-active", status);
      }
    };

    const controller = createLiquidGlassSyncController({
      transport: sharedTransport,
      scheduleTimer: (fn, delayMs) => window.setTimeout(fn, delayMs),
      clearTimer: (id) => window.clearTimeout(id),
      onStatusChange: (status) => {
        if (disposed) return;
        setDomStatus(status);
        if (status !== "true") {
          syncAssignedSlotAttributes(trackedSlotElements, [], false);
          hybridManager.clearAll();
        }
      },
      onBoundsChange: (bounds, forceReapply) => {
        if (disposed || !forceReapply) return;
        const confirmed = controller.isShaderConfirmed();
        if (!confirmed) {
          syncAssignedSlotAttributes(trackedSlotElements, [], false);
          hybridManager.clearAll();
          return;
        }
        syncAssignedSlotAttributes(trackedSlotElements, lastCollectedTargets, true);
        hybridManager.apply(
          lastCollectedTargets,
          bounds,
          true,
          Math.max(1, window.innerWidth),
          Math.max(1, window.innerHeight),
        );
      },
      onRetryWake: (trackMs) => {
        if (disposed) return;
        syncNow();
        scheduleFrame(trackMs);
      },
      onErrorLog: (error) => {
        console.warn("Liquid Glass sync:", error);
      },
    });
    controller.updateMediaSession(
      initialSessionRef.current.mediaPath,
      initialSessionRef.current.videoReady,
    );
    controllerRef.current = controller;

    // Cache optics preferences so per-frame animation flushes avoid repeated localStorage reads.
    const readOptics = () => {
      const { fallbackRgb, ...tint } = getGlassTintShaderParams(getGlassTint());
      return {
        blur: getGlassBlur(),
        refraction: getGlassRefraction(),
        dispersion: getGlassDispersion(),
        fallbackRgb,
        tint,
      };
    };
    let cachedOptics = readOptics();

    const flush = (): void => {
      if (disposed) return;
      const appContainer = document.querySelector<HTMLElement>(".app-container");
      const { surfaces, targets } = collectGlassSurfaces(appContainer);
      lastCollectedTargets = targets;
      const topBlur = collectTopBlur(appContainer);
      if (cachedOptics.fallbackRgb !== lastTintRgbApplied) {
        lastTintRgbApplied = cachedOptics.fallbackRgb;
        root.style.setProperty("--glass-tint-rgb", cachedOptics.fallbackRgb);
      }
      const viewportW = Math.max(1, window.innerWidth);
      const viewportH = Math.max(1, window.innerHeight);

      const confirmed = controller.isShaderConfirmed();
      syncAssignedSlotAttributes(trackedSlotElements, lastCollectedTargets, confirmed);
      hybridManager.apply(
        lastCollectedTargets,
        controller.currentVideoBounds(),
        confirmed,
        viewportW,
        viewportH,
      );

      controller.pushSnapshot({
        active: true,
        blur: cachedOptics.blur,
        refraction: cachedOptics.refraction,
        dispersion: cachedOptics.dispersion,
        viewportW,
        viewportH,
        dpr: Number((window.devicePixelRatio || 1).toFixed(4)),
        surfaces,
        topBlur,
        tint: cachedOptics.tint,
      });
    };

    const tick = (): void => {
      rafId = 0;
      if (disposed) return;
      flush();
      if (performance.now() < animateUntilRef.current) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const scheduleFrame = (durationMs = 0): void => {
      if (disposed) return;
      if (durationMs > 0) {
        animateUntilRef.current = Math.max(
          animateUntilRef.current,
          performance.now() + durationMs,
        );
      }
      if (!rafId) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const syncNow = (): void => {
      if (disposed) return;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      flush();
      if (performance.now() < animateUntilRef.current && !rafId) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const scheduleAnimation = (durationMs = ANIMATION_TRACK_MS): void => {
      scheduleFrame(durationMs);
    };
    immediateFlushCallback = syncNow;
    animationFlushCallback = scheduleAnimation;

    const resizeTimers: number[] = [];
    const clearResizeTimers = (): void => {
      while (resizeTimers.length > 0) {
        const id = resizeTimers.pop();
        if (id !== undefined) window.clearTimeout(id);
      }
    };

    const handleTransition = (): void => scheduleFrame(ANIMATION_TRACK_MS);
    const handleTransitionEnd = (): void => {
      syncNow();
      scheduleFrame(48);
    };

    // Coalesce bursty settings/tint/optics events occurring within the same microtask turn.
    const handleSettings = (): void => {
      if (settingsCoalesceScheduled) return;
      settingsCoalesceScheduled = true;
      queueMicrotask(() => {
        settingsCoalesceScheduled = false;
        if (disposed) return;
        cachedOptics = readOptics();
        controller.invalidate({ resetRetries: true });
        syncNow();
        scheduleFrame(ANIMATION_TRACK_MS);
      });
    };

    const handleResize = (): void => {
      controller.invalidate({ forceBounds: true, resetRetries: true });
      syncNow();
      scheduleFrame(ANIMATION_TRACK_MS);
      clearResizeTimers();
      // During DWMWA_CLOAK (fullscreen transition, 85 ms) requestAnimationFrame is paused,
      // so duplicate the geometry push via setTimeout inside the cloak window and right after it.
      for (const delay of [20, 50, 90, 145]) {
        resizeTimers.push(
          window.setTimeout(() => {
            if (!disposed) {
              controller.invalidate({ forceBounds: true });
              syncNow();
            }
          }, delay),
        );
      }
    };

    const handleVideoBoundsChanged = (): void => {
      controller.invalidate({ forceBounds: true, resetRetries: true });
      syncNow();
      scheduleFrame(160);
      window.clearTimeout(boundsRefreshTimer);
      boundsRefreshTimer = window.setTimeout(() => {
        if (!disposed) {
          controller.invalidate({ forceBounds: true });
          syncNow();
        }
      }, 65);
    };

    const wrapper = document.querySelector<HTMLElement>(".player-controls-wrapper");
    const titlebar = document.querySelector<HTMLElement>(".titlebar");
    const appContainer = document.querySelector<HTMLElement>(".app-container");

    const resizeObserver = new ResizeObserver(() => {
      syncNow();
      scheduleFrame(160);
    });
    if (appContainer) resizeObserver.observe(appContainer);
    if (wrapper) {
      resizeObserver.observe(wrapper);
      const controls = wrapper.querySelector(".player-controls");
      if (controls) resizeObserver.observe(controls);
      wrapper.addEventListener("transitionrun", handleTransition);
      wrapper.addEventListener("transitionstart", handleTransition);
      wrapper.addEventListener("animationstart", handleTransition);
      wrapper.addEventListener("transitionend", handleTransitionEnd);
      wrapper.addEventListener("animationend", handleTransitionEnd);
    }
    if (titlebar) {
      resizeObserver.observe(titlebar);
      titlebar.addEventListener("transitionrun", handleTransition);
      titlebar.addEventListener("transitionstart", handleTransition);
      titlebar.addEventListener("transitionend", handleTransitionEnd);
    }

    const handleScroll = (): void => scheduleFrame(0);
    if (appContainer) {
      appContainer.addEventListener("scroll", handleScroll, { capture: true, passive: true });
    }

    const mutationObserver = new MutationObserver((records) => {
      let needsAnimationTrack = false;
      let needsSingleFrameSync = false;
      for (const record of records) {
        if (
          record.type === "attributes" &&
          record.attributeName === "style" &&
          selfStyledNodes.has(record.target)
        ) {
          continue;
        }
        if (isHighFrequencyPlaybackMutation(record)) {
          continue;
        }
        if (isInnerScrollContentMutation(record)) {
          if (record.type === "childList") {
            needsSingleFrameSync = true;
          }
          continue;
        }
        needsAnimationTrack = true;
        break;
      }
      if (needsAnimationTrack) {
        scheduleFrame(ANIMATION_TRACK_MS);
      } else if (needsSingleFrameSync) {
        scheduleFrame(0);
      }
    });
    const observeRoot = appContainer ?? wrapper;
    if (observeRoot) {
      mutationObserver.observe(observeRoot, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          "class",
          "style",
          "hidden",
          "data-motion-surface",
          "inert",
          "aria-hidden",
          "aria-selected",
        ],
      });
    }

    const settingsEvents = [
      SETTINGS_CHANGED_EVENT,
      GLASS_OPTICS_CHANGED_EVENT,
      INTERFACE_THEME_CHANGED_EVENT,
      "l-mpv-glass-tint-changed",
      "l-mpv-ui-scale-changed",
      "l-mpv-ui-radius-changed",
      "l-mpv-ui-font-changed",
      "l-mpv-timeline-layout-changed",
      "l-mpv-control-bar-style-changed",
      "l-mpv-visible-buttons-changed",
    ];
    settingsEvents.forEach((evt) => window.addEventListener(evt, handleSettings));
    window.addEventListener("l-mpv-video-bounds-changed", handleVideoBoundsChanged);
    window.addEventListener("resize", handleResize);

    syncNow();
    scheduleFrame(ANIMATION_TRACK_MS);

    return () => {
      disposed = true;
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
      controller.dispose();
      syncAssignedSlotAttributes(trackedSlotElements, [], false);
      hybridManager.clearAll();
      if (immediateFlushCallback === syncNow) {
        immediateFlushCallback = null;
      }
      if (animationFlushCallback === scheduleAnimation) {
        animationFlushCallback = null;
      }
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(boundsRefreshTimer);
      clearResizeTimers();
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      settingsEvents.forEach((evt) => window.removeEventListener(evt, handleSettings));
      window.removeEventListener("l-mpv-video-bounds-changed", handleVideoBoundsChanged);
      window.removeEventListener("resize", handleResize);
      if (appContainer) {
        appContainer.removeEventListener("scroll", handleScroll, { capture: true });
      }
      if (wrapper) {
        wrapper.removeEventListener("transitionrun", handleTransition);
        wrapper.removeEventListener("transitionstart", handleTransition);
        wrapper.removeEventListener("animationstart", handleTransition);
        wrapper.removeEventListener("transitionend", handleTransitionEnd);
        wrapper.removeEventListener("animationend", handleTransitionEnd);
      }
      if (titlebar) {
        titlebar.removeEventListener("transitionrun", handleTransition);
        titlebar.removeEventListener("transitionstart", handleTransition);
        titlebar.removeEventListener("transitionend", handleTransitionEnd);
      }
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    controllerRef.current?.updateMediaSession(mediaPath, videoReady);
    notifyLiquidGlassSync();
    notifyLiquidGlassAnimation(ANIMATION_TRACK_MS);
  }, [enabled, visible, videoReady, mediaPath]);

  return null;
}
