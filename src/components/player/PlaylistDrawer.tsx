import { glassSurface } from "../../theme/liquidGlass/surfaceRoles";
import { SelectionRail } from "../motion/SelectionRail";
import { useMotionAllowed } from "../motion/useMotionAllowed";
import { computePlaylistRevealScrollTop } from "./playlistScroll";
import { buildPlaylistFilesSignature } from "../../utils/playlistState";
import React, {
  useEffect, useLayoutEffect, useState, useRef, useCallback, useMemo,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { usePlayerState, usePlayerProgress, PlaylistItem } from "../../contexts/PlayerStateContext";
import { useTranslation } from "../../i18n/LanguageContext";
import { showOsd } from "../../hooks/useOsd";
import { AnimatePresence } from "motion/react";
import { MotionSurface } from "../motion/MotionSurface";
import { hoverRailHostClass, useHoverRail } from "../motion/useHoverRail";
import { HoverRailTrack } from "../motion/HoverRailTrack";
import { getActiveUiScale } from "../../theme/tokens";
import { X, Search, Clapperboard, GripVertical } from "lucide-react";
import { PinMorphIcon } from "./controls/PinMorphIcon";
import { RefreshMorphIcon } from "../common/RefreshMorphIcon";
import { PlayingEqualizerBars } from "../common/PlayingEqualizerBars";
import { WatchedCheckIcon } from "../common/WatchedCheckIcon";
import { EmptyState } from "../settings/components/SettingBlocks";
import { ExplorerPanel } from "./ExplorerPanel";
import { SavedPlaylistPanel } from "./SavedPlaylistPanel";
import { savedPlaylistSource } from "../../utils/savedPlaylists";
import { usePinnedNavigationPanel } from "../../hooks/usePinnedNavigationPanel";
import "../../styles/player/navigation-panel-position.css";
import { DEFAULT_NAVIGATION_WIDTH, MIN_NAVIGATION_WIDTH, savedNavigationWidth, savedNavigationTab, saveNavigationTab, type NavigationPanelTab } from "../../utils/explorerPanel";
import { notifyLiquidGlassAnimation, notifyLiquidGlassSync } from "../../theme/liquidGlass/LiquidGlassSync";
import {
  type ControlBarStyle,
  getSavedControlBarStyle,
} from "../../theme/controlBarStyle";

/** Watch progress data for a single playlist item. */
interface WatchProgressInfo {
  position: number;
  duration: number;
  progress_percent: number;
}

interface PlaylistItemRowProps {
  item: PlaylistItem;
  isCurrent: boolean;
  isPlaying?: boolean;
  onPlay: (index: number) => void;
  itemRef?: (el: HTMLButtonElement | null) => void;
  /** Watch progress percentage from 0 to 100. 0 = unknown or unwatched. */
  watchProgress?: number;
  /** Whether initial mount may animate the watched checkmark draw (suppressed while virtual scrolling). */
  allowMountCheckDraw?: boolean;
}

/**
 * Memoized playlist item row component with watch progress indicator.
 * A thin Netflix/YouTube-style Watch Progress Bar is shown at the bottom
 * of the card when the file has been watched between 2% and 90%.
 * At >= 90% completion, a "Watched" checkmark icon is displayed.
 */
const PlaylistItemRow = React.memo(function PlaylistItemRow({
  item,
  isCurrent,
  isPlaying = false,
  onPlay,
  itemRef,
  watchProgress = 0,
  allowMountCheckDraw = true,
}: PlaylistItemRowProps) {
  const isWatched = watchProgress >= 90;
  // Show bar once playback has started (from 0.5% progress)
  const showProgress = watchProgress >= 0.5;
  const showWatched = !isCurrent && isWatched;
  const prevShownWatchedRef = useRef<boolean | null>(null);
  const becameWatchedLive = prevShownWatchedRef.current === false && showWatched;
  const shouldDrawCheck = prevShownWatchedRef.current === null ? allowMountCheckDraw : becameWatchedLive;

  useEffect(() => {
    prevShownWatchedRef.current = showWatched;
  }, [showWatched]);

  return (
    <button
      type="button"
      ref={itemRef}
      data-hover-rail-target="true"
      className={`playlist-item ${
        isCurrent ? "playlist-item--current" : ""
      } ${isWatched ? "playlist-item--watched" : ""}`}
      aria-current={isCurrent ? "true" : undefined}
      onClick={() => onPlay(item.index)}
      title={item.filename}
      >
      <div className="playlist-item__num">{item.index + 1}</div>
      <div className="playlist-item__icon">
        {isCurrent ? (
          <PlayingEqualizerBars playing={isPlaying} size={14} />
        ) : showWatched ? (
          <WatchedCheckIcon
            size={15}
            animate={shouldDrawCheck}
            className="playlist-item__watched-icon"
          />
        ) : (
          <Clapperboard size={14} />
        )}
      </div>
      <div className="playlist-item__title">{item.title}</div>
      {/* Watch Progress Bar: Netflix-style progress strip */}
      {showProgress && (
        <div className="playlist-item__progress-track">
          <div
            data-lg-mutation="attributes" className={`playlist-item__progress-fill ${
              isWatched ? "playlist-item__progress-fill--watched" : ""
            }`}
            style={{ width: `${isWatched ? 100 : Math.min(100, Math.max(0, watchProgress))}%` }}
          />
        </div>
      )}
    </button>
  );
});

/** Hidden drawers do not subscribe to frequent playback progress. */
function PlaylistProgressObserver({ onChange }: { onChange: (value: { duration: number; percent: number }) => void }) {
  const { position, duration } = usePlayerProgress();
  useEffect(() => {
    onChange({ duration, percent: duration > 0 ? Math.min(100, Math.max(0, position / duration * 100)) : 0 });
  }, [position, duration, onChange]);
  return null;
}

const DEFAULT_PLAYLIST_WIDTH = DEFAULT_NAVIGATION_WIDTH;
const PLAYLIST_WIDTH_STORAGE_KEY = "l-mpv-playlist-width";

/**
 * Safely retrieves saved playlist drawer width from localStorage.
 * Returns default 480px if missing or invalid.
 */
const getInitialPlaylistWidth = savedNavigationWidth;

export function PlaylistDrawer() {
  const { isPlaylistOpen, setIsPlaylistOpen, playlist, setPlaylist, refreshPlaylist, mediaInfo } = usePlayerState();
  const { dict } = useTranslation();
  const motionAllowed = useMotionAllowed();
  const [controlBarStyle, setControlBarStyle] = useState<ControlBarStyle>(() => getSavedControlBarStyle());
  const [searchQuery, setSearchQuery] = useState("");
  const [activeTab, setActiveTab] = useState<NavigationPanelTab>(savedNavigationTab);
  const [hasExplorerOpened, setHasExplorerOpened] = useState(() => activeTab === "explorer");
  if (activeTab === "explorer" && !hasExplorerOpened) {
    setHasExplorerOpened(true);
  }
  const [explorerSearch, setExplorerSearch] = useState("");
  const [explorerPath, setExplorerPath] = useState<string>();
  const [savedSource, setSavedSource] = useState(() => Boolean(savedPlaylistSource()));
  const folderPaths = useMemo(() => playlist.map(item => item.filename), [playlist]);
  const changeTab = (tab: NavigationPanelTab) => { setActiveTab(tab); saveNavigationTab(tab); };

  useEffect(() => {
    const handleStyleChanged = () => {
      setControlBarStyle(getSavedControlBarStyle());
    };
    window.addEventListener("l-mpv-settings-changed", handleStyleChanged);
    window.addEventListener("l-mpv-control-bar-style-changed", handleStyleChanged);
    return () => {
      window.removeEventListener("l-mpv-settings-changed", handleStyleChanged);
      window.removeEventListener("l-mpv-control-bar-style-changed", handleStyleChanged);
    };
  }, []);

  const isCapsule = controlBarStyle === "capsule";
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [drawerWidth, setDrawerWidth] = useState<number>(getInitialPlaylistWidth);
  const [isResizing, setIsResizing] = useState(false);

  const drawerWidthRef = useRef(drawerWidth);
  drawerWidthRef.current = drawerWidth;

  const isResizingRef = useRef(false);
  const activeResizeCleanupRef = useRef<(() => void) | null>(null);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const currentItemElRef = useRef<HTMLButtonElement | null>(null);
  const contentContainerRef = useRef<HTMLDivElement>(null);

  // Clean up all active timers, global styles, and listeners on unmount
  useEffect(() => {
    return () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      activeResizeCleanupRef.current?.();
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, []);

  const [liveProgress, setLiveProgress] = useState({ duration: 0, percent: 0 });

  // Batch-load watch progress data via IPC when opening or refreshing the playlist.
  const [watchProgressMap, setWatchProgressMap] = useState<
    Record<string, WatchProgressInfo>
  >({});

  const fetchWatchProgress = useCallback(async (items: PlaylistItem[]) => {
    if (items.length === 0) return;
    try {
      const paths = items.map((item) => item.filename);
      const result = await invoke<Record<string, WatchProgressInfo>>(
        "get_watch_history_batch",
        { paths }
      );
      setWatchProgressMap((prev) => {
        const prevKeys = Object.keys(prev);
        const nextKeys = Object.keys(result);
        if (
          prevKeys.length === nextKeys.length &&
          nextKeys.every((k) => prev[k]?.progress_percent === result[k]?.progress_percent)
        ) {
          return prev;
        }
        return result;
      });
    } catch (err) {
      console.error("Ошибка загрузки данных просмотра:", err);
    }
  }, []);

  const playlistFilesSignature = useMemo(
    () => buildPlaylistFilesSignature(playlist),
    [playlist],
  );
  const lastFetchedWatchSigRef = useRef<string>("");

  useEffect(() => {
    if (!isPlaylistOpen) {
      lastFetchedWatchSigRef.current = "";
      return;
    }
    if (!playlistFilesSignature || lastFetchedWatchSigRef.current === playlistFilesSignature) {
      return;
    }
    lastFetchedWatchSigRef.current = playlistFilesSignature;
    void fetchWatchProgress(playlist);
  }, [isPlaylistOpen, playlistFilesSignature, playlist, fetchWatchProgress]);


  /**
   * Smooth dragging of the playlist's left edge with rAF frame sync,
   * delta calculation, and compensation for CSS --ui-scale zoom.
   */
  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    // Finish previous drag if it was left open
    activeResizeCleanupRef.current?.();

    const startX = e.clientX;
    const startWidth = drawerWidthRef.current;
    const zoom = getActiveUiScale();

    isResizingRef.current = true;
    setIsResizing(true);
    document.body.style.cursor = "ew-resize";
    document.body.style.userSelect = "none";

    let latestWidth = startWidth;
    let rafId: number | null = null;

    const onMouseMove = (moveEvent: MouseEvent) => {
      if (!isResizingRef.current) return;
      // Delta from start mouse position: left expands, right shrinks
      const deltaX = (startX - moveEvent.clientX) / zoom;
      const effectiveMaxWidth = Math.max(
        MIN_NAVIGATION_WIDTH,
        (window.innerWidth / zoom) - 28
      );
      const clampedWidth = Math.min(
        effectiveMaxWidth,
        Math.max(MIN_NAVIGATION_WIDTH, Math.round(startWidth + deltaX))
      );
      latestWidth = clampedWidth;

      if (rafId === null) {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          setDrawerWidth(latestWidth);
        });
      }
    };

    const cleanupResize = () => {
      if (!isResizingRef.current) return;
      isResizingRef.current = false;
      setIsResizing(false);

      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }

      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", cleanupResize);
      activeResizeCleanupRef.current = null;

      // Lock in final width and persist to storage
      setDrawerWidth(latestWidth);
      try {
        localStorage.setItem(PLAYLIST_WIDTH_STORAGE_KEY, latestWidth.toString());
        window.dispatchEvent(new Event("l-mpv-settings-changed"));
      } catch (err) {
        console.error("Ошибка сохранения ширины плейлиста:", err);
      }
    };

    activeResizeCleanupRef.current = cleanupResize;
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", cleanupResize);
  }, []);

  /**
   * Reset panel width to default 480px on double-click of resize handle.
   */
  const handleResetWidth = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDrawerWidth(DEFAULT_PLAYLIST_WIDTH);
    try {
      localStorage.setItem(PLAYLIST_WIDTH_STORAGE_KEY, DEFAULT_PLAYLIST_WIDTH.toString());
      window.dispatchEvent(new Event("l-mpv-settings-changed"));
    } catch (err) {
      console.error("Ошибка сброса ширины плейлиста:", err);
    }
  }, []);

  const handleClose = useCallback(() => {
    setIsPlaylistOpen(false);
  }, [setIsPlaylistOpen]);

  const handleRefresh = useCallback(async () => {
    if (isRefreshing) return;
    setRefreshTrigger((prev) => prev + 1);
    setIsRefreshing(true);
    try {
      await invoke("reload_folder_playlist");
      await refreshPlaylist();
    } catch (e) {
      console.error("Ошибка обновления плейлиста:", e);
    } finally {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => {
        setIsRefreshing(false);
      }, 500);
    }
  }, [isRefreshing, refreshPlaylist]);

  const currentItemIndex = useMemo(() => {
    return playlist.find((i) => i.current)?.index ?? -1;
  }, [playlist]);

  // Memoized filtering for performance on large playlists
  const filteredPlaylist = useMemo(() => {
    const trimmed = searchQuery.trim().toLowerCase();
    if (!trimmed) return playlist;
    return playlist.filter(
      (item) =>
        item.title.toLowerCase().includes(trimmed) ||
        item.filename.toLowerCase().includes(trimmed)
    );
  }, [playlist, searchQuery]);

  // List virtualization: render only visible window + overscan.
  // Row has CSS min-height 38px + padding; reserve 44px with margin.
  const ROW_H = 44;
  const OVERSCAN = 12;
  const [scrollTop, setScrollTop] = useState(0);
  const [viewHeight, setViewHeight] = useState(600);
  const wasPlaylistOpenRef = useRef(false);
  const prevTrackIndexRef = useRef<number>(-1);
  const hoverRail = useHoverRail({
    containerRef: contentContainerRef,
    syncKey: `${filteredPlaylist.length}:${controlBarStyle}`,
  });

  const handleListScroll = useCallback(() => {
    const el = contentContainerRef.current;
    if (!el) return;
    setScrollTop(el.scrollTop);
    setViewHeight(el.clientHeight || 600);
    hoverRail.handleScroll();
  }, [hoverRail]);

  useEffect(() => {
    const el = contentContainerRef.current;
    if (!el) return;
    setScrollTop(el.scrollTop);
    setViewHeight(el.clientHeight || 600);
    // Reset scroll on new search
    el.scrollTop = 0;
    setScrollTop(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery]);

  // Restore the virtual window's DOM scroll before paint when switching back.
  useLayoutEffect(() => {
    if (!isPlaylistOpen || activeTab !== "playlist") return;
    const el = contentContainerRef.current;
    if (el) {
      el.scrollTop = scrollTop;
      setScrollTop(el.scrollTop);
      setViewHeight(el.clientHeight || 600);
    }
    // Scroll events already synchronize scrollTop; this effect restores remounted DOM.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaylistOpen, drawerWidth, activeTab, savedSource]);

  // Instant auto-scroll to the currently playing item when opening the panel; smooth scroll when switching tracks live.
  useEffect(() => {
    if (!isPlaylistOpen || activeTab !== "playlist") {
      wasPlaylistOpenRef.current = false;
      return;
    }

    const isInitialOpen = !wasPlaylistOpenRef.current;
    const trackChangedWhileOpen = !isInitialOpen && prevTrackIndexRef.current !== currentItemIndex;
    wasPlaylistOpenRef.current = true;
    prevTrackIndexRef.current = currentItemIndex;

    const el = contentContainerRef.current;
    if (el) {
      const cur = el.querySelector<HTMLElement>(".playlist-item--current");
      let itemTop: number | null = cur ? cur.offsetTop : null;
      if (itemTop === null && currentItemIndex >= 0) {
        const filteredPos = filteredPlaylist.findIndex((item) => item.index === currentItemIndex);
        if (filteredPos >= 0) itemTop = filteredPos * ROW_H;
      }
      if (itemTop !== null) {
        const targetTop = computePlaylistRevealScrollTop({
          itemTop,
          rowHeight: ROW_H,
          scrollTop: el.scrollTop,
          clientHeight: el.clientHeight,
          scrollHeight: el.scrollHeight,
        });
        if (targetTop !== null) {
          const useSmooth = trackChangedWhileOpen && motionAllowed;
          el.scrollTo({
            top: targetTop,
            behavior: useSmooth ? "smooth" : "auto",
          });
          // Smooth scroll streams intermediate scrollTop via onScroll; only jump virtual slice on instant scroll.
          if (!useSmooth) {
            setScrollTop(targetTop);
          }
        }
      }
      return;
    }
    if (currentItemElRef.current) {
      currentItemElRef.current.scrollIntoView({
        block: "nearest",
        behavior: trackChangedWhileOpen && motionAllowed ? "smooth" : "auto",
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaylistOpen, currentItemIndex, filteredPlaylist, searchQuery, activeTab, savedSource, motionAllowed]);

  // Close on Escape and outside click
  useEffect(() => {
    if (!isPlaylistOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (drawerRef.current?.querySelector("[data-saved-playlist-editor]") || document.querySelector("[data-navigation-popover]")) return;
        e.preventDefault();
        e.stopPropagation();
        const currentSearch = activeTab === "playlist" ? searchQuery : explorerSearch;
        if (currentSearch) {
          if (activeTab === "playlist") setSearchQuery("");
          else setExplorerSearch("");
        } else {
          handleClose();
        }
      }
    };

    const handleClickOutside = (e: MouseEvent) => {
      if (isResizingRef.current) {
        return;
      }
      const target = e.target as Element | null;
      if (target?.closest("[data-navigation-popover]")) return;
      if (
        target &&
        typeof target.closest === "function" &&
        target.closest("#btn-playlist-drawer")
      ) {
        return;
      }
      if (drawerRef.current && target && !drawerRef.current.contains(target)) {
        handleClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("mousedown", handleClickOutside);

    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isPlaylistOpen, handleClose, searchQuery, activeTab, explorerSearch]);

  const handlePlayItem = useCallback(
    async (index: number) => {
      const target = playlist.find((p) => p.index === index);
      if (target?.current) {
        // This item is already playing
        return;
      }
      // Optimistic update of active item for instant UI feedback
      setPlaylist((prev) =>
        prev.map((item) => ({
          ...item,
          current: item.index === index,
        }))
      );
      try {
        await invoke("play_playlist_item", { index });
        // Update watch history for the track we just left
        fetchWatchProgress(playlist);
      } catch (e) {
        console.error("Ошибка воспроизведения файла из плейлиста", e);
        refreshPlaylist();
        showOsd(dict.osd.playlistPlayErr, { isError: true });
      }
    },
    [playlist, setPlaylist, refreshPlaylist, fetchWatchProgress, dict]
  );

  // Memoized track counter
  const countBadge = useMemo(() => {
    const total = playlist.length;
    if (total === 0) return "";
    const curIdx = playlist.findIndex((item) => item.current);
    return curIdx>= 0 ? `${curIdx + 1} / ${total}` : `${total}`;
  }, [playlist]);

  const pinnedPanel = usePinnedNavigationPanel(drawerRef, isPlaylistOpen);

  useLayoutEffect(() => {
    notifyLiquidGlassSync();
    notifyLiquidGlassAnimation(160);
  }, [isPlaylistOpen, activeTab, controlBarStyle, drawerWidth, pinnedPanel.pinned, savedSource, pinnedPanel.geometry]);

  return (
    <AnimatePresence>
      {isPlaylistOpen && (
        <MotionSurface kind="panel" key="navigation"
          ref={drawerRef}
          {...glassSurface(!isCapsule && "navigation", { before: true })} className={`playlist-drawer ${isCapsule ? "playlist-drawer--capsule" : ""} ${pinnedPanel.pinned ? "playlist-drawer--pinned" : ""}  ${
            isResizing ? "playlist-drawer--resizing" : ""
          }`}
          style={{
            width: `${drawerWidth}px`,
            maxWidth: "calc(100% - 28px)",
            minWidth: `min(${MIN_NAVIGATION_WIDTH}px, calc(100% - 28px))`,
            ...(pinnedPanel.geometry ? {
              top: `${pinnedPanel.geometry.top}px`,
              bottom: "auto", maxHeight: `${pinnedPanel.geometry.height}px`,
            } : {}),
          }}
          >
          <div
            className="playlist-drawer__resize-handle"
            onMouseDown={handleResizeStart}
            onDoubleClick={handleResetWidth}
          />
          <div className="playlist-drawer__header">
          <SelectionRail activeKey={activeTab} {...glassSurface(isCapsule && "navigation", { motion: "none" })} className="playlist-drawer__header-left navigation-panel__tabs" role="tablist" aria-label={dict.playlist.tabsLabel}>
            {(["playlist", "explorer"] as const).map(tab => <button key={tab} type="button" role="tab"
              id={`navigation-tab-${tab}`} aria-selected={activeTab === tab} aria-controls={`navigation-${tab}`}
              tabIndex={activeTab === tab ? 0 : -1} className="navigation-panel__tab"
              onClick={() => changeTab(tab)} onKeyDown={event => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault(); event.stopPropagation();
                const next = event.key === "Home" ? "playlist" : event.key === "End" ? "explorer" : tab === "playlist" ? "explorer" : "playlist";
                changeTab(next);
                event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`#navigation-tab-${next}`)?.focus();
              }}><span>{tab === "playlist" ? dict.playlist.title : dict.explorer.title}</span>
                {tab === "playlist" && !savedSource && countBadge && <span className="playlist-drawer__badge" aria-hidden="true">{countBadge}</span>}
              </button>)}
          </SelectionRail>
            <div {...glassSurface(isCapsule && "navigation", { motion: "none" })} className="playlist-drawer__header-actions">
              <button
                type="button"
                hidden={activeTab !== "playlist" || savedSource}
                disabled={activeTab !== "playlist" || savedSource}
                className="playlist-drawer__action-btn playlist-drawer__refresh"
                onClick={handleRefresh}
                aria-label={dict.playlist.refresh}
              >
                <RefreshMorphIcon
                  size={15}
                  spinning={isRefreshing}
                  triggerKey={refreshTrigger}
                />
              </button>
              {pinnedPanel.pinned && <button id="navigation-panel-drag" type="button" className="playlist-drawer__action-btn navigation-panel__grip"
                aria-label={dict.playlist.movePanel} title={dict.playlist.movePanel}
                onPointerDown={pinnedPanel.onGripPointerDown} onKeyDown={pinnedPanel.onGripKeyDown}>
                <GripVertical size={15} />
              </button>}
              <button id="navigation-panel-pin" type="button" className="playlist-drawer__action-btn navigation-panel__pin"
                aria-pressed={pinnedPanel.pinned} aria-label={pinnedPanel.pinned ? dict.playlist.unpin : dict.playlist.pin}
                title={pinnedPanel.pinned ? dict.playlist.unpin : dict.playlist.pin} onClick={pinnedPanel.togglePinned}>
                <PinMorphIcon pinned={pinnedPanel.pinned} size={16} />
              </button>
              <button
                type="button"
                className="playlist-drawer__close"
                onClick={handleClose}

                aria-label={dict.playlist.close}
                >
                <X size={18} strokeWidth={2.4} />
              </button>
            </div>
          </div>

          {hasExplorerOpened && (
            <div className="navigation-panel__explorer-host" hidden={activeTab !== "explorer"}
              style={activeTab !== "explorer" ? { display: "none" } : undefined} aria-hidden={activeTab !== "explorer"}>
              <ExplorerPanel isCapsule={isCapsule} active={isPlaylistOpen && activeTab === "explorer"} panelActive={isPlaylistOpen}
                onRequestActivate={() => changeTab("explorer")} search={explorerSearch} onSearch={setExplorerSearch}
                initialPath={explorerPath} onLocation={setExplorerPath} />
            </div>
          )}
          {activeTab === "playlist" && <SavedPlaylistPanel isCapsule={isCapsule} active={isPlaylistOpen} folderPaths={folderPaths}
            mediaPath={mediaInfo?.path ?? ""} refreshPlaylist={refreshPlaylist} onSourceChange={setSavedSource}
            onFolderRequested={async () => { await invoke("reload_folder_playlist"); await refreshPlaylist(); }}>
          <div {...glassSurface(isCapsule && "navigation", { motion: "none" })} className="playlist-drawer__search">
            <Search size={15} className="playlist-drawer__search-icon" />
            <input
              type="text"
              placeholder={dict.playlist.search}
              aria-label={dict.playlist.search}
              autoComplete="off"
              spellCheck={false}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" && contentContainerRef.current) {
                  e.preventDefault();
                  const firstBtn = contentContainerRef.current.querySelector<HTMLButtonElement>("button.playlist-item");
                  firstBtn?.focus();
                }
              }}
              className="playlist-drawer__search-input"
            />
            {searchQuery && (
              <button
                type="button"
                className="playlist-drawer__search-clear"
                onClick={() => setSearchQuery("")}

                aria-label={dict.playlist.clearSearch}
                >
                <X size={14} />
              </button>
            )}
          </div>

          {isPlaylistOpen && <PlaylistProgressObserver onChange={setLiveProgress} />}
          <div {...glassSurface(isCapsule && "navigation")} className="scroll-surface playlist-drawer__list-surface">
            <div
              ref={contentContainerRef}
              data-lg-mutation="scroll" className={hoverRailHostClass("playlist-drawer__content", hoverRail.hoverEnabled)}
              onScroll={handleListScroll}
              onPointerMove={hoverRail.handlePointerMove}
              onPointerLeave={hoverRail.handlePointerLeave}
            >
              <HoverRailTrack rail={hoverRail} />
              {filteredPlaylist.length === 0 ? (
                <EmptyState
                  icon={<Clapperboard size={24} />}
                  title={searchQuery ? dict.playlist.nothingFound : dict.playlist.empty}
                  desc={
                    searchQuery
                      ? dict.playlist.nothingFoundDesc
                      : dict.playlist.emptyDesc
                  }
                />
              ) : (() => {
                const isPlaying = !mediaInfo?.paused;
                // Render small lists in full without overhead
                if (filteredPlaylist.length <= 80) {
                  return filteredPlaylist.map((item) => {
                    const itemProgress = item.current && liveProgress.duration > 0
                      ? liveProgress.percent : watchProgressMap[item.filename]?.progress_percent ?? 0;
                    return (
                      <PlaylistItemRow
                        key={item.index}
                        item={item}
                        isCurrent={item.current}
                        isPlaying={item.current ? isPlaying : false}
                        onPlay={handlePlayItem}
                        itemRef={item.current ? (el) => { currentItemElRef.current = el; } : undefined}
                        watchProgress={itemProgress}
                      />
                    );
                  });
                }
                const total = filteredPlaylist.length;
                const start = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
                const end = Math.min(total, Math.ceil((scrollTop + viewHeight) / ROW_H) + OVERSCAN);
                const slice = filteredPlaylist.slice(start, end);
                return (
                  <>
                    {start > 0 && <div style={{ height: start * ROW_H, flexShrink: 0 }} aria-hidden="true" />}
                    {slice.map((item) => {
                      const itemProgress = item.current && liveProgress.duration > 0
                        ? liveProgress.percent : watchProgressMap[item.filename]?.progress_percent ?? 0;
                      return (
                        <PlaylistItemRow
                          key={item.index}
                          item={item}
                          isCurrent={item.current}
                          isPlaying={item.current ? isPlaying : false}
                          onPlay={handlePlayItem}
                          itemRef={item.current ? (el) => { currentItemElRef.current = el; } : undefined}
                          watchProgress={itemProgress}
                          allowMountCheckDraw={false}
                        />
                      );
                    })}
                    {end < total && <div style={{ height: (total - end) * ROW_H, flexShrink: 0 }} aria-hidden="true" />}
                  </>
                );
              })()}
            </div>
          </div>
          </SavedPlaylistPanel>}
        </MotionSurface>
      )}
    </AnimatePresence>
  );
}
