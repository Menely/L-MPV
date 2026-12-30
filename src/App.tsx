import { useVideoZoom } from "./hooks/useVideoZoom";
import { AnimatePresence } from "motion/react";
import {
  useState,
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
  lazy,
  Suspense,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { usePlayerState } from "./contexts/PlayerStateContext";
import { useOsd } from "./hooks/useOsd";
import { useAutoUpscale } from "./hooks/useAutoUpscale";
import { useUpscaleRuntimeMonitor } from "./hooks/useUpscaleRuntimeMonitor";
import { EmptyScreen } from "./components/player/EmptyScreen";
import "./index.css";
import { Titlebar } from "./components/player/Titlebar";
import { FileDragPreview } from "./components/player/FileDragPreview";
import { PlayerControls } from "./components/player/PlayerControls";
import { LiquidGlassSync } from "./theme/liquidGlass/LiquidGlassSync";
import { getPlayerTheme, subscribePlayerTheme } from "./theme/liquidGlass/preferences";
import {
  ContextMenuView,
  DeferredPlaylistDrawer,
  usePlayerOverlayPreload,
} from "./components/player/playerOverlayPreload";
import { SeekIndicator } from "./components/player/SeekIndicator";
import { VolumeIndicator } from "./components/player/VolumeIndicator";
import { GlassHud } from "./components/player/GlassHud";
import { ScreenshotFlashOverlay } from "./components/player/ScreenshotFlashOverlay";
import { triggerVolumeFeedback } from "./utils/volumeFeedback";
import {
  resolveActiveUpdateRelease,
  type UpdateInfo,
} from "./components/modals/update/updateTypes";
import { useAppUpdater } from "./hooks/useAppUpdater";
import { applyAccentColor } from "./theme/colors";
import {
  VIDEO_MOUSE_ACTIONS,
} from "./utils/hotkeyUtils";
import { getDict, getEffectiveLocale } from "./i18n";
import { usePlayerActions } from "./player/actions/usePlayerActions";
import { useFileDrop } from "./hooks/useFileDrop";
import { useHotkeysState, useKeydownDispatcher } from "./hooks/useGlobalHotkeys";
import { useModalRouter } from "./hooks/useModalRouter";
import { useStartupReveal } from "./hooks/useStartupReveal";
import { subtitleControlsOffset } from "./utils/subtitleUiGeometry";
import { AmbientOverlay } from "./components/player/ambient";
import {
  useSettingsModulePreload,
} from "./components/settings/lib/settingsModulePreload";
import { SettingsPresence } from "./components/settings/SettingsPresence";
import {
  MediaInfoModalView,
  useMediaInfoModulePreload,
} from "./components/modals/media-info-overlay/mediaInfoPreload";
// Settings and MediaInfo stay out of the startup bundle; warm them in idle time after playback.
const ChaptersModal = lazy(() =>
  import("./components/modals/ChaptersModal").then((m) => ({ default: m.ChaptersModal }))
);
const ScreenshotsModal = lazy(() =>
  import("./components/modals/ScreenshotsModal").then((m) => ({ default: m.ScreenshotsModal }))
);


const UpdateModal = lazy(() =>
  import("./components/modals/UpdateModal").then((m) => ({ default: m.UpdateModal }))
);
const UpdateToast = lazy(() =>
  import("./components/modals/UpdateModal").then((m) => ({ default: m.UpdateToast }))
);
const SubtitlesSearchModal = lazy(() =>
  import("./components/subtitles/SubtitlesSearchModal").then((m) => ({ default: m.SubtitlesSearchModal }))
);

function App() {
  const {
    hasMedia,
    isIdle,
    mediaInfo,
    isPlaylistOpen,
    setIsPlaylistOpen,
    togglePause,
    seekBy,
    setVolume,
    isFullscreen,
    toggleFullscreen,
    cycleAudioTrack,
    cycleSubTrack,
    loadTracks,
    prolongControlsIfActive,
  } = usePlayerState();

  const {
    contextMenu,
    setContextMenu,
    contextMenuRef,
    lastContextMenuCloseTimeRef,
    closeContextMenu,
    showMediaInfo,
    setShowMediaInfo,
    isMediaInfoOpen,
    setIsMediaInfoOpen,
    showChapters,
    setShowChapters,
    showScreenshots,
    setShowScreenshots,
    showSubtitlesSearch,
    setShowSubtitlesSearch,
    showSettings,
    pendingUpdate,
    setPendingUpdate,
    showUpdateModal,
    setShowUpdateModal,
    showUpdateToast,
    setShowUpdateToast,
    settingsStyle,
    openSettings,
    closeSettings,
    toggleSettings,
    toggleOverlay,
    toggleContextMenu,
  } = useModalRouter();
  const appUpdater = useAppUpdater();

  // When background download finishes, show the ready toast in the top-right corner
  useEffect(() => {
    if (appUpdater.phase === "ready" && !showUpdateModal) {
      setShowUpdateToast(true);
    }
  }, [appUpdater.phase, showUpdateModal]);
  const { osdText, osdIcon, isOsdClosing, isOsdError, triggerOsd, clearOsd, getOsdText } = useOsd();
  // Window reveal, auto-sizing, CLI/deep-link handling and recent-file tracking.
  const { startupPending } = useStartupReveal({
    hasMedia,
    mediaInfo,
    setIsMediaInfoOpen,
    triggerOsd,
  });
  const [isCursorInUpperHalf, setIsCursorInUpperHalf] = useState(false);
  const [hideControlsInUpperHalf, setHideControlsInUpperHalf] = useState<boolean>(() => {
    try {
      return localStorage.getItem("l-mpv-hide-controls-upper-half") === "true";
    } catch {
      return false;
    }
  });
  const [subtitlesAvoidUi, setSubtitlesAvoidUi] = useState<boolean>(() => {
    try {
      return localStorage.getItem("l-mpv-subtitles-avoid-ui") === "true";
    } catch {
      return false;
    }
  });
  
  const isPlaybackReady = hasMedia && Boolean(mediaInfo?.video_ready || mediaInfo?.video_track === false);
  useSettingsModulePreload(isPlaybackReady, settingsStyle, hasMedia);
  useMediaInfoModulePreload(isPlaybackReady);
  usePlayerOverlayPreload(isPlaybackReady, hasMedia);

  const mediaTitle = mediaInfo?.path ? mediaInfo.path.split(/[/\\]/).pop() || "" : "";

  const clickTimerRef = useRef<number | null>(null);
  const { wheel: zoomVideo, reset: resetVideoZoom } = useVideoZoom(
    hasMedia ? mediaInfo?.path : undefined,
    (zoom) => {
      const { osd } = getDict(getEffectiveLocale());
      triggerOsd(zoom === 0 ? osd.zoomReset : osd.zoomLevel(Math.round(2 ** zoom * 100)), 1100, false, "zoom");
    },
  );

  useEffect(() => {
    if (isPlaylistOpen) {
      setShowChapters(false);
      setShowScreenshots(false);
      setShowMediaInfo(false);
      closeSettings();
      setShowSubtitlesSearch(false);
    }
  }, [closeSettings, isPlaylistOpen]);

  useEffect(() => {
    const savedVol = localStorage.getItem('l-mpv-volume');
    if (savedVol) {
      const vol = parseFloat(savedVol);
      if (!isNaN(vol)) {
        invoke("set_volume", { volume: vol }).catch(console.error);
      }
    }
    
    const savedOpacity = localStorage.getItem('l-mpv-ui-opacity');
    if (savedOpacity) {
      document.documentElement.style.setProperty('--ui-opacity', savedOpacity);
    }

    // Static accents are already applied synchronously in `main.tsx` before first render;
    // only refresh dynamic Windows system accent asynchronously here.
    const savedAccent = localStorage.getItem('l-mpv-accent-color') || "#7fc7ff";
    if (savedAccent === 'windows') {
      invoke<string>("get_windows_accent_color")
        .then(color => applyAccentColor(color))
        .catch(() => applyAccentColor("#7fc7ff"));
    }

    // Upscaling is guaranteed to be disabled by default on every player launch
    localStorage.setItem("l-mpv-upscale-mode", "off");

    // Background update check (shows a subtle notification in the top-right corner).
    // Deferred by 1s after player startup.
    const updateCheckTimer = window.setTimeout(() => {
      invoke<UpdateInfo | null>("check_launch_and_update")
        .then((info) => {
          if (info && info.has_update) {
            setPendingUpdate(info);
            setShowUpdateToast(true);
          }
        })
        .catch((err) => {
          console.warn("Фоновая проверка обновлений пропущена:", err);
        });
    }, 1000);
    return () => window.clearTimeout(updateCheckTimer);
  }, []);

  // Sync panel auto-hide setting and subtitle anchoring to the UI
  useEffect(() => {
    invoke<boolean>("get_subtitles_avoid_ui")
      .then((val) => {
        setSubtitlesAvoidUi(val);
        localStorage.setItem("l-mpv-subtitles-avoid-ui", val ? "true" : "false");
      })
      .catch(() => {});

    const handleSettingsChange = () => {
      setHideControlsInUpperHalf(localStorage.getItem("l-mpv-hide-controls-upper-half") === "true");
      setSubtitlesAvoidUi(localStorage.getItem("l-mpv-subtitles-avoid-ui") === "true");
    };
    window.addEventListener("l-mpv-settings-changed", handleSettingsChange);
    return () => window.removeEventListener("l-mpv-settings-changed", handleSettingsChange);
  }, []);

  // Track cursor position (top edge of the screen in fullscreen mode)
  useEffect(() => {
    if (!hideControlsInUpperHalf) {
      setIsCursorInUpperHalf(false);
      return;
    }

    const handleMouseMove = (e: MouseEvent) => {
      // Check whether the cursor is over the top-right window control buttons (close, maximize, minimize)
      // Extended buffer zone (320px from right edge) so the UI does not hide while approaching the buttons
      const target = e.target as HTMLElement | null;
      const isOverWindowControls = Boolean(target?.closest(".titlebar__controls"));
      const isWindowControlsArea = e.clientX>= window.innerWidth - 320;

      // If cursor is over close/window buttons or approaching them — never hide the UI
      if (isOverWindowControls || isWindowControlsArea) {
        setIsCursorInUpperHalf(false);
        return;
      }

      // Hide only when fullscreen is active and cursor is raised to the very top (titlebar zone / top 65px)
      const isTopArea = isFullscreen && e.clientY <= 65;
      setIsCursorInUpperHalf(isTopArea);
    };

    const handleMouseLeave = () => {
      setIsCursorInUpperHalf(false);
    };

    window.addEventListener("mousemove", handleMouseMove, { passive: true });
    window.addEventListener("mouseleave", handleMouseLeave);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseleave", handleMouseLeave);
    };
  }, [hideControlsInUpperHalf, isFullscreen]);

  const shouldHideControlsInUpperHalf = hasMedia && hideControlsInUpperHalf && isCursorInUpperHalf;
  const isControlsVisible = hasMedia && !isIdle && !shouldHideControlsInUpperHalf;
  const playerTheme = useSyncExternalStore(subscribePlayerTheme, getPlayerTheme);
  const subtitleUpdateQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  // Measure the rendered panel: capsule, modern, docked and CSS zoom have
  // different heights. Layout changes must update subtitles without mouse input.
  useEffect(() => {
    if (!hasMedia) {
      subtitleUpdateQueueRef.current = subtitleUpdateQueueRef.current.catch(() => {}).then(() =>
        invoke("update_subtitles_avoid_ui", { controlsVisible: false }),
      ).catch(console.error);
      return;
    }
    const wrapper = document.querySelector<HTMLElement>(".player-controls-wrapper");
    let cancelled = false;
    let pending = false;
    let running = false;
    let lastApplied = "";
    const apply = async () => {
      pending = true;
      if (running) return;
      running = true;
      while (pending && !cancelled) {
        pending = false;
        const controls = wrapper?.querySelector<HTMLElement>(".player-controls");
        const bottom = wrapper ? parseFloat(getComputedStyle(wrapper).bottom) || 0 : 0;
        const offset = controls ? subtitleControlsOffset(
          controls.getBoundingClientRect().height, controls.offsetHeight, bottom,
        ) : 0;
        const controlsVisible = subtitlesAvoidUi && isControlsVisible && offset > 0;
        const args = { controlsVisible, windowHeight: window.innerHeight, controlsBottom: offset };
        const key = JSON.stringify(args);
        if (key === lastApplied) continue;
        try {
          const update = subtitleUpdateQueueRef.current.catch(() => {}).then(() => {
            if (!cancelled) return invoke("update_subtitles_avoid_ui", args);
          });
          subtitleUpdateQueueRef.current = update;
          await update;
          lastApplied = key;
        } catch (error) {
          console.error("Subtitle UI positioning failed:", error);
        }
      }
      running = false;
    };
    const observer = new ResizeObserver(() => { void apply(); });
    // The wrapper survives style switches; its panel subtree does not.
    if (wrapper) observer.observe(wrapper);
    const update = () => { void apply(); };
    window.addEventListener("resize", update);
    window.addEventListener("l-mpv-settings-changed", update);
    void apply();
    return () => {
      cancelled = true;
      observer.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("l-mpv-settings-changed", update);
    };
  }, [hasMedia, mediaInfo?.path, subtitlesAvoidUi, isControlsVisible, isFullscreen]);

  useAutoUpscale(mediaInfo?.path);
  useUpscaleRuntimeMonitor();

  const hotkeys = useHotkeysState();

  const latestRef = useRef({
    hasMedia,
    mediaInfo,
    isFullscreen,
    togglePause,
    seekBy,
    setVolume,
    toggleFullscreen,
    cycleAudioTrack,
    cycleSubTrack,
    loadTracks,
    isPlaylistOpen,
    setIsPlaylistOpen,
    showSettings,
    hotkeys,
    prolongControlsIfActive,
  });

  latestRef.current = {
    hasMedia,
    mediaInfo,
    isFullscreen,
    togglePause,
    seekBy,
    setVolume,
    toggleFullscreen,
    cycleAudioTrack,
    cycleSubTrack,
    loadTracks,
    isPlaylistOpen,
    setIsPlaylistOpen,
    showSettings,
    hotkeys,
    prolongControlsIfActive,
  };

  const { executeAction, handleOpenFile } = usePlayerActions({
    latestRef,
    openSettings,
    closeSettings,
    toggleOverlay,
    toggleContextMenu,
    resetVideoZoom,
    triggerOsd,
    clearOsd,
    getOsdText,
  });

  const handleVideoClick = useCallback(
    (e: React.MouseEvent) => {
      if (e.button !== 0) return;
      closeContextMenu();
      if (latestRef.current.isPlaylistOpen) {
        latestRef.current.setIsPlaylistOpen(false);
        return;
      }

      const curHotkeys = latestRef.current.hotkeys;
      let singleClickAction: string | null = null;
      let doubleClickAction: string | null = null;

      // Look up actions bound exclusively to the video canvas context
      for (const actionId of VIDEO_MOUSE_ACTIONS) {
        const codes = curHotkeys[actionId] || [];
        if (codes.includes("MouseLeft")) {
          singleClickAction = actionId;
        }
        if (codes.includes("MouseLeftDoubleClick")) {
          doubleClickAction = actionId;
        }
      }

      // Guaranteed safe defaults when clicking on video
      if (!singleClickAction) {
        singleClickAction = "togglePause";
      }
      if (!doubleClickAction) {
        doubleClickAction = "fullscreen";
      }

      const coords = { x: e.clientX, y: e.clientY };

      if (doubleClickAction) {
        if (clickTimerRef.current !== null) {
          window.clearTimeout(clickTimerRef.current);
          clickTimerRef.current = null;
          executeAction(doubleClickAction, coords);
        } else {
          clickTimerRef.current = window.setTimeout(() => {
            clickTimerRef.current = null;
            if (singleClickAction) {
              executeAction(singleClickAction, coords);
            }
          }, 220);
        }
      } else if (singleClickAction) {
        executeAction(singleClickAction, coords);
      }
    },
    [closeContextMenu, executeAction]
  );

  const handleVideoContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      if (latestRef.current.isPlaylistOpen) {
        latestRef.current.setIsPlaylistOpen(false);
        return;
      }

      // If context menu is already open or just closed,
      // another right-click should close it without reopening.
      if (contextMenuRef.current || (Date.now() - lastContextMenuCloseTimeRef.current < 250)) {
        closeContextMenu();
        return;
      }

      const curHotkeys = latestRef.current.hotkeys;
      let action: string | null = null;
      for (const actionId of VIDEO_MOUSE_ACTIONS) {
        if (actionId === "openContextMenu") continue;
        const codes = curHotkeys[actionId] || [];
        if (codes.includes("MouseRight")) {
          action = actionId;
          break;
        }
      }

      const coords = { x: e.clientX, y: e.clientY };
      if (action) {
        executeAction(action, coords);
      } else {
        setContextMenu(coords);
      }
    },
    [closeContextMenu, executeAction]
  );

  const handleVideoAuxClick = useCallback(
    (e: React.MouseEvent) => {
      if (e.button === 1) {
        e.preventDefault();
        if (latestRef.current.isPlaylistOpen) {
          latestRef.current.setIsPlaylistOpen(false);
          return;
        }
        const curHotkeys = latestRef.current.hotkeys;
        let action: string | null = null;
        for (const actionId of VIDEO_MOUSE_ACTIONS) {
          const codes = curHotkeys[actionId] || [];
          if (codes.includes("MouseMiddle")) {
            action = actionId;
            break;
          }
        }
        if (action) {
          executeAction(action, { x: e.clientX, y: e.clientY });
        }
      }
    },
    [executeAction]
  );

  // ─── Hotkeys ───────────────────────────────────────
  useKeydownDispatcher(executeAction, latestRef);

  // ─── Open file / attach external track ───────────────────
  const { handleDroppedFile, handleDragOver, handleDrop } = useFileDrop(latestRef);

  return (
    <div
      data-lg-root={hasMedia ? "media" : "idle"}
      data-lg-chrome-idle={((isIdle && hasMedia) || shouldHideControlsInUpperHalf) || undefined}
      className={`app-container ${
        isIdle && hasMedia ? "app-container--idle" : ""
      } ${!hasMedia ? "app-container--empty" : ""} ${
        shouldHideControlsInUpperHalf ? "app-container--hide-controls" : ""
      } ${isPlaylistOpen ? "app-container--playlist-open" : ""}`}
      onDrop={handleDrop}
      onDragOver={handleDragOver}
      >
      <FileDragPreview onFileDrop={handleDroppedFile} />
      <Titlebar title="L-MPV" mediaTitle={mediaTitle} />

      {/* Futuristic Glass HUD: floating notifications and centered Flash Play/Pause glyph */}
      <GlassHud
        osdText={osdText}
        osdIcon={osdIcon}
        isOsdClosing={isOsdClosing}
        isOsdError={isOsdError}
      />

      <div
        className={`video-area ${!hasMedia ? "video-area--empty" : ""}`}
        data-tauri-drag-region={undefined}
        onClick={handleVideoClick}
        onContextMenu={handleVideoContextMenu}
        onAuxClick={handleVideoAuxClick}
        onWheel={(e) => {
          if (hasMedia && mediaInfo) {
            if (e.ctrlKey) {
              e.preventDefault();
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = (e.clientX - rect.left - rect.width / 2) / rect.width;
              const relY = (e.clientY - rect.top - rect.height / 2) / rect.height;

              if (rect.width > 0 && rect.height > 0) zoomVideo(e.deltaY, relX, relY);
            } else {
              const currentVol = mediaInfo.volume;
              const delta = e.deltaY < 0 ? 5 : -5;
              const newVol = Math.max(0, Math.min(150, currentVol + delta));
              setVolume(newVol);
              triggerVolumeFeedback(newVol, currentVol);
            }
          }
        }}
      >
        <AmbientOverlay
          hasMedia={hasMedia}
          isFullscreen={isFullscreen}
          mediaPath={mediaInfo?.path}
          videoReady={Boolean(mediaInfo?.video_ready)}
        />

        {!hasMedia && !startupPending && <EmptyScreen paused={showSettings || showUpdateModal} />}
      </div>

      <LiquidGlassSync
        enabled={hasMedia && playerTheme === "glass"}
        visible={isControlsVisible || showMediaInfo}
        videoReady={Boolean(mediaInfo?.video_ready)}
        mediaPath={mediaInfo?.path ?? ""}
      />
      {hasMedia && (
        <PlayerControls
          controlsVisible={isControlsVisible}
          onOpenSettings={openSettings}
          showMediaInfo={showMediaInfo}
          showDetailedMediaInfo={isMediaInfoOpen}
          showChapters={showChapters}
          onShowMediaInfo={() => {
            setIsPlaylistOpen(false);
            setShowChapters(false);
            setShowScreenshots(false);
            setShowMediaInfo(true);
          }}
          onToggleMediaInfo={() => {
            setIsPlaylistOpen(false);
            setShowChapters(false);
            setShowScreenshots(false);
            setShowMediaInfo((v) => !v);
          }}
          onToggleDetailedMediaInfo={() => {
            setIsPlaylistOpen(false);
            setShowChapters(false);
            setShowScreenshots(false);
            setShowMediaInfo(false);
            invoke("toggle_mediainfo_window", { path: mediaInfo?.path || null }).catch(console.error);
          }}
          onCloseChapters={() => setShowChapters(false)}
          onOpenScreenshots={() => {
            setIsPlaylistOpen(false);
            setShowChapters(false);
            setShowMediaInfo(false);
            setShowSubtitlesSearch(false);
            setShowUpdateToast(false);
            closeSettings();
            setShowScreenshots(true);
          }}
          onOpenSubtitlesSearch={() => {
            setIsPlaylistOpen(false);
            setShowChapters(false);
            setShowScreenshots(false);
            setShowMediaInfo(false);
            setShowSubtitlesSearch(true);
          }}
        />
      )}

      {/* Pop-up YouTube-style fast seek indicator overlay */}
      <SeekIndicator />
      <VolumeIndicator />
      <ScreenshotFlashOverlay />

      <AnimatePresence>
        {contextMenu && (
          <Suspense key="context-menu" fallback={null}>
            <ContextMenuView
              x={contextMenu.x}
              y={contextMenu.y}
              onClose={closeContextMenu}
              onOpenFile={handleOpenFile}
              onShowMediaInfo={() => {
                setIsPlaylistOpen(false);
                setShowChapters(false);
                setShowScreenshots(false);
                setShowMediaInfo(true);
                closeContextMenu();
              }}
              onShowDetailedMediaInfo={() => {
                setIsPlaylistOpen(false);
                setShowChapters(false);
                setShowScreenshots(false);
                setShowMediaInfo(false);
                invoke("open_mediainfo_window", { path: mediaInfo?.path || null }).catch(console.error);
                closeContextMenu();
              }}
              onShowChapters={() => {
                setIsPlaylistOpen(false);
                setShowScreenshots(false);
                setShowMediaInfo(false);
                setShowChapters(true);
                closeContextMenu();
              }}
              onShowScreenshots={() => {
                setIsPlaylistOpen(false);
                setShowMediaInfo(false);
                setShowChapters(false);
                setShowSubtitlesSearch(false);
                setShowUpdateToast(false);
                closeSettings();
                setShowScreenshots(true);
                closeContextMenu();
              }}
              onShowSubtitlesSearch={() => {
                setIsPlaylistOpen(false);
                setShowMediaInfo(false);
                setShowChapters(false);
                setShowScreenshots(false);
                setShowSubtitlesSearch(true);
                closeContextMenu();
              }}
              onShowSettings={toggleSettings}
            />
          </Suspense>
        )}

        {showMediaInfo && (
          <Suspense key="media-info" fallback={null}>
            <MediaInfoModalView
              onClose={() => setShowMediaInfo(false)}
            />
          </Suspense>
        )}

        {showChapters && (
          <Suspense key="chapters" fallback={null}>
            <ChaptersModal
              onClose={() => setShowChapters(false)}
            />
          </Suspense>
        )}

        {showScreenshots && (
          <Suspense key="screenshots-gallery" fallback={null}>
            <ScreenshotsModal
              onClose={() => setShowScreenshots(false)}
            />
          </Suspense>
        )}

        {showSubtitlesSearch && (
          <Suspense key="subtitles" fallback={null}>
            <SubtitlesSearchModal
              onClose={() => setShowSubtitlesSearch(false)}
            />
          </Suspense>
        )}

      </AnimatePresence>

      <SettingsPresence
        isOpen={showSettings}
        viewStyle={settingsStyle}
        onClose={closeSettings}
        onShowUpdate={(info) => {
          closeSettings();
          if (appUpdater.phase === "error") {
            appUpdater.clearError();
          }
          setShowUpdateToast(false);
          setPendingUpdate(info);
          setShowUpdateModal(true);
        }}
      />

      <AnimatePresence>
        {showUpdateModal && pendingUpdate && (
          <Suspense key="update-dialog" fallback={null}>
            <UpdateModal
              updateInfo={pendingUpdate}
              updater={appUpdater}
              onClose={() => {
                setShowUpdateModal(false);
                if (appUpdater.phase === "downloading" || appUpdater.phase === "ready") {
                  setShowUpdateToast(true);
                }
              }}
            />
          </Suspense>
        )}

        {showUpdateToast && (pendingUpdate || appUpdater.targetRelease) && !showUpdateModal && (
          <Suspense key="update-toast" fallback={null}>
            <UpdateToast
              updateInfo={
                resolveActiveUpdateRelease(
                  appUpdater.phase,
                  appUpdater.targetRelease,
                  pendingUpdate
                )!
              }
              updater={appUpdater}
              onOpenModal={() => {
                const target = resolveActiveUpdateRelease(
                  appUpdater.phase,
                  appUpdater.targetRelease,
                  pendingUpdate
                );
                if (target) {
                  setPendingUpdate(target);
                }
                setShowUpdateToast(false);
                setShowUpdateModal(true);
              }}
              onClose={() => setShowUpdateToast(false)}
            />
          </Suspense>
        )}

      </AnimatePresence>

      <DeferredPlaylistDrawer isOpen={isPlaylistOpen} />
    </div>
  );
}

export default App;
