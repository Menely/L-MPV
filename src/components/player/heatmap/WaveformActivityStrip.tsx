import { glassSurface } from "../../../theme/liquidGlass/surfaceRoles";
/**
 * Cinematic timeline Activity Heatmap Strip component.
 *
 * Acts as a contextual satellite HUD layer floating above
 * the bottom control bar pill or embedded in the timeline.
 * Displays physical acoustic relief (RMS/Peak dBFS) or video bitrate.
 *
 * Architectural highlights:
 * - Single background analysis queue with in-flight request deduplication.
 * - Accounts for the active embedded or external audio track when extracting metrics.
 * - Canvas binding via React callback ref with isolated ResizeObserver.
 * - Race protection and stale task cancellation via Generation ID.
 * - Honest status display: "Analyzing...", "No video stream", "Metric unavailable".
 */

import React, { useRef, useEffect, useLayoutEffect, useState, useCallback, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { usePlayerState, usePlayerProgress } from "../../../contexts/PlayerStateContext";
import { useTranslation } from "../../../i18n/LanguageContext";
import { createHeatmapDisplayCache } from "./heatmapDisplay";
import { getVisualizerConfig } from "../AudioVisualizer";
import { notifyLiquidGlassSync } from "../../../theme/liquidGlass/LiquidGlassSync";
import {
  timelineScrubSync,
  TimelineScrubState,
  resolveWaveformRenderPosition,
} from "../../../utils/timelineScrubSync";
import {
  resolveHeatmapHoverMetrics,
  HeatmapHoverMetrics,
} from "./heatmapHoverUtils";
import {
  HeatmapConfig,
  HeatmapPlacement,
  HeatmapDataResponse,
  getHeatmapConfig,
  HEATMAP_CONFIG_CHANGED_EVENT,
} from "./heatmapTypes";
import {
  WaveformMetrics,
  WaveformThemeColors,
  getWaveformThemeColors,
  updateCanvasMetrics,
  renderWaveformToCanvas,
} from "./waveformDrawer";
import { isStaticImageMedia } from "./staticMedia";
import {
  WAVEFORM_STORAGE_KEY,
  isWaveformEnabled,
  setWaveformEnabled,
  preloadWaveform,
  clearAllWaveformCaches,
} from "./waveformCacheClient";

export {
  WAVEFORM_STORAGE_KEY,
  isWaveformEnabled,
  setWaveformEnabled,
  preloadWaveform,
  clearAllWaveformCaches,
};

/**
 * Computes normalized relative cursor coordinate (0..1) inside the strip container.
 */
function calcPointerRatio(clientX: number, container: HTMLDivElement | null): number | null {
  if (!container) return null;
  const rect = container.getBoundingClientRect();
  if (rect.width <= 0) return null;
  return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
}

export interface WaveformActivityStripProps {
  /** External flag for timeline hover or seeking */
  isTimelineHovered?: boolean;
  /** Callback when hovering directly over the heatmap strip */
  onHoverChange?: (hovered: boolean) => void;
  /** Position of the active audio visualizer */
  visualizerPlacement?: string;
  /** Forced override for strip placement */
  placementOverride?: HeatmapPlacement;
  /** Optional extra CSS class */
  className?: string;
}

type LoadingStatus = "idle" | "loading" | "ready" | "error";
type ErrorKind = "no_video" | "generic" | null;

export const WaveformActivityStrip: React.FC<WaveformActivityStripProps> = React.memo(({
  isTimelineHovered = false,
  onHoverChange,
  visualizerPlacement,
  placementOverride,
  className = "",
}) => {
  const { dict, locale } = useTranslation();
  const { mediaInfo, seekTo, tracks } = usePlayerState();
  const { position, duration } = usePlayerProgress();

  const [heatmapConfig, setHeatmapConfig] = useState<HeatmapConfig>(() => getHeatmapConfig());
  const [heatmapResponse, setHeatmapResponse] = useState<HeatmapDataResponse | null>(null);
  const [samples, setSamples] = useState<number[] | null>(null);
  const [loadingStatus, setLoadingStatus] = useState<LoadingStatus>("idle");
  const [errorKind, setErrorKind] = useState<ErrorKind>(null);
  const [isVisualizerAbove, setIsVisualizerAbove] = useState<boolean>(() => {
    const cfg = getVisualizerConfig();
    return cfg.enabled && cfg.placement === "above_timeline";
  });
  const [isSelfHovered, setIsSelfHovered] = useState<boolean>(false);
  const [isTimelineScrubbing, setIsTimelineScrubbing] = useState<boolean>(
    () => timelineScrubSync.getSnapshot().active
  );
  const [isHoldingVisibility, setIsHoldingVisibility] = useState<boolean>(false);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const [retryCount, setRetryCount] = useState<number>(0);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const metricsRef = useRef<WaveformMetrics | null>(null);
  const themeColorsRef = useRef<WaveformThemeColors>({
    accentColor: "#3b82f6",
    accentRgb: "59, 130, 246",
  });
  const rafIdRef = useRef<number | null>(null);
  const onHoverChangeRef = useRef(onHoverChange);
  onHoverChangeRef.current = onHoverChange;

  const mediaPath = mediaInfo?.path;

  // Determine the active audio track (embedded or external)
  const activeAudioTrack = useMemo(() => {
    if (!tracks || tracks.length === 0) return undefined;
    const audioTracks = tracks.filter((t) => t.type === "audio");
    return audioTracks.find((t) => t.selected) || audioTracks[0];
  }, [tracks]);

  // Active track index strictly within its own container (0-based: 0, 1, 2...)
  // to match FFmpeg stream specifier (-map 0:a:X without mixing external and embedded tracks)
  const activeAudioTrackIdx = useMemo(() => {
    if (!tracks || tracks.length === 0 || !activeAudioTrack) return 0;
    const sameSourceAudioTracks = tracks.filter(
      (t) =>
        t.type === "audio" &&
        Boolean(t.external) === Boolean(activeAudioTrack.external) &&
        (!activeAudioTrack.external ||
          t.external_filename === activeAudioTrack.external_filename)
    );
    const relativeIdx = sameSourceAudioTracks.findIndex(
      (t) => t.id === activeAudioTrack.id
    );
    return relativeIdx >= 0 ? relativeIdx : 0;
  }, [tracks, activeAudioTrack]);

  const externalTrackPath = useMemo(() => {
    if (activeAudioTrack?.external && activeAudioTrack.external_filename) {
      return activeAudioTrack.external_filename;
    }
    return undefined;
  }, [activeAudioTrack]);

  // Exact timing for seeking and HUD tooltip display (without rounding drift)
  const exactDuration =
    Number.isFinite(mediaInfo?.duration) && (mediaInfo?.duration || 0) > 0
      ? mediaInfo!.duration
      : Number.isFinite(duration) && duration > 0
      ? duration
      : 0;

  // Stable video duration (rounded to tenths of a second with >= 0.1s threshold to prevent
  // cyclic analysis restarts from millisecond timeline ticks and hangs on short samples)
  const stableDurationHint =
    exactDuration > 0 ? Math.max(0.1, Math.round(exactDuration * 10) / 10) : 0;
  const timelineDuration = exactDuration > 0 ? exactDuration : (heatmapResponse?.duration_sec || 0);

  // Still pictures opened in the player have no timeline duration:
  // hide the strip entirely and never start background analysis for them.
  const isStaticImage = isStaticImageMedia(mediaInfo, stableDurationHint);

  // Reset hover state when heatmap is toggled off on the fly, static media
  // is shown, or the component unmounts
  useEffect(() => {
    if ((!heatmapConfig.enabled || isStaticImage) && isSelfHovered) {
      setHoverRatio(null);
      setIsSelfHovered(false);
      onHoverChangeRef.current?.(false);
    }
  }, [heatmapConfig.enabled, isStaticImage, isSelfHovered]);

  useEffect(() => {
    return () => {
      onHoverChangeRef.current?.(false);
    };
  }, []);

  // 1. Listener for player settings updates, configuration, and heatmap cache clear
  useEffect(() => {
    const handleSettingsChange = (e?: Event) => {
      const custom = e as CustomEvent<HeatmapConfig> | undefined;
      const nextConfig = custom?.detail || getHeatmapConfig();
      setHeatmapConfig(nextConfig);
      document.documentElement.style.setProperty(
        "--heatmap-strip-height",
        `${nextConfig.height || 34}px`
      );
      const cfg = getVisualizerConfig();
      setIsVisualizerAbove(cfg.enabled && cfg.placement === "above_timeline");
    };

    // Initial height sync to CSS token
    document.documentElement.style.setProperty(
      "--heatmap-strip-height",
      `${heatmapConfig.height || 34}px`
    );

    const handleCacheCleared = () => {
      setRetryCount((c) => c + 1);
    };

    window.addEventListener(HEATMAP_CONFIG_CHANGED_EVENT, handleSettingsChange);
    window.addEventListener("l-mpv-settings-changed", handleSettingsChange);
    window.addEventListener("l-mpv-waveform-cache-cleared", handleCacheCleared);
    return () => {
      window.removeEventListener(HEATMAP_CONFIG_CHANGED_EVENT, handleSettingsChange);
      window.removeEventListener("l-mpv-settings-changed", handleSettingsChange);
      window.removeEventListener("l-mpv-waveform-cache-cleared", handleCacheCleared);
    };
  }, [heatmapConfig.height]);

  // 2. Managed data profile loading guarded against late responses and cancellation races
  useEffect(() => {
    if (!mediaPath || !heatmapConfig.enabled || isStaticImage) {
      setHeatmapResponse(null);
      setSamples(null);
      setLoadingStatus("idle");
      setErrorKind(null);
      invoke("cancel_media_heatmap_analysis").catch(() => {});
      return;
    }

    if (stableDurationHint <= 0 && heatmapConfig.dataSource === "audio") {
      // Media duration not yet received from player — wait until ready
      setLoadingStatus("loading");
      return;
    }

    let isSubscribed = true;
    const requestedPath = mediaPath;
    const requestedSource = heatmapConfig.dataSource;
    const isAudioMode = requestedSource === "audio";
    const requestedTrackIdx = isAudioMode ? activeAudioTrackIdx : undefined;
    const requestedExtPath = isAudioMode ? externalTrackPath : undefined;

    // Immediately reset previous profile when file / source / track changes
    setHeatmapResponse(null);
    setSamples(null);
    setLoadingStatus("loading");
    setErrorKind(null);

    preloadWaveform(
      requestedPath,
      requestedSource,
      requestedTrackIdx,
      stableDurationHint,
      requestedExtPath
    )
      .then((data) => {
        if (!isSubscribed) return;
        const isMatchingTrack =
          !isAudioMode ||
          ((data?.track_idx ?? 0) === (requestedTrackIdx ?? 0) &&
            (data?.external_track_path ?? undefined) === requestedExtPath);

        // Guard against late response after changing file, mode, or audio track
        if (
          data &&
          data.media_path === requestedPath &&
          data.stream_mode === requestedSource &&
          isMatchingTrack &&
          data.visual_bins &&
          data.visual_bins.length > 0
        ) {
          setHeatmapResponse(data);
          setSamples(data.visual_bins);
          setLoadingStatus("ready");
          setErrorKind(null);
        } else {
          setHeatmapResponse(null);
          setSamples(null);
          setLoadingStatus("error");
          setErrorKind("generic");
        }
      })
      .catch((err) => {
        if (!isSubscribed || err?.message === "TaskCancelled") return;
        setHeatmapResponse(null);
        setSamples(null);
        setLoadingStatus("error");
        if (err?.message === "NoVideoStream") {
          setErrorKind("no_video");
        } else {
          setErrorKind("generic");
        }
      });

    return () => {
      isSubscribed = false;
    };
  }, [
    mediaPath,
    heatmapConfig.enabled,
    heatmapConfig.dataSource,
    activeAudioTrackIdx,
    externalTrackPath,
    stableDurationHint,
    isStaticImage,
    retryCount,
  ]);

  // Guaranteed stop of background FFmpeg process when strip unmounts
  useEffect(() => {
    return () => {
      invoke("cancel_media_heatmap_analysis").catch(() => {});
    };
  }, []);

  // Determine placement: above timeline (inside bar) or above entire bar
  const effectivePlacement: HeatmapPlacement =
    placementOverride || heatmapConfig.placement || "above_controls";
  const isAboveTimeline = effectivePlacement === "above_timeline";

  // Smooth visibility hold with 400ms delay when moving cursor between timeline and floating card
  useEffect(() => {
    if (isTimelineHovered || isSelfHovered || isTimelineScrubbing) {
      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      setIsHoldingVisibility(true);
    } else {
      hideTimerRef.current = setTimeout(() => {
        setIsHoldingVisibility(false);
      }, 400);
    }
    return () => {
      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current);
      }
    };
  }, [isTimelineHovered, isSelfHovered, isTimelineScrubbing]);

  const isVisible = isAboveTimeline
    ? true
    : Boolean(isTimelineHovered || isSelfHovered || isHoldingVisibility || isTimelineScrubbing);
  const isAboveVisualizer =
    !isAboveTimeline && (visualizerPlacement === "above_timeline" || isVisualizerAbove);

  const isRussian = locale === "ru";

  // Contextual analytics metrics for the floating info badge
  const hoverMetrics: HeatmapHoverMetrics | null = useMemo(() => {
    if (hoverRatio === null) return null;
    return resolveHeatmapHoverMetrics({
      hoverRatio,
      duration: timelineDuration,
      response: heatmapResponse,
      samples,
      dataSource: heatmapConfig.dataSource,
      mediaInfo,
      isRussianLocale: isRussian,
    });
  }, [hoverRatio, timelineDuration, heatmapResponse, samples, heatmapConfig.dataSource, mediaInfo, isRussian]);

  // Stable refs to current parameters to avoid recreating subscriptions
  const positionRef = useRef(position);
  positionRef.current = position;
  const durationRef = useRef(timelineDuration);
  durationRef.current = timelineDuration;
  const responseRef = useRef(heatmapResponse);
  responseRef.current = heatmapResponse;
  const [prepareDisplay] = useState(createHeatmapDisplayCache);
  useEffect(() => {
    if (!heatmapResponse) prepareDisplay(null, 0, 0);
  }, [heatmapResponse, prepareDisplay]);
  const hoverRatioRef = useRef(hoverRatio);
  hoverRatioRef.current = hoverRatio;
  const samplesRef = useRef(samples);
  samplesRef.current = samples;
  const configRef = useRef(heatmapConfig);
  configRef.current = heatmapConfig;
  const isVisibleRef = useRef(isVisible);
  isVisibleRef.current = isVisible;
  const scrubStateRef = useRef<TimelineScrubState>(timelineScrubSync.getSnapshot());

  // 3. High-performance Canvas rendering skipping hidden frames
  const renderFrame = useCallback(() => {
    if (!isVisibleRef.current) return;
    const canvas = canvasRef.current;
    const currentSamples = samplesRef.current;
    if (!canvas || !currentSamples || currentSamples.length === 0) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    if (!metricsRef.current) {
      metricsRef.current = updateCanvasMetrics(canvas);
    }

    if (metricsRef.current) {
      const response = responseRef.current;
      const effective = resolveWaveformRenderPosition(
        positionRef.current,
        durationRef.current,
        scrubStateRef.current
      );
      const displaySamples = response
        ? prepareDisplay(response, metricsRef.current.width, effective.duration)
        : currentSamples;
      renderWaveformToCanvas(
        ctx,
        metricsRef.current,
        displaySamples,
        effective.position,
        effective.duration,
        hoverRatioRef.current,
        themeColorsRef.current,
        configRef.current
      );
    }
  }, []);

  const scheduleRender = useCallback(() => {
    if (!isVisibleRef.current) return;
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
    }
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null;
      renderFrame();
    });
  }, [renderFrame]);

  const scheduleRenderRef = useRef(scheduleRender);
  scheduleRenderRef.current = scheduleRender;

  // 4. React Callback Ref for Canvas lifecycle and reliable ResizeObserver binding
  const setCanvasRef = useCallback((canvas: HTMLCanvasElement | null) => {
    if (resizeObserverRef.current) {
      resizeObserverRef.current.disconnect();
      resizeObserverRef.current = null;
    }
    canvasRef.current = canvas;
    if (!canvas) return;

    const syncThemeAndMetrics = () => {
      themeColorsRef.current = getWaveformThemeColors(canvas);
      metricsRef.current = updateCanvasMetrics(canvas);
      scheduleRenderRef.current();
    };

    syncThemeAndMetrics();

    const resizeObserver = new ResizeObserver(() => {
      metricsRef.current = updateCanvasMetrics(canvas);
      scheduleRenderRef.current();
    });
    resizeObserver.observe(canvas);
    resizeObserverRef.current = resizeObserver;

    scheduleRenderRef.current();
  }, []);

  // Listener for player theme changes
  useEffect(() => {
    const handleThemeChange = () => {
      if (canvasRef.current) {
        themeColorsRef.current = getWaveformThemeColors(canvasRef.current);
        metricsRef.current = updateCanvasMetrics(canvasRef.current);
        scheduleRenderRef.current();
      }
    };

    window.addEventListener("l-mpv-accent-changed", handleThemeChange);
    window.addEventListener("l-mpv-theme-changed", handleThemeChange);

    return () => {
      window.removeEventListener("l-mpv-accent-changed", handleThemeChange);
      window.removeEventListener("l-mpv-theme-changed", handleThemeChange);
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  // 5. Synchronous subscription to timeline scrubbing (same-frame update without lag or re-renders)
  useEffect(() => {
    const syncScrubState = (next: TimelineScrubState) => {
      scrubStateRef.current = next;
      setIsTimelineScrubbing((prev) => (prev === next.active ? prev : next.active));
      if (next.active) {
        if (isVisibleRef.current) {
          if (rafIdRef.current !== null) {
            cancelAnimationFrame(rafIdRef.current);
            rafIdRef.current = null;
          }
          renderFrame();
        }
      } else if (!next.committed) {
        scheduleRender();
      }
    };

    syncScrubState(timelineScrubSync.getSnapshot());
    return timelineScrubSync.subscribe(syncScrubState);
  }, [renderFrame, scheduleRender]);

  // 6. Redraw on position, hover, or appearance setting changes (including while paused)
  useEffect(() => {
    if (!scrubStateRef.current.active && scrubStateRef.current.committed) {
      timelineScrubSync.acknowledgeCommit();
      scrubStateRef.current = timelineScrubSync.getSnapshot();
    }
    if (isVisible) {
      scheduleRender();
    }
  }, [
    position,
    timelineDuration,
    hoverRatio,
    samples,
    isVisible,
    heatmapConfig,
    isTimelineScrubbing,
    scheduleRender,
  ]);

  // 6. Interactive mouse handlers
  const handlePointerEnter = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    setIsSelfHovered(true);
    onHoverChange?.(true);
    const ratio = calcPointerRatio(e.clientX, containerRef.current);
    if (ratio !== null) setHoverRatio(ratio);
  }, [onHoverChange]);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const ratio = calcPointerRatio(e.clientX, containerRef.current);
    if (ratio !== null) setHoverRatio(ratio);
  }, []);

  const handlePointerLeave = useCallback(() => {
    setHoverRatio(null);
    setIsSelfHovered(false);
    onHoverChange?.(false);
  }, [onHoverChange]);

  const handleClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (timelineDuration <= 0) return;
    const ratio = calcPointerRatio(e.clientX, containerRef.current);
    if (ratio !== null) {
      seekTo(ratio * timelineDuration);
    }
  }, [timelineDuration, seekTo]);

  const handleRetry = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setRetryCount((c) => c + 1);
  }, []);

  // The strip's visibility and placement move the timeline preview card
  // (CSS :has offsets). Announce it instead of letting the card observe the
  // whole controls subtree on every pointer move.
  useLayoutEffect(() => {
    window.dispatchEvent(new Event("l-mpv-timeline-layout-changed"));
    return () => { window.dispatchEvent(new Event("l-mpv-timeline-layout-changed")); };
  }, [heatmapConfig.enabled, isStaticImage, isVisible, isAboveTimeline, isAboveVisualizer]);

  const badgeVisible = Boolean(hoverMetrics && hoverRatio !== null);
  useLayoutEffect(() => {
    if (!badgeVisible) return;
    notifyLiquidGlassSync();
    return () => {
      queueMicrotask(notifyLiquidGlassSync);
    };
  }, [badgeVisible, hoverRatio]);

  if (!heatmapConfig.enabled || isStaticImage) {
    return null;
  }

  const localizedErrorMessage =
    errorKind === "no_video"
      ? dict.settings?.appearance?.heatmap?.noVideoStream || "Видеопоток отсутствует"
      : dict.settings?.appearance?.heatmap?.errorText || "Метрика недоступна";

  return (
    <div
      ref={containerRef}
      className={`waveform-activity-strip ${
        isVisible ? "waveform-activity-strip--visible" : ""
      } ${
        isAboveTimeline
          ? "waveform-activity-strip--above-timeline"
          : "waveform-activity-strip--above-controls"
      } ${
        isAboveVisualizer ? "waveform-activity-strip--above-visualizer" : ""
      } ${className}`}
      style={{
        height: `${heatmapConfig.height || 34}px`,
        opacity: isVisible ? heatmapConfig.opacity : 0,
      }}
      onPointerEnter={handlePointerEnter}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onClick={handleClick}
    >
      <canvas
        ref={setCanvasRef}
        className="waveform-activity-strip__canvas"
      />

      {/* Honest background analysis indicator */}
      {loadingStatus === "loading" && isVisible && (
        <div className="waveform-activity-strip__status">
          <span className="waveform-activity-strip__spinner" />
          <span>{dict.settings?.appearance?.heatmap?.loadingText || "Анализ медиа..."}</span>
        </div>
      )}

      {/* Honest metric-unavailable indicator with retry button */}
      {loadingStatus === "error" && isVisible && (
        <div className="waveform-activity-strip__status">
          <span>{localizedErrorMessage}</span>
          {errorKind !== "no_video" && (
            <button
              type="button"
              className="waveform-activity-strip__retry-btn"
              onClick={handleRetry}
            >
              {dict.settings?.appearance?.heatmap?.retry || "Повторить"}
            </button>
          )}
        </div>
      )}

      {/* Informative floating HUD badge above cursor */}
      {hoverMetrics && hoverRatio !== null && (
        <div
          {...glassSurface("activity-preview")} className="waveform-activity-strip__badge"
          style={{
            left: `clamp(64px, ${hoverRatio * 100}%, calc(100% - 64px))`,
          }}
        >
          <span className="waveform-activity-strip__badge-time">
            {hoverMetrics.timeFormatted}
          </span>
          {hoverMetrics.metricValue && (
            <>
              <span className="waveform-activity-strip__badge-dot">•</span>
              <span className="waveform-activity-strip__badge-metric">
                {hoverMetrics.metricValue}
              </span>
            </>
          )}
        </div>
      )}
    </div>
  );
});

WaveformActivityStrip.displayName = "WaveformActivityStrip";

