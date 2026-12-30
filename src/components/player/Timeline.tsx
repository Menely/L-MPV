import { isTimelinePreviewEnabled } from "../../utils/timelinePreviewPreference";
import { supportsTimelineThumbnail, thumbnailWidth as pickThumbnailWidth } from "../../utils/timelineThumbnail";
import { prewarmTimelineThumbnail, useTimelineStoryboard } from "../../hooks/useTimelineStoryboard";
import { getActiveUiScale } from "../../theme/tokens";
import React, { useState, useRef, useCallback, useMemo, useEffect } from "react";
import { usePlayerState, usePlayerProgress } from "../../contexts/PlayerStateContext";
import { useTranslation } from "../../i18n/LanguageContext";
import { formatTime } from "../../utils/timeUtils";
import { AudioVisualizer } from "./AudioVisualizer";
import { useLiveScrubbing } from "./useLiveScrubbing";
import { TimelinePreview } from "./timeline/TimelinePreview";
import { useNeonPulse } from "./useNeonPulse";
import { isFeatureMotionAllowed } from "../../utils/animationUtils";
import { getSavedSeekStepSeconds, triggerSeekIndicator } from "../../utils/seekUtils";
import { timelineScrubSync } from "../../utils/timelineScrubSync";

export interface TimelineSegmentData {
  start: number;
  end: number;
  title: string;
}

/**
 * Normalizes and splits the track into contiguous chapter segments [0, duration].
 * Guarantees 100% coverage even with unsorted or offset chapter timestamps.
 */
export function buildTimelineSegments(
  chapters: Array<{ time: number; title: string }>,
  duration: number,
  fallbackTitle: string,
  startLabel: string = "Начало",
  chapterItemFn: (i: number) => string = (i) => `Глава ${i}`
): TimelineSegmentData[] {
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  if (safeDuration <= 0) return [{ start: 0, end: 0, title: fallbackTitle }];
  if (!chapters || chapters.length === 0) return [{ start: 0, end: safeDuration, title: fallbackTitle }];

  const valid = chapters
    .filter((ch) => Number.isFinite(ch.time) && ch.time >= 0 && ch.time < safeDuration)
    .sort((a, b) => a.time - b.time);

  if (valid.length === 0) return [{ start: 0, end: safeDuration, title: fallbackTitle }];

  const segs: TimelineSegmentData[] = [];
  if (valid[0].time > 0.05) {
    segs.push({ start: 0, end: valid[0].time, title: fallbackTitle || startLabel });
  }

  for (let i = 0; i < valid.length; i++) {
    const start = valid[i].time;
    const end = i + 1 < valid.length ? valid[i + 1].time : safeDuration;
    if (end > start) {
      segs.push({ start, end, title: valid[i].title || chapterItemFn(i + 1) });
    }
  }

  return segs.length > 0 ? segs : [{ start: 0, end: safeDuration, title: fallbackTitle }];
}

/** Fill percentage of segment [segStart, segEnd] relative to position time. */
function calcSegPercent(time: number, segStart: number, segEnd: number): number {
  if (time>= segEnd) return 100;
  if (time <= segStart) return 0;
  return ((time - segStart) / (segEnd - segStart)) * 100;
}

// ─── Pointer Capture Helpers ──────────────────────────────────────────────────

function tryCapture(el: Element, pointerId: number): void {
  try { el.setPointerCapture(pointerId); } catch { /* noop: not all envs support this */ }
}

function tryRelease(el: Element, pointerId: number): void {
  try {
    if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
  } catch { /* noop */ }
}

/** Converts clientX into ratio [0, 1]. */
function clientXToRatio(clientX: number, rect: DOMRect): number {
  const x = Math.max(0, Math.min(clientX - rect.left, rect.width));
  return rect.width> 0 ? x / rect.width : 0;
}

// ─── Memoized Sub-components ──────────────────────────────────────────────────

interface TimelineSegmentProps {
  flexBasis: number;
  segProgress: number;
  segGhostProgress: number;
  isHovered?: boolean;
}

const TimelineSegment = React.memo<TimelineSegmentProps>(
  ({ flexBasis, segProgress, segGhostProgress, isHovered = false }) => (
    <div
      className={`timeline__segment ${isHovered ? "timeline__segment--hovered" : ""}`}
      style={{
        flexBasis: `${flexBasis}%`,
      }}
      >
      <div className="timeline__segment-bg" />
      {segGhostProgress> 0 && (
        <div
          className="timeline__segment-ghost"
          style={{ width: `${segGhostProgress}%` }}
        />
      )}
      {segProgress> 0 && (
        <div
          className="timeline__segment-progress"
          style={{ width: `${segProgress}%` }}
        />
      )}
    </div>
  )
  );
TimelineSegment.displayName = "TimelineSegment";

// ─── Main Component ───────────────────────────────────────────────────────────

/**
 * Checks whether point (clientX, clientY) lies under open bottom-level popups
 * (track/subtitles/speed popover, MediaInfo (I) overlay, chapters modal).
 * Suppresses unwanted TimelinePreview popup when moving the mouse upward toward a menu or interacting with popups.
 */
function isUnderBottomOverlay(clientX: number, clientY: number): boolean {
  const overlays = document.querySelectorAll(
    ".track-popover, .media-info-overlay, .chapters-modal-overlay, .chapters-modal-card"
  );
  for (let i = 0; i < overlays.length; i++) {
    const el = overlays[i];
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const inHorizontalRange = clientX >= rect.left - 14 && clientX <= rect.right + 14;
    const belowOverlayTop = clientY >= rect.top - 10;
    if (inHorizontalRange && belowOverlayTop) {
      return true;
    }
  }
  return false;
}

/**
 * High-performance L-MPV player timeline.
 *
 * Architecture:
 * - useLiveScrubbing: throttled invoke("seek_preview") during drag, with
 *   automatic rAF rescheduling if throttle hasn't elapsed yet;
 * - useNeonPulse: CSS wave animation from click point;
 * - Pointer Capture API: no global window listeners or stuck states;
 * - Single rAF batcher for hover/drag updates (0 layout thrashing);
 * - WAI-ARIA slider + full keyboard navigation.
 */
export const Timeline = React.memo(() => {
  const { dict } = useTranslation();
  const {
    mediaInfo,
    tracks,
    chapters,
    seekTo,
    seekBy,
    togglePause,
    setPause,
    prolongControlsIfActive,
  } = usePlayerState();
  const { position, duration, seeking, seekTarget } = usePlayerProgress();
  const [previewEnabled, setPreviewEnabled] = useState(isTimelinePreviewEnabled);
  useEffect(() => {
    const sync = () => setPreviewEnabled(isTimelinePreviewEnabled());
    window.addEventListener("l-mpv-settings-changed", sync);
    return () => window.removeEventListener("l-mpv-settings-changed", sync);
  }, []);
  const mediaPath = mediaInfo?.path || "";
  const selectedVideoTrack = tracks.find((track) => track.type === "video" && track.selected)?.id ?? null;
  const thumbnailsEnabled = previewEnabled && supportsTimelineThumbnail(mediaPath, mediaInfo?.has_video ?? false);
  const [thumbnailWidth, setThumbnailWidth] = useState(() => pickThumbnailWidth(window.devicePixelRatio, getActiveUiScale()));
  useEffect(() => {
    const sync = () => setThumbnailWidth(pickThumbnailWidth(window.devicePixelRatio, getActiveUiScale()));
    window.addEventListener("resize", sync);
    window.addEventListener("l-mpv-ui-scale-changed", sync);
    return () => {
      window.removeEventListener("resize", sync);
      window.removeEventListener("l-mpv-ui-scale-changed", sync);
    };
  }, []);
  // Storyboard tiles are built right after a file opens, before the first hover.
  useTimelineStoryboard(mediaPath, selectedVideoTrack, thumbnailsEnabled, thumbnailWidth);
  const timelineRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!thumbnailsEnabled) return;
    // Entering the controls area starts loading the file in the preview decoder.
    const area = timelineRef.current?.closest(".player-controls") ?? timelineRef.current;
    if (!area) return;
    const prewarm = () => prewarmTimelineThumbnail(mediaPath, selectedVideoTrack, thumbnailWidth);
    area.addEventListener("pointerenter", prewarm);
    return () => area.removeEventListener("pointerenter", prewarm);
  }, [thumbnailsEnabled, mediaPath, selectedVideoTrack, thumbnailWidth]);

  const { scheduleScrub, cancelScrub } = useLiveScrubbing();
  const { pulse, firePulse, dismissPulse } = useNeonPulse();

  const [mousePosition, setMousePosition] = useState<number | null>(null);
  const [isDraggingState, setIsDraggingState] = useState(false);
  const isDragging = useRef(false);
  const wasPlayingRef = useRef(false);
  const mediaInfoRef = useRef(mediaInfo);
  mediaInfoRef.current = mediaInfo;
  const cachedRectRef = useRef<DOMRect | null>(null);
  const dragStartXRef = useRef<number | null>(null);

  // ─── Derived values ───────────────────────────────────────────
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const rawPos = mousePosition ?? (seeking && seekTarget !== null ? seekTarget : position);
  const displayPos = Number.isFinite(rawPos) ? Math.max(0, Math.min(safeDuration, rawPos)) : 0;
  const thumbPct = safeDuration > 0 ? Math.max(0, Math.min(100, (displayPos / safeDuration) * 100)) : 0;

  const segments = useMemo(
    () => buildTimelineSegments(
      chapters,
      safeDuration,
      mediaPath,
      dict.chapters.start,
      dict.chapters.chapterItem
    ),
    [chapters, safeDuration, mediaPath, dict.chapters.start, dict.chapters.chapterItem]
  );

  const hasChapters = segments.length> 1;

  // ─── Hover rAF batcher ────────────────────────────────────────
  const [hoverInfo, setHoverInfo] = useState<{ ratio: number; time: number } | null>(null);
  const rafId = useRef<number | null>(null);
  const pendingClientX = useRef<{ x: number; y: number; rect: DOMRect; drag: boolean } | null>(null);

  // Hide timeline preview when opening/switching a track popover
  useEffect(() => {
    const handlePopoverChange = () => {
      if (rafId.current !== null) {
        cancelAnimationFrame(rafId.current);
        rafId.current = null;
      }
      pendingClientX.current = null;
      setHoverInfo(null);
    };
    window.addEventListener("l-mpv-toggle-popover", handlePopoverChange);
    return () => window.removeEventListener("l-mpv-toggle-popover", handlePopoverChange);
  }, []);

  const hoveredSegIndex = useMemo(() => {
    if (!hoverInfo || !hasChapters) return -1;
    const t = hoverInfo.time;
    const idx = segments.findIndex((s) => t>= s.start && t <= s.end);
    if (idx !== -1) return idx;
    if (t>= segments[segments.length - 1].start) return segments.length - 1;
    if (t <= segments[0].end) return 0;
    return -1;
  }, [hoverInfo, hasChapters, segments]);

  // applyHover is called only from rAF — always has up-to-date safeDuration
  const applyHoverRef = useRef(() => {});
  applyHoverRef.current = () => {
    rafId.current = null;
    const p = pendingClientX.current;
    if (!p || safeDuration <= 0) return;
    if (!p.drag && isUnderBottomOverlay(p.x, p.y)) {
      setHoverInfo(null);
      return;
    }
    const ratio = clientXToRatio(p.x, p.rect);
    const time = ratio * safeDuration;
    if (p.drag) {
      setMousePosition(time);
      timelineScrubSync.update(time, ratio, safeDuration);
      // During drag, use fast keyframes (exact=false) to avoid overloading
      // the decoder while paused, and ignore micro-jitters (< 3px) on regular clicks.
      const movedDistance = dragStartXRef.current !== null ? Math.abs(p.x - dragStartXRef.current) : 999;
      if (movedDistance > 3) {
        scheduleScrub(time, false);
      }
    }
    setHoverInfo({ ratio, time });
  };

  const scheduleHover = useCallback((x: number, y: number, rect: DOMRect, drag: boolean) => {
    pendingClientX.current = { x, y, rect, drag };
    if (rafId.current === null) {
      rafId.current = requestAnimationFrame(applyHoverRef.current);
    }
  }, []);

  // Reset rAF/flags on unmount + invalidate geometry cache on resize
  // (otherwise stale-rect causes seeking off target).
  useEffect(() => {
    const invalidateRect = () => {
      cachedRectRef.current = null;
    };
    window.addEventListener("resize", invalidateRect);
    return () => {
      window.removeEventListener("resize", invalidateRect);
      if (rafId.current !== null) { cancelAnimationFrame(rafId.current); rafId.current = null; }
      cachedRectRef.current = null;
      cancelScrub();
      if (isDragging.current) {
        timelineScrubSync.cancel();
        if (wasPlayingRef.current) {
          setPause(false);
        }
      }
      isDragging.current = false;
    };
  }, [setPause, cancelScrub]);

  // ─── Pointer handlers ────────────────────────────────────────

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || safeDuration <= 0) return;
    tryCapture(e.currentTarget, e.pointerId);
    // Blur mouse focus: otherwise it sticks after click and Chromium draws
    // a global focus-visible border around the track (UI defect).
    if (document.activeElement === e.currentTarget) {
      e.currentTarget.blur();
    }

    const rect = e.currentTarget.getBoundingClientRect();
    cachedRectRef.current = rect;
    dragStartXRef.current = e.clientX;
    isDragging.current = true;
    setIsDraggingState(true);

    const isCurrentlyPlaying = mediaInfoRef.current ? !mediaInfoRef.current.paused : false;
    wasPlayingRef.current = isCurrentlyPlaying;
    if (isCurrentlyPlaying) {
      setPause(true);
    }

    const ratio = clientXToRatio(e.clientX, rect);
    const time = ratio * safeDuration;
    timelineScrubSync.update(time, ratio, safeDuration);

    // Do not start pulse wave when animations are disabled: without animationEnd
    // the fallback would still remove it after 600ms, but better not create DOM.
    if (isFeatureMotionAllowed("timelinePulse")) {
      firePulse(ratio * 100);
    }
    setMousePosition(time);
    setHoverInfo({ ratio, time });
  }, [safeDuration, firePulse, setPause]);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (safeDuration <= 0) return;
    if (!isDragging.current && isUnderBottomOverlay(e.clientX, e.clientY)) {
      if (rafId.current !== null) {
        cancelAnimationFrame(rafId.current);
        rafId.current = null;
      }
      pendingClientX.current = null;
      setHoverInfo(null);
      return;
    }
    scheduleHover(
      e.clientX,
      e.clientY,
      cachedRectRef.current ?? e.currentTarget.getBoundingClientRect(),
      isDragging.current
    );
  }, [safeDuration, scheduleHover]);

  const stopDrag = useCallback((
    e: React.PointerEvent<HTMLDivElement>,
    commit: boolean
  ) => {
    if (!isDragging.current) return;
    isDragging.current = false;
    dragStartXRef.current = null;
    setIsDraggingState(false);

    const shouldResume = wasPlayingRef.current;
    wasPlayingRef.current = false;

    if (rafId.current !== null) { cancelAnimationFrame(rafId.current); rafId.current = null; }
    pendingClientX.current = null;
    cancelScrub();
    tryRelease(e.currentTarget, e.pointerId);

    // Fresh geometry on release: cache may have gone stale on window resize.
    const rect = e.currentTarget.getBoundingClientRect();
    cachedRectRef.current = null;

    if (commit) {
      if (rect.width <= 0 || safeDuration <= 0) {
        timelineScrubSync.cancel();
        setMousePosition(null);
        if (shouldResume) {
          setPause(false);
        }
        return;
      }
      const finalRatio = clientXToRatio(e.clientX, rect);
      const finalPos = finalRatio * safeDuration;
      timelineScrubSync.commit(finalPos, finalRatio, safeDuration);
      setMousePosition(null);
      // Single exact seek per gesture; drag preview uses light keyframes.
      seekTo(finalPos);

      // Hide tooltip if pointer was released outside the track
      const outside =
        e.clientX < rect.left || e.clientX > rect.right ||
        e.clientY < rect.top || e.clientY > rect.bottom;
      if (outside) setHoverInfo(null);
    } else {
      // cancel: roll back without seek
      timelineScrubSync.cancel();
      setMousePosition(null);
    }

    if (shouldResume) {
      setPause(false);
    }

    // Blur timeline focus so it doesn't intercept subsequent keyboard commands
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  }, [safeDuration, cancelScrub, seekTo, setPause]);

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => stopDrag(e, true),
    [stopDrag]
  );
  const handlePointerCancel = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => stopDrag(e, false),
    [stopDrag]
  );

  const handlePointerLeave = useCallback(() => {
    if (isDragging.current) return;
    if (rafId.current !== null) { cancelAnimationFrame(rafId.current); rafId.current = null; }
    pendingClientX.current = null;
    setHoverInfo(null);
  }, []);

  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    if (safeDuration <= 0) return;
    e.preventDefault();
    e.stopPropagation();
    prolongControlsIfActive();
    const step = e.shiftKey ? 1 : 5;
    seekBy(e.deltaY < 0 ? step : -step);
  }, [safeDuration, seekBy, prolongControlsIfActive]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (safeDuration <= 0 || isDragging.current) return;

    if (e.key === " " || e.key === "Spacebar") {
      e.preventDefault();
      e.stopPropagation();
      prolongControlsIfActive();
      togglePause();
      return;
    }

    const actions: Record<string, () => void> = {
      ArrowLeft: () => {
        prolongControlsIfActive();
        const step = e.shiftKey ? 1 : getSavedSeekStepSeconds();
        triggerSeekIndicator("left", step);
        seekBy(-step);
      },
      ArrowRight: () => {
        prolongControlsIfActive();
        const step = e.shiftKey ? 1 : getSavedSeekStepSeconds();
        triggerSeekIndicator("right", step);
        seekBy(step);
      },
      Home: () => {
        prolongControlsIfActive();
        seekTo(0);
      },
      End: () => {
        prolongControlsIfActive();
        seekTo(safeDuration);
      },
    };
    const action = actions[e.key];
    if (action) {
      e.preventDefault();
      e.stopPropagation();
      action();
    }
  }, [safeDuration, seekBy, seekTo, togglePause, prolongControlsIfActive]);

  // ─── Render ───────────────────────────────────────────────────

  return (
    <div
      ref={timelineRef}
      className={`timeline ${isDraggingState ? "timeline--dragging" : ""} ${
        hasChapters ? "timeline--has-chapters" : ""
      }`}
      role="slider"
      tabIndex={0}
      aria-label={dict.controls.timelineAriaLabel}
      aria-valuemin={0}
      aria-valuemax={safeDuration}
      aria-valuenow={Math.round(displayPos)}
      aria-valuetext={formatTime(displayPos)}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onPointerLeave={handlePointerLeave}
      onWheel={handleWheel}
      onKeyDown={handleKeyDown}
      >
      <AudioVisualizer placement="inside_timeline" />

      {hoverInfo && !isUnderBottomOverlay(pendingClientX.current?.x ?? -999, pendingClientX.current?.y ?? -999) && (
        <TimelinePreview
          previewEnabled={previewEnabled}
          hoverInfo={hoverInfo}
          segments={segments}
          mediaPath={mediaPath}
          hasVideo={mediaInfo?.has_video ?? false}
          fps={mediaInfo?.fps ?? 0}
          thumbnailWidth={thumbnailWidth}
          videoTrack={selectedVideoTrack}
        />
      )}


      {pulse && (
        <div
          key={pulse.key}
          className="timeline__pulse"
          style={{ left: `${pulse.pct}%` }}
          onAnimationEnd={dismissPulse}
        />
      )}

      <div data-lg-mutation="ignore" className="timeline__track">
        <div
          data-lg-mutation="ignore" className="timeline__segments"
          style={{
            gap: hasChapters ? "3px" : "0px",
          }}
          >
          {segments.map((seg, i) => {
            const segDur = seg.end - seg.start;
            const flexBasis = safeDuration> 0 ? (segDur / safeDuration) * 100 : 100;
            const segProgress = segDur> 0 ? calcSegPercent(displayPos, seg.start, seg.end) : 0;
            const segGhost = hoverInfo && segDur> 0
              ? calcSegPercent(hoverInfo.time, seg.start, seg.end)
              : 0;
            const isHovered = hasChapters && i === hoveredSegIndex;

            return (
              <TimelineSegment
                key={`${seg.start}-${i}`}
                flexBasis={flexBasis}
                segProgress={segProgress}
                segGhostProgress={segGhost}
                isHovered={isHovered}
              />
            );
          })}
        </div>

        <div
          data-lg-mutation="ignore" className={`timeline__thumb ${isDraggingState ? "timeline__thumb--dragging" : ""}`}
          style={{ left: `${thumbPct}%` }}
        />
      </div>
    </div>
  );
});

Timeline.displayName = "Timeline";
