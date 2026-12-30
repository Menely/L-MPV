import { glassSurface } from "../../theme/liquidGlass/surfaceRoles";
import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useMemo,
} from "react";
import { Radio } from "lucide-react";
import {
  usePlayerState,
  usePlayerProgress,
} from "../../contexts/PlayerStateContext";
import { SubtitleLineRow } from "./SubtitleLineRow";
import { TrackPicker } from "./TrackPicker";
import { SubtitlesModalHeader } from "./SubtitlesModalHeader";
import { SubtitleSearchBar } from "./SubtitleSearchBar";
import { SubtitleEmptyState } from "./SubtitleEmptyState";
import { useSubtitlesAnalysis } from "./hooks/useSubtitlesAnalysis";
import { useModalGeometry } from "./hooks/useModalGeometry";
import { useActiveLineIndex } from "./hooks/useActiveLineIndex";
import { useFollowPlayback } from "./hooks/useFollowPlayback";
import { useSearchNavigation } from "./hooks/useSearchNavigation";
import { usePersistentState } from "./hooks/usePersistentState";
import { getCustomHotkeys, isKeyboardEventMatch } from "../../utils/hotkeyUtils";
import { useTranslation } from "../../i18n/LanguageContext";
import { useSurfaceDismiss } from "../motion/useSurfaceDismiss";
import { MotionSurface } from "../motion/MotionSurface";
import {
  notifyLiquidGlassAnimation,
  notifyLiquidGlassSync,
} from "../../theme/liquidGlass/LiquidGlassSync";
import {
  getSavedControlBarStyle,
  type ControlBarStyle,
} from "../../theme/controlBarStyle";
import {
  MIN_MODAL_WIDTH,
  TECH_MODAL_MIN_WIDTH,
  ESTIMATED_ROW_HEIGHT_NORMAL,
  ESTIMATED_ROW_HEIGHT_TECH,
  SUBTITLE_VIEW_MODE_KEY,
  getInitialViewMode,
  SUBTITLE_RAW_FORMAT_KEY,
  getInitialRawFormat,
  SUBTITLE_OPAQUE_KEY,
  getInitialSubtitlesOpaque,
  type SubtitleRawFormat,
  type SubtitleViewMode,
  type SubtitlesSearchModalProps,
} from "./subtitleTypes";
import {
  normalizeSubtitleLocale,
} from "./subtitleTokenizer";

/**
 * Interactive Searchable Subtitles Browser.
 * Supports automatic track analysis, width resizing, horizontal dragging,
 * and full player height expansion.
 *
 * Orchestrator: track data — `useSubtitlesAnalysis`, window geometry —
 * `useModalGeometry`, active cue algorithm — `useActiveLineIndex`,
 * follow playback — `useFollowPlayback`, navigation — `useSearchNavigation`,
 * search bar — `SubtitleSearchBar`, header — `SubtitlesModalHeader`,
 * placeholders — `SubtitleEmptyState`, list row — `SubtitleLineRow`.
 */
export function SubtitlesSearchModal({ onClose }: SubtitlesSearchModalProps) {
  const { dict, locale: appLocale } = useTranslation();
  const { seekTo } = usePlayerState();
  const { position } = usePlayerProgress();

  const {
    lines,
    isAnalyzing,
    analyzeError,
    subTracks,
    activeTrack,
    currentDisplayedTrack,
    selectedTrackId,
    analyzedTrackTitle,
    mediaPath,
    subDelay,
    handleSelectTrack,
    handleDisableTracks,
    handleReanalyze,
    handleStepSubDelay,
    handleLoadExternalSubtitles,
  } = useSubtitlesAnalysis();

  // ── View mode (normal / technical) ─────────────────────────────────────────
  const [viewMode, setViewMode] = usePersistentState<SubtitleViewMode>(
    SUBTITLE_VIEW_MODE_KEY,
    getInitialViewMode
  );

  const {
    modalWidth,
    offsetX,
    isResizing,
    isDragging,
    isAutoAdapting,
    adaptWidthForMode,
    handleResizeStart,
    handleResetWidth,
    handleDragHeaderStart,
    handleResetPosition,
  } = useModalGeometry(viewMode);

  const handleToggleViewMode = useCallback(
    (mode: SubtitleViewMode) => {
      setViewMode(mode);
      adaptWidthForMode(mode);
    },
    [setViewMode, adaptWidthForMode]
  );

  // ── Raw markup format (HTML / Aegisub) ─────────────────────────────────────
  const [rawFormat, setRawFormat] = usePersistentState<SubtitleRawFormat>(
    SUBTITLE_RAW_FORMAT_KEY,
    getInitialRawFormat
  );

  // ── Window opacity ─────────────────────────────────────────────────────────
  // ── Control bar style (Capsule / Modern / Classic) ─────────────────────────
  const [controlBarStyle, setControlBarStyle] = useState<ControlBarStyle>(() =>
    getSavedControlBarStyle()
  );

  useEffect(() => {
    const handleStyleChanged = () => {
      setControlBarStyle(getSavedControlBarStyle());
    };
    window.addEventListener("l-mpv-settings-changed", handleStyleChanged);
    window.addEventListener(
      "l-mpv-control-bar-style-changed",
      handleStyleChanged
    );
    return () => {
      window.removeEventListener("l-mpv-settings-changed", handleStyleChanged);
      window.removeEventListener(
        "l-mpv-control-bar-style-changed",
        handleStyleChanged
      );
    };
  }, []);

  const isCapsule = controlBarStyle === "capsule";

  const [isOpaque, setIsOpaque] = usePersistentState<boolean>(
    SUBTITLE_OPAQUE_KEY,
    getInitialSubtitlesOpaque,
    String
  );
  const handleToggleOpaque = useCallback(
    () => setIsOpaque(!isOpaque),
    [isOpaque, setIsOpaque]
  );

  useLayoutEffect(() => {
    notifyLiquidGlassSync();
    if (isAutoAdapting) {
      notifyLiquidGlassAnimation(260);
    }
  }, [
    modalWidth,
    offsetX,
    viewMode,
    controlBarStyle,
    isOpaque,
    isAutoAdapting,
    subTracks.length,
  ]);

  useLayoutEffect(() => {
    notifyLiquidGlassSync();
    notifyLiquidGlassAnimation(180);
    return () => {
      queueMicrotask(() => {
        notifyLiquidGlassSync();
        notifyLiquidGlassAnimation(180);
      });
    };
  }, []);

  // ── Basic UI state ─────────────────────────────────────────────────────────
  const [searchQuery, setSearchQuery] = useState("");
  const [followPlayback, setFollowPlayback] = useState(true);
  const { isPresent, handleClose } = useSurfaceDismiss({
    onClose,
    closeOnEscape: false,
  });
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [clickedLineIndex, setClickedLineIndex] = useState<number | null>(
    null
  );
  const [isTrackPickerOpen, setIsTrackPickerOpen] = useState(false);

  // Scroll offset for virtualization
  const [scrollOffset, setScrollOffset] = useState(0);
  const scrollOffsetRef = useRef(0);

  // ── Refs ───────────────────────────────────────────────────────────────────
  const activeLineElRef = useRef<HTMLDivElement | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const trackPickerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clickedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expectedScrollTopRef = useRef<number>(NaN);
  const lastManualNavTimeRef = useRef<number>(0);

  // ── Row height ─────────────────────────────────────────────────────────────
  const estimatedRowHeight =
    viewMode === "technical"
      ? ESTIMATED_ROW_HEIGHT_TECH
      : ESTIMATED_ROW_HEIGHT_NORMAL;

  // ── Reset on media file change ─────────────────────────────────────────────
  const prevPathRef = useRef(mediaPath);
  useEffect(() => {
    if (prevPathRef.current !== mediaPath) {
      prevPathRef.current = mediaPath;
      setSearchQuery("");
      setFollowPlayback(true);
    }
  }, [mediaPath]);

  // ── Close TrackPicker on outside click ─────────────────────────────────────
  useEffect(() => {
    if (!isTrackPickerOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (
        trackPickerRef.current &&
        !trackPickerRef.current.contains(e.target as Node)
      ) {
        setIsTrackPickerOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () =>
      document.removeEventListener("mousedown", handleClickOutside);
  }, [isTrackPickerOpen]);

  // ── Focus search input on open ─────────────────────────────────────────────
  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 100);
    return () => clearTimeout(timer);
  }, []);

  // ── Guaranteed timer cleanup on unmount ────────────────────────────────────
  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (clickedTimerRef.current) clearTimeout(clickedTimerRef.current);
    };
  }, []);

  // ── Cue filtering ──────────────────────────────────────────────────────────
  const filteredLines = useMemo(() => {
    if (!searchQuery.trim()) return lines;
    const q = searchQuery.toLowerCase().trim();
    return lines.filter((l) => l.text.toLowerCase().includes(q));
  }, [lines, searchQuery]);

  // ── Subtitle track language locale (ISO 639 -> BCP-47) ─────────────────────
  const activeSubLocale = useMemo(() => {
    const trackLang = currentDisplayedTrack?.lang || activeTrack?.lang;
    return normalizeSubtitleLocale(
      trackLang,
      appLocale === "ru" ? "ru-RU" : "en-US"
    );
  }, [currentDisplayedTrack?.lang, activeTrack?.lang, appLocale]);

  // ── Word corpus statistics (fast non-blocking count) ───────────────────────
  const corpusStats = useMemo(() => {
    if (!lines || lines.length === 0) {
      return { totalWords: 0, totalLines: 0, uniqueWords: 0, averageWpm: 0 };
    }
    // Fast non-blocking word count for the window header
    let count = 0;
    for (let i = 0; i < lines.length; i++) {
      const txt = lines[i].text;
      if (txt) {
        const words = txt.match(/[\p{L}\p{N}]+/gu);
        if (words) count += words.length;
      }
    }
    return { totalWords: count, totalLines: lines.length, uniqueWords: 0, averageWpm: 0 };
  }, [lines]);

  // ── Active cue ─────────────────────────────────────────────────────────────
  const activeLineIndex = useActiveLineIndex({
    lines,
    position,
    clickedLineIndex,
  });

  // ── Match and arrow-key navigation ─────────────────────────────────────────
  const {
    navAnchor,
    navPos,
    jumpToMatch,
    resetNavAnchor,
    handleStepSubtitleRef,
  } = useSearchNavigation({
    filteredLines,
    lines,
    activeLineIndex,
    position,
    estimatedRowHeight,
    searchQuery,
    listContainerRef,
    scrollOffsetRef,
    expectedScrollTopRef,
    setFollowPlayback,
    setClickedLineIndex,
    clickedTimerRef,
    seekTo,
    lastManualNavTimeRef,
  });

  // ── rAF follow playback ────────────────────────────────────────────────────
  useFollowPlayback({
    followPlayback: followPlayback && isPresent,
    searchQuery,
    lines,
    activeLineIndex,
    filteredLines,
    estimatedRowHeight,
    listContainerRef,
    activeLineElRef,
    expectedScrollTopRef,
    scrollOffsetRef,
    lastManualNavTimeRef,
  });

  // ── List virtualization (Phantom Spacer) ───────────────────────────────────
  // Always virtualize when lines exceed 50 (~12-16 lines fit on screen).
  // Dramatically speeds up modal mount and prevents DevTools inspector lag.
  const { visibleLines, paddingTop, paddingBottom } = useMemo(() => {
    const total = filteredLines.length;
    if (total <= 50) {
      return { visibleLines: filteredLines, paddingTop: 0, paddingBottom: 0 };
    }

    const overscan = 20;
    const windowSize = 60;
    const center = Math.floor(scrollOffset / estimatedRowHeight);

    const start = Math.max(
      0,
      Math.min(center - overscan, Math.max(0, total - windowSize))
    );
    const end = Math.min(total, start + windowSize);

    return {
      visibleLines: filteredLines.slice(start, end),
      paddingTop: start * estimatedRowHeight,
      paddingBottom: Math.max(0, (total - end) * estimatedRowHeight),
    };
  }, [
    filteredLines,
    scrollOffset,
    estimatedRowHeight,
  ]);

  // ── Global hotkeys (Escape, Ctrl+F, arrow keys) ────────────────────────────
  useEffect(() => {
    if (!isPresent) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (isTrackPickerOpen) {
          setIsTrackPickerOpen(false);
          return;
        }
        handleClose();
        return;
      }
      const customHotkeys = getCustomHotkeys();
      const searchKeys = customHotkeys.searchSubtitles || ["Ctrl+KeyF"];
      const isSearchHotkey = searchKeys.some((k) => isKeyboardEventMatch(e, k));

      if (
        isSearchHotkey ||
        ((e.ctrlKey || e.metaKey) &&
          (e.key === "f" || e.key === "F" || e.code === "KeyF"))
      ) {
        e.preventDefault();
        e.stopPropagation();
        handleClose();
        return;
      }
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        if (isTrackPickerOpen) return;
        e.preventDefault();
        e.stopPropagation();
        handleStepSubtitleRef.current(e.key === "ArrowDown" ? 1 : -1);
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [handleClose, isTrackPickerOpen, handleStepSubtitleRef, isPresent]);

  // ── Track selection wrappers ───────────────────────────────────────────────
  const handlePickTrack = useCallback(
    (trackId: number) => {
      handleSelectTrack(trackId);
      setIsTrackPickerOpen(false);
    },
    [handleSelectTrack]
  );

  const handlePickerDisable = useCallback(() => {
    handleDisableTracks();
    setIsTrackPickerOpen(false);
  }, [handleDisableTracks]);

  // ── Manual scroll (disables follow mode) ───────────────────────────────────
  const handleListScroll = useCallback(() => {
    const container = listContainerRef.current;
    if (!container) return;
    const currentTop = container.scrollTop;
    // Programmatic scrolling updates the ref before the scroll event fires.
    // Compare the virtualization window against React state, otherwise it freezes.
    scrollOffsetRef.current = currentTop;
    setScrollOffset((previous) =>
      Math.abs(currentTop - previous) > 15 ? currentTop : previous
    );
    // Filtering and mode switching can shrink scrollHeight: the browser
    // will clamp the previous programmatic position to the new list bounds.
    const expectedTop = Math.max(
      0,
      Math.min(
        expectedScrollTopRef.current,
        Math.max(0, container.scrollHeight - container.clientHeight)
      )
    );
    if (Math.abs(currentTop - expectedTop) <= 2) {
      expectedScrollTopRef.current = expectedTop;
      return;
    }
    lastManualNavTimeRef.current = Date.now();
    if (followPlayback) setFollowPlayback(false);
  }, [followPlayback]);

  // ── Copy plain cue text ────────────────────────────────────────────────────
  const handleCopyText = useCallback(
    (line: Parameters<typeof SubtitleLineRow>[0]["line"], e: React.MouseEvent) => {
      e.stopPropagation();
      navigator.clipboard
        .writeText(line.text)
        .then(() => {
          setCopiedIndex(line.index);
          if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
          copyTimerRef.current = setTimeout(
            () => setCopiedIndex(null),
            2000
          );
        })
        .catch((err) =>
          console.error("Не удалось скопировать реплику:", err)
        );
    },
    []
  );

  // ── Seek to cue on click ───────────────────────────────────────────────────
  const handleSeek = useCallback(
    (line: Parameters<typeof SubtitleLineRow>[0]["line"]) => {
      // Clear search anchor and remember selected row for arrow-key navigation
      resetNavAnchor(line.index);
      lastManualNavTimeRef.current = Date.now();
      setClickedLineIndex(line.index);
      if (clickedTimerRef.current) clearTimeout(clickedTimerRef.current);
      clickedTimerRef.current = setTimeout(
        () => setClickedLineIndex(null),
        1500
      );
      seekTo(line.start);
    },
    [seekTo, resetNavAnchor]
  );

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div
      className="subtitles-modal-overlay"
      style={{
        position: "fixed",
        bottom: "var(--bottom-overlays-bottom, 94px)",
        right: `${offsetX}px`,
        height: "calc(100% - var(--bottom-overlays-bottom, 94px) - 60px)",
        maxHeight: "calc(100% - var(--bottom-overlays-bottom, 94px) - 60px)",
        width: `${modalWidth}px`,
        maxWidth: "calc(100vw - 28px)",
        minWidth: `min(${
          viewMode === "technical"
            ? TECH_MODAL_MIN_WIDTH
            : MIN_MODAL_WIDTH
        }px, calc(100vw - 28px))`,
        transition: isAutoAdapting
          ? "width 0.22s cubic-bezier(0.16, 1, 0.3, 1), right 0.22s cubic-bezier(0.16, 1, 0.3, 1)"
          : "none",
        pointerEvents: "none",
        zIndex: "var(--z-controls)",
        display: "flex",
        flexDirection: "column",
      }}
      >
      <MotionSurface kind="popover" glslTracked={!isOpaque}
        {...glassSurface(!isCapsule && !isOpaque && "subtitles", { motion: "none" })} className={`media-info__section subtitles-search-card ${
          isCapsule ? "subtitles-search-card--capsule" : ""
        } ${
          isOpaque ? "subtitles-search-card--opaque" : ""
        } ${
          ""
        } ${
          isResizing || isDragging ? "subtitles-search-card--resizing" : ""
        }`}
        style={{
          display: "flex",
          flexDirection: "column",
          height: "100%",
          maxHeight: "100%",
          pointerEvents: "auto",
        }}
        onClick={(e) => e.stopPropagation()}
        >
        {/* Left resize handle */}
        <div
          className="subtitles-search-card__resize-handle"
          onMouseDown={handleResizeStart}
          onDoubleClick={handleResetWidth}
        />

        {/* Header */}
        <SubtitlesModalHeader
          viewMode={viewMode}
          isOpaque={isOpaque}
          isAnalyzing={isAnalyzing}
          isCapsule={isCapsule}
          onToggleViewMode={handleToggleViewMode}
          onToggleOpaque={handleToggleOpaque}
          onReanalyze={handleReanalyze}
          onClose={handleClose}
          onDragStart={handleDragHeaderStart}
          onResetPosition={handleResetPosition}
        />

        {/* Track bar */}
        {subTracks.length > 0 ? (
          isCapsule ? (
            <div
              className={`subtitles-capsule-row subtitles-capsule-row--tracks ${
                isTrackPickerOpen ? "subtitles-capsule-row--open" : ""
              }`}
              style={{
                position: "relative",
                zIndex: isTrackPickerOpen ? 30 : 3,
              }}
            >
              {/* Card 1: Track selector */}
              <div {...glassSurface(!isOpaque && "subtitles", { motion: "none" })} className="subtitles-card subtitles-card--track-picker">
                <TrackPicker
                  subTracks={subTracks}
                  activeTrack={activeTrack}
                  currentDisplayedTrack={currentDisplayedTrack}
                  selectedTrackId={selectedTrackId}
                  isOpen={isTrackPickerOpen}
                  onToggle={() => setIsTrackPickerOpen((prev) => !prev)}
                  onSelect={handlePickTrack}
                  onDisable={handlePickerDisable}
                  pickerRef={trackPickerRef}
                />
              </div>

              {/* Card 2: Follow (speech-follow toggle button) */}
              <button
                type="button"
                onClick={() => setFollowPlayback((prev) => !prev)}
                {...glassSurface(!isOpaque && "subtitles", { motion: "hover", selected: followPlayback })} className={`subtitles-card subtitles-card--follow-btn hover-bright ${
                  followPlayback ? "subtitles-card--follow-btn--active" : ""
                }`}
                title={dict.subtitlesSearch.followTooltip}
              >
                <Radio size={14} />
                <span>{dict.subtitlesSearch.tracking}</span>
              </button>
            </div>
          ) : (
            <div
              className={`subtitles-search-card__track-row ${
                isTrackPickerOpen ? "subtitles-search-card__track-row--open" : ""
              }`}
              style={{
                display: "flex",
                gap: "var(--space-4)",
                alignItems: "center",
                marginBottom: "var(--space-5)",
                flexShrink: 0,
                position: "relative",
                zIndex: isTrackPickerOpen ? 30 : 3,
              }}
            >
              <TrackPicker
                subTracks={subTracks}
                activeTrack={activeTrack}
                currentDisplayedTrack={currentDisplayedTrack}
                selectedTrackId={selectedTrackId}
                isOpen={isTrackPickerOpen}
                onToggle={() => setIsTrackPickerOpen((prev) => !prev)}
                onSelect={handlePickTrack}
                onDisable={handlePickerDisable}
                pickerRef={trackPickerRef}
              />

              <button
                type="button"
                onClick={() => setFollowPlayback((prev) => !prev)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "var(--space-3)",
                  padding: "7px 12px",
                  background: followPlayback
                    ? "var(--surface-accent-subtle)"
                    : "var(--surface-level-3)",
                  border: "1px solid",
                  borderColor: followPlayback
                    ? "var(--accent)"
                    : "var(--border-pill)",
                  borderRadius: "var(--radius-control)",
                  color: followPlayback
                    ? "var(--accent-text)"
                    : "var(--text-secondary)",
                  fontSize: "var(--fs-sm)",
                  fontWeight: 600,
                  cursor: "pointer",
                  flexShrink: 0,
                  transition: "background-color var(--t-fast) var(--ease-smooth), border-color var(--t-fast) var(--ease-smooth), color var(--t-fast) var(--ease-smooth), filter var(--t-fast) var(--ease-smooth)",
                }}
                className={`subtitles-search-card__follow-btn hover-bright ${
                  followPlayback ? "subtitles-search-card__follow-btn--active" : ""
                }`}
                title={dict.subtitlesSearch.followTooltip}
              >
                <Radio size={13} />
                <span>{dict.subtitlesSearch.tracking}</span>
              </button>
            </div>
          )
        ) : (
          <div
            {...glassSurface(isCapsule && !isOpaque && "subtitles", { motion: "none" })} className={`subtitles-search-card__no-tracks ${isCapsule ? "subtitles-card" : ""}`}
            style={{
              padding: "8px 12px",
              background: isCapsule ? undefined : "rgba(255, 255, 255, 0.03)",
              borderRadius: isCapsule ? undefined : "var(--radius-control)",
              color: "var(--text-muted)",
              fontSize: "var(--fs-sm)",
              marginBottom: isCapsule ? 0 : "var(--space-5)",
              textAlign: "center",
            }}
          >
            {dict.subtitlesSearch.noTracks}
          </div>
        )}

        {/* Search bar */}
        <SubtitleSearchBar
          glassCard={isCapsule && !isOpaque}
          searchQuery={searchQuery}
          totalLines={lines.length}
          totalWords={corpusStats.totalWords}
          filteredCount={filteredLines.length}
          navAnchor={navAnchor}
          navPos={navPos}
          analyzedTrackTitle={analyzedTrackTitle}
          subDelay={subDelay}
          isAnalyzing={isAnalyzing}
          inputRef={inputRef}
          onSearchChange={setSearchQuery}
          onSearchKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              jumpToMatch(e.shiftKey ? -1 : 1);
            }
          }}
          onJumpPrev={() => jumpToMatch(-1)}
          onJumpNext={() => jumpToMatch(1)}
          onClearSearch={() => setSearchQuery("")}
          onStepDelay={(base, shift) =>
            handleStepSubDelay(shift ? base * 5 : base)
          }
        />

        {/* Subtitle cue list */}
        <div {...glassSurface(isCapsule && !isOpaque && "subtitles-list", { motion: "none" })} className="scroll-surface subtitles-search-card__list-surface">
          <div
            ref={listContainerRef}
            onScroll={handleListScroll}
            onWheel={(e) => {
              // Disable follow mode only on significant vertical scroll;
              // horizontal trackpad gestures and zero delta leave mode untouched.
              if (
                followPlayback &&
                e.deltaY !== 0 &&
                Math.abs(e.deltaY)> Math.abs(e.deltaX)
              ) {
                setFollowPlayback(false);
              }
            }}
            data-lg-mutation="scroll" className="custom-scrollbar subtitles-search-card__list"
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: "auto",
              // Scroll offset during virtual window replacement is controlled by the list itself.
              overflowAnchor: "none",
              scrollbarGutter: "stable",
              display: "flex",
              flexDirection: "column",
              gap: "var(--space-2)",
              paddingRight: "var(--space-2)",
            }}
            >
            {/* Empty states */}
            {(isAnalyzing && lines.length === 0) ||
            lines.length === 0 ||
            filteredLines.length === 0 ? (
              <SubtitleEmptyState
                isAnalyzing={isAnalyzing && lines.length === 0}
                isLinesEmpty={lines.length === 0}
                analyzeError={analyzeError}
                searchQuery={searchQuery}
                onLoadExternal={handleLoadExternalSubtitles}
              />
            ) : (
              <div
                style={{
                  paddingTop: `${paddingTop}px`,
                  paddingBottom: `${paddingBottom}px`,
                  display: "flex",
                  flexDirection: "column",
                  gap: "var(--space-2)",
                }}
                >
                {visibleLines.map((line) => {
                  const isActive = line.index === activeLineIndex;
                  return (
                    <div
                      key={line.index}
                      ref={isActive ? activeLineElRef : null}
                      data-sub-idx={line.index}
                      >
                      <SubtitleLineRow
                        line={line}
                        isActive={isActive}
                        isNavTarget={line.index === navAnchor}
                        searchQuery={searchQuery}
                        isCopied={copiedIndex === line.index}
                        viewMode={viewMode}
                        rawFormat={rawFormat}
                        locale={activeSubLocale}
                        onToggleRawFormat={setRawFormat}
                        onSeek={handleSeek}
                        onCopy={handleCopyText}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </MotionSurface>
    </div>
  );
}
