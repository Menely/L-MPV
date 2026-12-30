import { useVideoZoom } from "./hooks/useVideoZoom";
import { AnimatePresence } from "motion/react";
import { toggleAmbientMode } from "./utils/ambientPreviewQueue";
import { upscaleErrorMessage, upscaleFailureReasonMessage } from "./utils/upscaleCompatibility";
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
import type { UpscaleRuntimeState } from "./components/upscale/types";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { EmptyScreen } from "./components/player/EmptyScreen";
import "./index.css";
import { Titlebar } from "./components/player/Titlebar";
import { FileDragPreview } from "./components/player/FileDragPreview";
import { PlayerControls } from "./components/player/PlayerControls";
import { formatSpeedValue } from "./components/player/controls/SpeedPopover";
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
import { triggerScreenshotEffect } from "./utils/screenshotFeedback";
import { emitScreenshotSaved } from "./components/modals/screenshots/types";
import { triggerVolumeFeedback } from "./utils/volumeFeedback";
import {
  resolveActiveUpdateRelease,
  type UpdateInfo,
} from "./components/modals/update/updateTypes";
import { useAppUpdater } from "./hooks/useAppUpdater";
import { getVisualizerConfig, saveVisualizerConfig, VisualizerMode } from "./components/player/AudioVisualizer";
import { applyAccentColor } from "./theme/colors";
import {
  VIDEO_MOUSE_ACTIONS,
} from "./utils/hotkeyUtils";
import { getFavoriteModel } from "./utils/favoriteModel";
import { normalizeAmbientSettings } from "./utils/ambientSettingsUtils";
import { getDict, getEffectiveLocale, saveLocale, type Locale } from "./i18n";
import {
  getSavedSeekStepSeconds,
  getSavedSkipOpeningSeconds,
  triggerSeekIndicator,
} from "./utils/seekUtils";
import { useFileDrop } from "./hooks/useFileDrop";
import { useHotkeysState, useKeydownDispatcher } from "./hooks/useGlobalHotkeys";
import { useModalRouter } from "./hooks/useModalRouter";
import { useStartupReveal } from "./hooks/useStartupReveal";
import { subtitleControlsOffset } from "./utils/subtitleUiGeometry";
import { AmbientOverlay } from "./components/player/ambient";
import type { AmbientMode } from "./utils/ambientSettingsUtils";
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
  const isSteppingRef = useRef(false);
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

  // ─── Top-left frame OSD display ────
  const triggerFrameOsd = useCallback(async () => {
    try {
      await new Promise(r => setTimeout(r, 60));
      const frame = await invoke<number>("get_frame_number");
      const count = await invoke<number>("get_frame_count");
      triggerOsd(`${frame} / ${count}`, 2000, false, "frame");
    } catch (e) {
      console.error(e);
    }
  }, [triggerOsd]);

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

  const handleOpenFile = useCallback(async (filePath?: string) => {
    try {
      if (filePath) {
        await invoke("open_file", { path: filePath });
        return;
      }
      const file = await open({
        multiple: false,
        directory: false,
        filters: [
          {
            name: "Video",
            extensions: [
              "mkv",
              "mp4",
              "avi",
              "mov",
              "webm",
              "yuv",
            ],
          },
        ],
      });
      if (file) {
        await invoke("open_file", { path: file });
      }
    } catch (err) {
      console.error("Ошибка открытия файла:", err);
      const dict = getDict(getEffectiveLocale());
      triggerOsd(dict.osd.openFileErr, 3200, true);
    }
  }, [triggerOsd]);

  const executeAction = useCallback(async (actionId: string, coords?: { x: number; y: number }) => {
    const {
      hasMedia: curHasMedia,
      mediaInfo: curMediaInfo,
      togglePause: curTogglePause,
      seekBy: curSeekBy,
      setVolume: curSetVolume,
      toggleFullscreen: curToggleFullscreen,
      cycleAudioTrack: curCycleAudioTrack,
      cycleSubTrack: curCycleSubTrack,
      isPlaylistOpen: curIsPlaylistOpen,
      setIsPlaylistOpen: curSetIsPlaylistOpen,
      showSettings: curShowSettings,
      prolongControlsIfActive: curProlongControlsIfActive,
    } = latestRef.current;

    const curLocale = getEffectiveLocale();
    const dict = getDict(curLocale);

    switch (actionId) {
      case "togglePause":
        curProlongControlsIfActive();
        if (curHasMedia) {
          try {
            await curTogglePause();
          } catch (e) {
            console.error(e);
          }
        }
        break;
      case "seekBack": {
        curProlongControlsIfActive();
        const step = getSavedSeekStepSeconds();
        triggerSeekIndicator("left", step);
        await curSeekBy(-step);
        break;
      }
      case "seekForward": {
        curProlongControlsIfActive();
        const step = getSavedSeekStepSeconds();
        triggerSeekIndicator("right", step);
        await curSeekBy(step);
        break;
      }
      case "skipOpening": {
        curProlongControlsIfActive();
        const seconds = getSavedSkipOpeningSeconds();
        await curSeekBy(seconds);
        break;
      }
      case "volumeUp":
        curProlongControlsIfActive();
        if (curMediaInfo) {
          const prevVolume = curMediaInfo.volume ?? 100;
          const volume = Math.min(150, prevVolume + 5);
          curSetVolume(volume);
          triggerVolumeFeedback(volume, prevVolume);
        }
        break;
      case "volumeDown":
        curProlongControlsIfActive();
        if (curMediaInfo) {
          const prevVolume = curMediaInfo.volume ?? 100;
          const volume = Math.max(0, prevVolume - 5);
          curSetVolume(volume);
          triggerVolumeFeedback(volume, prevVolume);
        }
        break;
      case "toggleMute":
        if (curMediaInfo) {
          const prevVolume = curMediaInfo.volume;
          const volume = prevVolume === 0 ? 100 : 0;
          curSetVolume(volume);
          triggerVolumeFeedback(volume, prevVolume);
        }
        break;
      case "fullscreen":
        curToggleFullscreen();
        break;
      case "frameBack":
        if (isSteppingRef.current) return;
        isSteppingRef.current = true;
        try {
          await invoke("frame_back_step");
          triggerFrameOsd();
        } finally {
          isSteppingRef.current = false;
        }
        break;
      case "frameForward":
        if (isSteppingRef.current) return;
        isSteppingRef.current = true;
        try {
          await invoke("frame_step");
          triggerFrameOsd();
        } finally {
          isSteppingRef.current = false;
        }
        break;
      case "openFile":
        handleOpenFile();
        break;
      case "copyFrame":
        try {
          const dataUrl = await invoke<string>("copy_frame_to_clipboard");
          triggerScreenshotEffect("copy", dataUrl ? { dataUrl } : null);
          triggerOsd(dict.osd.frameCopied, 2000, false, "screenshot");
        } catch (err) {
          console.error(err);
        }
        break;
      case "copyFrameWithSubs":
        try {
          const dataUrl = await invoke<string>("copy_frame_to_clipboard_with_subtitles");
          triggerScreenshotEffect("copy", dataUrl ? { dataUrl } : null);
          triggerOsd(dict.osd.frameCopied, 2000, false, "screenshot");
        } catch (err) {
          console.error(err);
        }
        break;
      case "screenshot":
        try {
          const relPath = await invoke<string>("take_screenshot");
          triggerScreenshotEffect("save", relPath ? { relPath } : null);
          emitScreenshotSaved();
          triggerOsd(dict.osd.frameSaved, 2000, false, "screenshot");
        } catch (err) {
          console.error(err);
        }
        break;
      case "screenshotsGallery":
        setShowScreenshots((v) => {
          const next = !v;
          if (next) {
            setIsPlaylistOpen(false);
            setShowMediaInfo(false);
            setShowChapters(false);
            setShowSubtitlesSearch(false);
            setShowUpdateToast(false);
            closeSettings();
            closeContextMenu();
          }
          return next;
        });
        break;
      case "screenshotWithSubs":
        try {
          const relPath = await invoke<string>("take_screenshot_with_subtitles");
          triggerScreenshotEffect("save", relPath ? { relPath } : null);
          emitScreenshotSaved();
          triggerOsd(dict.osd.frameSaved, 2000, false, "screenshot");
        } catch (err) {
          console.error(err);
        }
        break;
      case "fileInfo":
        setShowMediaInfo((v) => {
          const next = !v;
          if (next) {
            setShowChapters(false);
            setShowScreenshots(false);
            setShowSubtitlesSearch(false);
          }
          return next;
        });
        break;
      case "detailedMediaInfo":
        invoke("toggle_mediainfo_window", { path: mediaInfo?.path || null }).catch(console.error);
        break;
      case "chapters":
        setShowChapters((v) => {
          const next = !v;
          if (next) {
            setShowMediaInfo(false);
            setShowScreenshots(false);
            setShowSubtitlesSearch(false);
          }
          return next;
        });
        break;
      case "searchSubtitles":
        setShowSubtitlesSearch((v) => {
          const next = !v;
          if (next) {
            setShowMediaInfo(false);
            setShowChapters(false);
            setShowScreenshots(false);
          }
          return next;
        });
        break;
      case "settings":
        if (curShowSettings) {
          closeSettings();
        } else {
          openSettings();
        }
        break;
      case "toggleVisualizer": {
        const cfg = getVisualizerConfig();
        const nextEnabled = !cfg.enabled;
        saveVisualizerConfig({ ...cfg, enabled: nextEnabled });
        triggerOsd(dict.osd.visualizerStatus(nextEnabled), 1500, false, "visualizer");
        break;
      }
      case "cycleVisualizerMode": {
        const cfg = getVisualizerConfig();
        const modes: VisualizerMode[] = ["waveform", "spectrum", "bars", "matrix", "ribbon", "particles", "circular", "blob", "strings"];
        const nextIdx = (modes.indexOf(cfg.mode) + 1) % modes.length;
        const nextMode = modes[nextIdx];
        saveVisualizerConfig({ ...cfg, enabled: true, mode: nextMode });
        triggerOsd(dict.osd.visualizerMode(nextMode), 1500, false, "visualizer");
        break;
      }
      case "rotateVideo": {
        try {
          const curRot = (mediaInfo as any)?.rotation || 0;
          const nextRot = (curRot + 90) % 360;
          await invoke("set_rotation", { degrees: nextRot });
          window.dispatchEvent(new Event("l-mpv-preview-transform-changed"));
          triggerOsd(dict.osd.rotation(nextRot), 1500, false, "rotate");
        } catch (e) {
          console.error(e);
        }
        break;
      }
      case "toggleLanguage": {
        const nextLocale: Locale = curLocale === "ru" ? "en" : "ru";
        saveLocale(nextLocale);
        const langName = nextLocale === "ru" ? "Русский" : "English";
        const nextDict = getDict(nextLocale);
        const osdMsg = nextDict.osd.languageSwitched(langName);
        triggerOsd(osdMsg, 1500, false, "language");
        break;
      }
      case "resetZoom":
        resetVideoZoom();
        break;
      case "playlist":
        curSetIsPlaylistOpen(!curIsPlaylistOpen);
        break;
      case "openContextMenu":
        if (contextMenuRef.current || (Date.now() - lastContextMenuCloseTimeRef.current < 250)) {
          closeContextMenu();
        } else if (coords) {
          setContextMenu({ x: coords.x, y: coords.y });
        } else {
          setContextMenu({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
        }
        break;
      case "cycleAudioTrack":
        curCycleAudioTrack();
        break;
      case "cycleSubTrack":
        curCycleSubTrack();
        break;
      case "toggleAudioMenu":
        window.dispatchEvent(new CustomEvent("l-mpv-toggle-popover", { detail: { type: "audio" } }));
        break;
      case "toggleSubMenu":
        window.dispatchEvent(new CustomEvent("l-mpv-toggle-popover", { detail: { type: "sub" } }));
        break;
      case "playlistPrev":
        invoke("playlist_prev").catch(console.error);
        break;
      case "playlistNext":
        invoke("playlist_next").catch(console.error);
        break;
      case "speedUp":
        if (curMediaInfo) {
          const newSpeed = Math.min(4.0, (curMediaInfo.speed || 1.0) + 0.25);
          invoke("set_speed", { speed: newSpeed }).catch(console.error);
          triggerOsd(dict.osd.speed(formatSpeedValue(newSpeed)), 1400, false, "speed");
        }
        break;
      case "speedDown":
        if (curMediaInfo) {
          const newSpeed = Math.max(0.25, (curMediaInfo.speed || 1.0) - 0.25);
          invoke("set_speed", { speed: newSpeed }).catch(console.error);
          triggerOsd(dict.osd.speed(formatSpeedValue(newSpeed)), 1400, false, "speed");
        }
        break;
      case "speedReset":
        invoke("set_speed", { speed: 1.0 }).catch(console.error);
        triggerOsd(dict.osd.speed(formatSpeedValue(1.0)), 1400, false, "speed");
        break;
      case "toggleShuffle":
        invoke("toggle_shuffle").catch(console.error);
        break;
      case "alwaysOnTop":
        try {
          const appWindow = getCurrentWindow();
          const current = await appWindow.isAlwaysOnTop();
          await appWindow.setAlwaysOnTop(!current);
          window.dispatchEvent(new CustomEvent("l-mpv-action", { detail: actionId }));
        } catch (e) { console.error(e); }
        break;
      case "toggleRepeat":
        window.dispatchEvent(new CustomEvent("l-mpv-action", { detail: actionId }));
        break;
      case "toggleAmbient":
        try {
          const res = normalizeAmbientSettings(await toggleAmbientMode());
          const labels: Record<AmbientMode, string> = {
            off: dict.settings.cmenuUI.ambientOff,
            blur: dict.settings.cmenuUI.ambientBlur,
            ambilight: dict.settings.cmenuUI.ambientAmbilight,
          };
          triggerOsd(dict.osd.ambientMode(labels[res.mode] || res.mode), 2000, false, "ambient");
          window.dispatchEvent(new CustomEvent("l-mpv-ambient-changed", { detail: res }));
          window.dispatchEvent(new Event("l-mpv-settings-changed"));
        } catch (e) {
          console.error("Ошибка переключения подсветки полос:", e);
        }
        break;
      case "upscaleStats": {

        try {
          const mode = localStorage.getItem("l-mpv-upscale-mode") || "off";
          const backend = localStorage.getItem("l-mpv-upscale-backend") || "DirectML";
          const slot = parseInt(localStorage.getItem("l-mpv-upscale-slot") || "1001", 10);
          const selectedModel = localStorage.getItem("l-mpv-upscale-selected-model") || "";

          // If stats OSD is already open, pressing the hotkey again hides it (toggle)
          const currentOsd = getOsdText();
          if (currentOsd && currentOsd.startsWith("4K AI Upscaling:")) {
            clearOsd();
            break;
          }

          const [status, runtime] = await Promise.all([
            invoke<{
              models: Array<{ slot: number; display_name: string; filename: string; has_engine_1080p: boolean }>;
              gpu_info?: { name: string; recommended_backend: string; supports_tensorrt: boolean };
            }>("get_upscale_status").catch(() => null),
            invoke<UpscaleRuntimeState>("get_upscale_runtime_state").catch(() => null),
          ]);

          const isHideModelNames = localStorage.getItem("l-mpv-hide-model-names") === "true";
          const rt = dict.settings.upscaling.runtime;

          if (runtime?.phase === "failed") {
            const reasonText = upscaleFailureReasonMessage(runtime.failure_reason, dict);
            const detailLine = runtime.last_error ? `\n${runtime.last_error}` : "";
            triggerOsd(
              `${dict.osd.upscaleError(rt.failedPrefix(reasonText))}${detailLine}\n${rt.logsSavedHint}`,
              5500,
              true,
              "sparkles",
            );
            break;
          }

          if (mode === "ai") {
            const modelIndex = status?.models?.findIndex((m) => m.slot === slot || m.filename === selectedModel);
            const modelNumber = modelIndex !== undefined && modelIndex !== -1 ? modelIndex + 1 : 1;
            const activeModel = status?.models?.find((m) => m.slot === slot || m.filename === selectedModel);
            const rawName = activeModel?.display_name || (selectedModel ? selectedModel.replace(/\.onnx$/i, "") : (curLocale === "en" ? `Slot #${slot}` : `Слот #${slot}`));
            const modelName = isHideModelNames ? (curLocale === "en" ? `Model #${modelNumber}` : `Модель #${modelNumber}`) : rawName;
            
            let backendDesc = backend;
            if (backend === "TensorRT") {
              backendDesc = activeModel?.has_engine_1080p
                ? "NVIDIA TensorRT 11 (1080p Engine)"
                : "NVIDIA TensorRT 11 (JIT Dynamic)";
            } else if (backend === "DirectML") {
              backendDesc = "DirectML (GPU OnnxRuntime)";
            }

            let videoStats = "";
            if (runtime?.phase === "active" && runtime.input_resolution && runtime.output_resolution) {
              const fmt = runtime.hwdec_format ? ` (${runtime.hwdec_format})` : "";
              videoStats = `\n${rt.activeWithRes(runtime.input_resolution, runtime.output_resolution)}${fmt}`;
            } else if (runtime?.phase === "building_engine") {
              videoStats = `\n${rt.buildingEngine}`;
            } else if (runtime?.phase === "passthrough") {
              videoStats = `\n${rt.passthrough}`;
            } else if (runtime?.phase === "starting") {
              videoStats = `\n${rt.starting}`;
            } else if (runtime?.phase === "idle") {
              videoStats = `\n${rt.idle}`;
            } else if (mediaInfo?.width && mediaInfo?.height) {
              const fpsText = mediaInfo.fps ? ` @ ${mediaInfo.fps.toFixed(2)} fps` : "";
              videoStats = curLocale === "en"
                ? `\nVideo: ${mediaInfo.width}×${mediaInfo.height}${fpsText}`
                : `\nВидео: ${mediaInfo.width}×${mediaInfo.height}${fpsText}`;
            }

            const message = dict.osd.upscaleStatsAi(slot, modelName, backendDesc, videoStats);
            triggerOsd(message, 4000, false, "sparkles");
          } else {
            let gpuHint = "";
            if (status?.gpu_info?.name) {
              gpuHint = `\nGPU: ${status.gpu_info.name} (${status.gpu_info.recommended_backend})`;
            }
            const message = dict.osd.upscaleStatsOff(gpuHint);
            triggerOsd(message, 3500, false, "sparkles");
          }
        } catch (e) {
          console.error("Ошибка отображения статистики апскейлинга:", e);
        }
        break;
      }
      case "upscaleOff":
        try {
          const backend = localStorage.getItem("l-mpv-upscale-backend") || "DirectML";
          await invoke("switch_upscale_network_hotkey", { slot: 0, backend });
          localStorage.setItem("l-mpv-upscale-mode", "off");
          triggerOsd(dict.osd.upscaleOff, 2000, false, "sparkles");
          window.dispatchEvent(new Event("l-mpv-settings-changed"));
        } catch (e) { console.error("Ошибка отключения апскейлинга:", e); triggerOsd(dict.osd.upscaleError(upscaleErrorMessage(e, dict)), 3000, true); }
        break;
      case "upscaleFavorite": {
        try {
          const favorite = getFavoriteModel();
          if (!favorite) {
            triggerOsd(dict.osd.upscaleNoFavorite, 2500, false, "sparkles");
            break;
          }
          const models = await invoke<Array<{ slot: number; display_name: string; filename: string }>>("scan_onnx_models").catch(() => []);
          const targetModel = models.find((m) => m.filename === favorite);

          if (!targetModel) {
            triggerOsd(dict.osd.upscaleFavoriteNotFound(favorite), 2500, false, "sparkles");
            break;
          }

          const backend = localStorage.getItem("l-mpv-upscale-backend") || "DirectML";
          const mode = localStorage.getItem("l-mpv-upscale-mode") || "off";
          const curSlot = Number(localStorage.getItem("l-mpv-upscale-slot") || 1001);
          const curModel = localStorage.getItem("l-mpv-upscale-selected-model") || "";
          const isFavoriteActive = mode === "ai" && (curModel ? curModel === targetModel.filename : curSlot === targetModel.slot);

          if (isFavoriteActive) {
            await invoke("switch_upscale_network_hotkey", { slot: 0, backend });
            localStorage.setItem("l-mpv-upscale-mode", "off");
            triggerOsd(dict.osd.upscaleOff, 2000, false, "sparkles");
          } else {
            await invoke("switch_upscale_network_hotkey", { slot: targetModel.slot, backend });
            localStorage.setItem("l-mpv-upscale-mode", "ai");
            localStorage.setItem("l-mpv-upscale-slot", String(targetModel.slot));
            localStorage.setItem("l-mpv-upscale-selected-model", targetModel.filename);

            const isHideModelNames = localStorage.getItem("l-mpv-hide-model-names") === "true";
            const modelTitle = isHideModelNames
              ? dict.osd.upscaleFavoriteLabel
              : targetModel.display_name;
            triggerOsd(dict.osd.upscaleModel(modelTitle), 2000, false, "sparkles");
          }

          window.dispatchEvent(new Event("l-mpv-settings-changed"));
        } catch (e) {
          console.error("Ошибка переключения избранной модели по хоткею:", e);
          if (String(e).includes("UPSCALE_FILTER_FAILED")) {
            localStorage.setItem("l-mpv-upscale-mode", "off");
            window.dispatchEvent(new Event("l-mpv-settings-changed"));
          }
          triggerOsd(dict.osd.upscaleError(upscaleErrorMessage(e, dict)), 3000, true);
        }
        break;
      }
      case "upscaleNet1":
      case "upscaleNet2":
      case "upscaleNet3":
      case "upscaleNet4":
      case "upscaleNet5":
      case "upscaleNet6":
      case "upscaleNet7":
      case "upscaleNet8":
      case "upscaleNet9": {
        try {
          const index = parseInt(actionId.replace("upscaleNet", ""), 10) - 1;
          const models = await invoke<Array<{ slot: number; display_name: string; filename: string }>>("scan_onnx_models").catch(() => []);
          const targetModel = models[index];

          if (targetModel) {
            const slot = targetModel.slot;
            const backend = localStorage.getItem("l-mpv-upscale-backend") || "DirectML";

            // Selecting any model via hotkey always activates "ai" mode
            await invoke("switch_upscale_network_hotkey", { slot, backend });
            localStorage.setItem("l-mpv-upscale-mode", "ai");
            localStorage.setItem("l-mpv-upscale-slot", String(slot));
            localStorage.setItem("l-mpv-upscale-selected-model", targetModel.filename);

            const isHideModelNames = localStorage.getItem("l-mpv-hide-model-names") === "true";
            const modelTitle = isHideModelNames ? (curLocale === "en" ? `Model #${index + 1}` : `Модель #${index + 1}`) : targetModel.display_name;

            triggerOsd(dict.osd.upscaleModel(modelTitle), 2000, false, "sparkles");

            window.dispatchEvent(new Event("l-mpv-settings-changed"));
          } else {
            triggerOsd(dict.osd.upscaleModelNotFound(index + 1), 2000, false, "sparkles");
          }
        } catch (e) {
          console.error("Ошибка переключения нейросети по хоткею:", e);
          if (String(e).includes("UPSCALE_FILTER_FAILED")) {
            localStorage.setItem("l-mpv-upscale-mode", "off");
            window.dispatchEvent(new Event("l-mpv-settings-changed"));
          }
          triggerOsd(dict.osd.upscaleError(upscaleErrorMessage(e, dict)), 3000, true);
        }
        break;
      }
    }
  }, [clearOsd, closeSettings, getOsdText, handleOpenFile, openSettings, triggerFrameOsd, triggerOsd]);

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
