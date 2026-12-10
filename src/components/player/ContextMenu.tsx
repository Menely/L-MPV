import { saveAmbientSettings } from "../../utils/ambientPreviewQueue";
import { useEffect, useLayoutEffect, useCallback, useRef, useState, useMemo } from "react";
import { usePlayerState } from "../../contexts/PlayerStateContext";
import { useTranslation } from "../../i18n/LanguageContext";
import { showOsd } from "../../hooks/useOsd";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getSavedLayout, LAYOUT_CHANGED_EVENT, type LayoutEntry } from "../../utils/contextMenuLayout";
import { ChevronRight, ExternalLink } from "lucide-react";
import {
  TrackDownloadActionButton,
  TrackLiquidProgressFill,
} from "./controls/track-popover/TrackDownloadVisuals";
import { getCustomHotkeys } from "../../utils/hotkeyUtils";
import { triggerScreenshotEffect } from "../../utils/screenshotFeedback";
import {
  type TimeDisplayPosition,
  getSavedTimePosition,
  saveTimePosition,
} from "../../utils/timePositionUtils";
import {
  type RecentFile,
  getRecentFiles,
  clearRecentFiles,
} from "../../utils/recentFilesUtils";
import {
  type TimeFormatMode,
  getSavedTimeFormat,
  saveTimeFormat,
} from "../../utils/timeFormatUtils";
import {
  type ControlBarStyle,
  getSavedControlBarStyle,
  saveControlBarStyle,
} from "../../theme/controlBarStyle";
import {
  type PlayerTheme,
  getPlayerTheme,
  setPlayerTheme,
} from "../../theme/liquidGlass/preferences";
import { notifyLiquidGlassAnimation, notifyLiquidGlassSync } from "../../theme/liquidGlass/LiquidGlassSync";
import {
  loadUserPresets,
  applySettingsPreset,
  getSavedActivePresetId,
  type SettingsPreset,
} from "../../utils/presetsUtils";
import { useSurfaceDismiss } from "../motion/useSurfaceDismiss";
import { MotionSurface } from "../motion/MotionSurface";
import type { ModelFileItem, UpscaleStatus, UpscaleSettings } from "../upscale/types";
import type { AmbientMode } from "../../utils/ambientSettingsUtils";
import { normalizeAmbientSettings } from "../../utils/ambientSettingsUtils";
import {
  getHeatmapConfig,
  saveHeatmapConfig,
  HEATMAP_CONFIG_CHANGED_EVENT,
  type HeatmapConfig,
  type HeatmapDataSource,
  type HeatmapStyle,
} from "./heatmap";
import {
  type MenuItem,
  buildContextMenuItems,
  groupMenuItems,
  groupSubmenuChildren,
  ContextMenuSubmenu,
  ContextMenuGroupCard,
  getMenuIconMotion,
  useMenuHoverRail,
} from "./contextMenu/index";
import {
  loadExternalAudioTrack,
  loadExternalSubtitleTrack,
} from "../../utils/externalTrackLoader";
import { formatSpeedValue } from "./controls/SpeedPopover";

interface ContextMenuProps {
  /** X coordinate to display the menu. */
  x: number;
  /** Y coordinate to display the menu. */
  y: number;
  /** Handler to close the menu. */
  onClose: () => void;
  /** Open file. */
  onOpenFile?: (filePath?: string) => void;
  /** Open file info modal. */
  onShowMediaInfo: () => void;
  /** Open detailed MediaInfo properties window. */
  onShowDetailedMediaInfo?: () => void;
  /** Open chapters panel. */
  onShowChapters: () => void;
  /** Open subtitles search modal. */
  onShowSubtitlesSearch?: () => void;
  /** Open settings modal. */
  onShowSettings: () => void;
}

/** Helper to safely read the UI scale factor. */
function getUiScale(): number {
  if (typeof window === "undefined") return 1;
  const zoomStr = getComputedStyle(document.documentElement).getPropertyValue("--ui-scale").trim();
  const zoom = zoomStr ? parseFloat(zoomStr) : 1;
  return Number.isNaN(zoom) || zoom <= 0 ? 1 : zoom;
}

/**
 * Computes a safe vertical range (in CSS pixels accounting for zoom)
 * so the context menu and its submenus never overlap the top Titlebar
 * or bottom control bar in either L-MPV or Liquid Glass theme.
 */
function getSafeVerticalBounds(zoom: number): { minY: number; maxY: number } {
  if (typeof window === "undefined") return { minY: 8, maxY: 800 };
  const cssInnerHeight = window.innerHeight / zoom;
  const rootStyle = getComputedStyle(document.documentElement);

  const titlebar = document.querySelector<HTMLElement>(".titlebar");
  const titlebarHeight = titlebar ? Math.max(46, titlebar.offsetHeight) : 46;
  const minY = titlebarHeight + 6;

  const overlayBottomVar = parseFloat(rootStyle.getPropertyValue("--bottom-overlays-bottom")) || 0;
  const wrapper = document.querySelector<HTMLElement>(".player-controls-wrapper");
  const controls = wrapper?.querySelector<HTMLElement>(".player-controls");
  let controlsReserved = 0;
  if (wrapper && controls) {
    const bottomBase = parseFloat(getComputedStyle(wrapper).bottom) || 0;
    const strip = wrapper.querySelector<HTMLElement>(".waveform-activity-strip--visible");
    const stripExtra = strip ? strip.offsetHeight + 8 : 0;
    controlsReserved = bottomBase + controls.offsetHeight + stripExtra + 14;
  }

  const reservedBottom = Math.max(8, overlayBottomVar, controlsReserved);
  const maxY = Math.max(minY + 120, cssInnerHeight - reservedBottom);
  return { minY, maxY };
}

export function ContextMenu({
  x,
  y,
  onClose,
  onOpenFile,
  onShowMediaInfo,
  onShowDetailedMediaInfo,
  onShowChapters,
  onShowSubtitlesSearch,
  onShowSettings,
}: ContextMenuProps) {
  const { dict } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);
  const [activeSubmenu, setActiveSubmenu] = useState<string | null>(null);
  const [activeNestedSubmenu, setActiveNestedSubmenu] = useState<string | null>(null);
  const mainHoverRail = useMenuHoverRail(menuRef, activeSubmenu);
  const closeTimerRef = useRef<number | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const nestedCloseTimerRef = useRef<number | null>(null);
  const nestedOpenTimerRef = useRef<number | null>(null);
  const styleSwitchGuardUntilRef = useRef<number>(0);
  const prevOriginCoordsRef = useRef<{ x: number; y: number } | null>(null);

  const {
    mediaInfo,
    hasMedia,
    tracks,
    loadTracks,
    selectAudioTrack,
    selectSubTrack,
    disableSubtitles,
    downloadingTrackKey,
    trackDownloadState,
    handleDownloadTrack,
    handleCancelDownloadTrack,
  } = usePlayerState();

  const [currentSpeed, setCurrentSpeed] = useState<number>(1.0);
  const [currentRotation, setCurrentRotation] = useState<number>(0);
  const [frameMode, setFrameMode] = useState<"stretch" | "fit" | "fill">("fit");
  const [repeatMode, setRepeatMode] = useState<0 | 1 | 2>(0);
  const [ambientMode, setAmbientMode] = useState<AmbientMode>("off");
  const [currentTimePos, setCurrentTimePos] = useState<TimeDisplayPosition>(() => getSavedTimePosition());
  const [timeFormat, setTimeFormat] = useState<TimeFormatMode>(() => getSavedTimeFormat());
  const [playerTheme, setPlayerThemeState] = useState<PlayerTheme>(() => getPlayerTheme());
  const [controlBarStyle, setControlBarStyle] = useState<ControlBarStyle>(() =>
    getSavedControlBarStyle(getPlayerTheme()),
  );
  const lastClassicStyleRef = useRef<"modern" | "docked">(
    controlBarStyle === "docked" ? "docked" : "modern",
  );
  useEffect(() => {
    if (controlBarStyle !== "capsule") {
      lastClassicStyleRef.current = controlBarStyle;
    }
  }, [controlBarStyle]);
  const [recentFiles, setRecentFiles] = useState<RecentFile[]>(() => getRecentFiles());
  const [menuLayout, setMenuLayout] = useState<LayoutEntry[]>(() => getSavedLayout());

  // User presets states
  const [userPresets, setUserPresets] = useState<SettingsPreset[]>([]);
  const [activePresetId, setActivePresetId] = useState<string | null>(() => getSavedActivePresetId());

  // Upscaling models states
  const [upscaleModels, setUpscaleModels] = useState<ModelFileItem[]>([]);
  const [upscaleMode, setUpscaleMode] = useState<"off" | "ai">(() =>
    (localStorage.getItem("l-mpv-upscale-mode") as "off" | "ai") || "off"
  );
  const [selectedModel, setSelectedModel] = useState<string>(() =>
    localStorage.getItem("l-mpv-upscale-selected-model") || ""
  );
  const [selectedSlot, setSelectedSlot] = useState<number>(() =>
    Number(localStorage.getItem("l-mpv-upscale-slot") || 1001)
  );
  const [upscaleBackend, setUpscaleBackend] = useState<"DirectML" | "TensorRT">(() =>
    (localStorage.getItem("l-mpv-upscale-backend") as "DirectML" | "TensorRT") || "DirectML"
  );

  // Bottom control bar button visibility state
  const [visibleButtons, setVisibleButtons] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem("l-mpv-visible-buttons");
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  // User custom hotkeys state for dynamic shortcuts
  const [hotkeys, setHotkeys] = useState<Record<string, string[]>>(() => getCustomHotkeys());

  // Activity Heatmap configuration state
  const [heatmapConfig, setHeatmapConfig] = useState<HeatmapConfig>(() => getHeatmapConfig());

  useEffect(() => {
    const handleHeatmapChanged = (event: Event) => {
      const detail = (event as CustomEvent<HeatmapConfig>).detail;
      if (detail) {
        setHeatmapConfig(detail);
      } else {
        setHeatmapConfig(getHeatmapConfig());
      }
    };
    window.addEventListener(HEATMAP_CONFIG_CHANGED_EVENT, handleHeatmapChanged);
    return () => window.removeEventListener(HEATMAP_CONFIG_CHANGED_EVENT, handleHeatmapChanged);
  }, []);

  useEffect(() => {
    let isMounted = true;
    let ambientRevision = 0;
    const requestRevision = ambientRevision;
    invoke<unknown>("get_ambient_settings")
      .then((cfg) => {
        if (isMounted && requestRevision === ambientRevision) {
          setAmbientMode(normalizeAmbientSettings(cfg).mode);
        }
      })
      .catch((err) => {
        if (isMounted) console.error(err);
      });

    const handleAmbientChanged = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (detail) {
        ambientRevision += 1;
        if (isMounted) {
          setAmbientMode(normalizeAmbientSettings(detail).mode);
        }
        return;
      }
      const currentRevision = ambientRevision;
      invoke<unknown>("get_ambient_settings")
        .then((cfg) => {
          if (isMounted && currentRevision === ambientRevision) {
            setAmbientMode(normalizeAmbientSettings(cfg).mode);
          }
        })
        .catch((err) => {
          if (isMounted) console.error(err);
        });
    };

    // Load presets
    loadUserPresets()
      .then((presets) => {
        if (isMounted) setUserPresets(presets);
      })
      .catch((err) => {
        if (isMounted) console.error(err);
      });

    // Load upscaling models
    invoke<UpscaleStatus>("get_upscale_status")
      .then((st) => {
        if (isMounted && st && Array.isArray(st.models)) {
          setUpscaleModels(st.models);
        }
      })
      .catch((err) => {
        if (isMounted) console.error(err);
      });

    const handleSettingsChanged = () => {
      const nextTheme = getPlayerTheme();
      setPlayerThemeState(nextTheme);
      setHotkeys(getCustomHotkeys());
      setHeatmapConfig(getHeatmapConfig());
      setCurrentTimePos(getSavedTimePosition());
      setTimeFormat(getSavedTimeFormat());
      setControlBarStyle(getSavedControlBarStyle(nextTheme));
      setRecentFiles(getRecentFiles());
      setActivePresetId(getSavedActivePresetId());
      setUpscaleMode((localStorage.getItem("l-mpv-upscale-mode") as "off" | "ai") || "off");
      setSelectedModel(localStorage.getItem("l-mpv-upscale-selected-model") || "");
      setSelectedSlot(Number(localStorage.getItem("l-mpv-upscale-slot") || 1001));
      setUpscaleBackend((localStorage.getItem("l-mpv-upscale-backend") as "DirectML" | "TensorRT") || "DirectML");
      try {
        const raw = localStorage.getItem("l-mpv-visible-buttons");
        if (raw) setVisibleButtons(JSON.parse(raw));
      } catch (e) {
        console.error(e);
      }
    };

    const handleRecentChanged = () => {
      setRecentFiles(getRecentFiles());
    };

    const handleLayoutChanged = () => {
      setMenuLayout(getSavedLayout());
    };

    const handlePresetsUpdated = () => {
      loadUserPresets().then(setUserPresets).catch(console.error);
    };

    const handlePresetApplied = (e: Event) => {
      const customEvent = e as CustomEvent<SettingsPreset>;
      if (customEvent.detail?.id) {
        setActivePresetId(customEvent.detail.id);
      } else {
        setActivePresetId(getSavedActivePresetId());
      }
    };

    window.addEventListener("l-mpv-settings-changed", handleSettingsChanged);
    window.addEventListener("l-mpv-ambient-changed", handleAmbientChanged);
    window.addEventListener("l-mpv-time-format-changed", handleSettingsChanged);
    window.addEventListener("l-mpv-control-bar-style-changed", handleSettingsChanged);
    window.addEventListener("l-mpv-recent-files-changed", handleRecentChanged);
    window.addEventListener(LAYOUT_CHANGED_EVENT, handleLayoutChanged);
    window.addEventListener("l-mpv-presets-updated", handlePresetsUpdated);
    window.addEventListener("l-mpv-preset-applied", handlePresetApplied);

    return () => {
      isMounted = false;
      window.removeEventListener("l-mpv-settings-changed", handleSettingsChanged);
      window.removeEventListener("l-mpv-ambient-changed", handleAmbientChanged);
      window.removeEventListener("l-mpv-time-format-changed", handleSettingsChanged);
      window.removeEventListener("l-mpv-control-bar-style-changed", handleSettingsChanged);
      window.removeEventListener("l-mpv-recent-files-changed", handleRecentChanged);
      window.removeEventListener(LAYOUT_CHANGED_EVENT, handleLayoutChanged);
      window.removeEventListener("l-mpv-presets-updated", handlePresetsUpdated);
      window.removeEventListener("l-mpv-preset-applied", handlePresetApplied);
    };
  }, []);

  // Menu positioning accounting for UI scale and screen edges.
  // First frame is hidden (visibility) until useLayoutEffect measures actual
  // dimensions: otherwise the menu draws first using a rough 220x440 estimate and then
  // visibly jumps to the measured position near screen edges.
  const [positioned, setPositioned] = useState(false);
  const [menuWidth, setMenuWidth] = useState(220);
  const [adjustedPos, setAdjustedPos] = useState(() => {
    if (typeof window === "undefined") return { x, y };
    const zoom = getUiScale();
    const cssX = x / zoom;
    const cssY = y / zoom;
    const cssInnerWidth = window.innerWidth / zoom;
    const { minY, maxY } = getSafeVerticalBounds(zoom);

    const estWidth = 220;
    const estHeight = 440;

    const rawX = cssX + estWidth > cssInnerWidth - 8 ? cssX - estWidth : cssX;
    const rawY = cssY + estHeight > maxY ? cssY - estHeight : cssY;
    const clampedX = Math.max(8, Math.min(rawX, cssInnerWidth - estWidth - 8));
    const clampedY = Math.max(minY, Math.min(rawY, maxY - estHeight));

    return {
      x: Math.round(clampedX),
      y: Math.round(clampedY),
    };
  });

  useLayoutEffect(() => {
    if (menuRef.current) {
      const zoom = getUiScale();
      const rect = menuRef.current.getBoundingClientRect();
      const cssWidth = rect.width / zoom;
      const cssHeight = rect.height / zoom;
      const cssInnerWidth = window.innerWidth / zoom;
      const { minY, maxY } = getSafeVerticalBounds(zoom);

      const coordsChanged =
        !prevOriginCoordsRef.current ||
        prevOriginCoordsRef.current.x !== x ||
        prevOriginCoordsRef.current.y !== y;
      prevOriginCoordsRef.current = { x, y };

      if (!coordsChanged) {
        // When switching style/theme directly from the menu, keep the current window position,
        // only gently clamping bounds if height grows so the menu doesn't jump away from the cursor
        setAdjustedPos((prev) => {
          const clampedX = Math.max(8, Math.min(prev.x, cssInnerWidth - cssWidth - 8));
          const clampedY = Math.max(minY, Math.min(prev.y, maxY - cssHeight));
          if (Math.round(clampedX) === prev.x && Math.round(clampedY) === prev.y) {
            return prev;
          }
          return { x: Math.round(clampedX), y: Math.round(clampedY) };
        });
        setMenuWidth(cssWidth);
        setPositioned(true);
        return;
      }

      const cssX = x / zoom;
      const cssY = y / zoom;
      const rawX = cssX + cssWidth > cssInnerWidth - 8 ? cssX - cssWidth : cssX;
      const rawY = cssY + cssHeight > maxY ? cssY - cssHeight : cssY;
      const clampedX = Math.max(8, Math.min(rawX, cssInnerWidth - cssWidth - 8));
      const clampedY = Math.max(minY, Math.min(rawY, maxY - cssHeight));

      setAdjustedPos({
        x: Math.round(clampedX),
        y: Math.round(clampedY),
      });
      setMenuWidth(cssWidth);
      setPositioned(true);
    }
  }, [x, y, controlBarStyle]);

  // Initialize speed from state
  useEffect(() => {
    if (mediaInfo) {
      setCurrentSpeed(mediaInfo.speed || 1.0);
    }
  }, [mediaInfo?.speed]);

  // Active frame scaling mode in window (stretch / fit / fill)
  useEffect(() => {
    invoke<string>("get_frame_mode")
      .then((mode) => {
        if (mode === "stretch" || mode === "fit" || mode === "fill") {
          setFrameMode(mode);
        }
      })
      .catch(console.error);
  }, []);

  // Active repeat mode so submenu immediately shows check indicator
  useEffect(() => {
    invoke<number>("get_repeat_mode")
      .then((mode) => {
        if (mode === 0 || mode === 1 || mode === 2) {
          setRepeatMode(mode);
        }
      })
      .catch(console.error);
  }, []);

  const clearSubmenuTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (nestedOpenTimerRef.current !== null) {
      window.clearTimeout(nestedOpenTimerRef.current);
      nestedOpenTimerRef.current = null;
    }
    if (nestedCloseTimerRef.current !== null) {
      window.clearTimeout(nestedCloseTimerRef.current);
      nestedCloseTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    setActiveNestedSubmenu(null);
    if (nestedOpenTimerRef.current !== null) {
      window.clearTimeout(nestedOpenTimerRef.current);
      nestedOpenTimerRef.current = null;
    }
    if (nestedCloseTimerRef.current !== null) {
      window.clearTimeout(nestedCloseTimerRef.current);
      nestedCloseTimerRef.current = null;
    }
  }, [activeSubmenu]);

  const { handleClose, isPresent } = useSurfaceDismiss({
    onClose,
    closeOnEscape: true,
    onBeforeClose: clearSubmenuTimers,
  });

  useEffect(() => {
    if (!isPresent) clearSubmenuTimers();
  }, [clearSubmenuTimers, isPresent]);

  useEffect(() => {
    return () => {
      clearSubmenuTimers();
    };
  }, [clearSubmenuTimers]);

  // Close on click outside menu
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        handleClose();
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => {
      document.removeEventListener("mousedown", handleClick);
    };
  }, [handleClose]);

  // ─── Command Handlers (memoized for reference stability) ───
  const handleSelectAudio = useCallback(async (id: number) => {
    await selectAudioTrack(id);
  }, [selectAudioTrack]);

  const handleSelectSub = useCallback(async (id: number) => {
    await selectSubTrack(id);
  }, [selectSubTrack]);

  const handleDisableSubs = useCallback(async () => {
    await disableSubtitles();
  }, [disableSubtitles]);

  const handleLoadAudioFile = useCallback(async () => {
    await loadExternalAudioTrack({ hasMedia, loadTracks, dict });
    handleClose();
  }, [dict, handleClose, hasMedia, loadTracks]);

  const handleLoadSubFile = useCallback(async () => {
    await loadExternalSubtitleTrack({ hasMedia, loadTracks, dict });
    handleClose();
  }, [dict, handleClose, hasMedia, loadTracks]);

  const handleSetSpeed = useCallback(async (speed: number) => {
    try {
      await invoke("set_speed", { speed });
      setCurrentSpeed(speed);
      showOsd(dict.osd.speed(formatSpeedValue(speed)), { icon: "speed" });
    } catch (e) {
      console.error("Ошибка установки скорости воспроизведения:", e);
    }
  }, [dict.osd]);

  const handleSetFrameMode = useCallback(async (mode: "stretch" | "fit" | "fill") => {
    try {
      await invoke("set_frame_mode", { mode });
      setFrameMode(mode);
      window.dispatchEvent(new Event("l-mpv-video-bounds-changed"));
      const labels = {
        stretch: dict.settings.cmenuUI.frameStretch,
        fit: dict.settings.cmenuUI.frameFit,
        fill: dict.settings.cmenuUI.frameFill,
      };
      showOsd(dict.settings.cmenuUI.osdFrame(labels[mode]), { icon: "frame" });
    } catch (e) {
      console.error("Ошибка смены режима видеокадра:", e);
      showOsd(dict.settings.cmenuUI.errFrame(String(e)), { isError: true });
    }
  }, [dict.settings.cmenuUI]);

  const handleSetRotation = useCallback(async (degrees: number) => {
    try {
      await invoke("set_rotation", { degrees });
      window.dispatchEvent(new Event("l-mpv-preview-transform-changed"));
      window.dispatchEvent(new Event("l-mpv-video-bounds-changed"));
      setCurrentRotation(degrees);
    } catch (e) {
      console.error("Ошибка установки поворота видео:", e);
    }
  }, []);

  const handleSetAmbientMode = useCallback(async (mode: AmbientMode) => {
    try {
      const cfg = await invoke<unknown>("get_ambient_settings");
      const updated = normalizeAmbientSettings({ ...normalizeAmbientSettings(cfg), mode });
      await saveAmbientSettings(updated);
      setAmbientMode(updated.mode);
      const labels: Record<AmbientMode, string> = {
        off: dict.settings.cmenuUI.ambientOff,
        blur: dict.settings.cmenuUI.ambientBlur,
        ambilight: dict.settings.cmenuUI.ambientAmbilight,
      };
      showOsd(dict.settings.cmenuUI.osdAmbient(labels[updated.mode] || updated.mode), { icon: "ambient" });
      window.dispatchEvent(new CustomEvent("l-mpv-ambient-changed", { detail: updated }));
      window.dispatchEvent(new Event("l-mpv-settings-changed"));
    } catch (e) {
      console.error("Ошибка смены режима подсветки полос:", e);
    }
  }, [dict.settings.cmenuUI]);

  const handleToggleAlwaysOnTop = useCallback(async () => {
    try {
      const appWindow = getCurrentWindow();
      const isTop = await appWindow.isAlwaysOnTop();
      await appWindow.setAlwaysOnTop(!isTop);
    } catch (e) {
      console.error("Ошибка переключения режима поверх окон:", e);
    }
    handleClose();
  }, [handleClose]);

  const handleTakeScreenshot = useCallback(async () => {
    try {
      await invoke("take_screenshot");
      triggerScreenshotEffect("save");
      showOsd(dict.settings.cmenuUI.osdScreenshot, { icon: "screenshot" });
    } catch (e) {
      console.error("Ошибка при сохранении кадра:", e);
      showOsd(dict.settings.cmenuUI.osdScreenshotErr, { isError: true });
    }
    handleClose();
  }, [handleClose, dict.settings.cmenuUI]);

  const handleSetRepeatMode = useCallback(async (mode: 0 | 1 | 2) => {
    try {
      await invoke("set_repeat_mode", { mode });
      setRepeatMode(mode);
      const labels = {
        0: dict.settings.cmenuUI.repeatOff,
        1: dict.settings.cmenuUI.repeatOne,
        2: dict.settings.cmenuUI.repeatAll,
      } as const;
      showOsd(dict.settings.cmenuUI.osdRepeat(labels[mode]), { icon: "repeat" });
    } catch (e) {
      console.error("Ошибка установки режима повтора:", e);
      showOsd(dict.settings.cmenuUI.errRepeat(String(e)), { isError: true });
    }
  }, [dict.settings.cmenuUI]);

  const handleToggleShuffle = useCallback(() => {
    invoke("toggle_shuffle").catch(console.error);
    handleClose();
  }, [handleClose]);

  const handleClearRecent = useCallback(() => {
    clearRecentFiles();
    setRecentFiles([]);
  }, []);

  // ── Preset handlers ─────────────────────────────────
  const handleApplyPreset = useCallback(async (preset: SettingsPreset) => {
    try {
      await applySettingsPreset(preset);
      setActivePresetId(preset.id);
      showOsd(dict.settings.cmenuUI.osdPreset(preset.name), { icon: "sparkles" });
    } catch (e) {
      console.error("Ошибка применения пресета:", e);
      showOsd(dict.settings.cmenuUI.osdPresetErr, { isError: true });
    }
  }, [dict.settings.cmenuUI]);

  // ── Upscaling handlers ──────────────────────────────
  const handleSetUpscaleOff = useCallback(async () => {
    const updated: UpscaleSettings = {
      mode: "off",
      active_slot: selectedSlot,
      backend: upscaleBackend,
      selected_model: selectedModel,
    };
    try {
      await invoke("apply_upscale_settings", { settings: updated });
      setUpscaleMode("off");
      localStorage.setItem("l-mpv-upscale-mode", "off");
      showOsd(dict.settings.cmenuUI.osdUpscaleOff, { icon: "sparkles" });
      window.dispatchEvent(new Event("l-mpv-settings-changed"));
    } catch (e) {
      console.error("Ошибка выключения апскейлинга:", e);
    }
  }, [selectedSlot, upscaleBackend, selectedModel, dict.settings.cmenuUI]);

  const handleSelectUpscaleModel = useCallback(async (model: ModelFileItem) => {
    const updated: UpscaleSettings = {
      mode: "ai",
      active_slot: model.slot,
      backend: upscaleBackend,
      selected_model: model.filename,
    };
    try {
      await invoke("apply_upscale_settings", { settings: updated });
      setUpscaleMode("ai");
      setSelectedModel(model.filename);
      setSelectedSlot(model.slot);
      localStorage.setItem("l-mpv-upscale-mode", "ai");
      localStorage.setItem("l-mpv-upscale-selected-model", model.filename);
      localStorage.setItem("l-mpv-upscale-slot", String(model.slot));
      showOsd(dict.settings.cmenuUI.osdUpscaleModel(model.display_name || model.filename), { icon: "sparkles" });
      window.dispatchEvent(new Event("l-mpv-settings-changed"));
    } catch (e) {
      console.error("Ошибка включения модели апскейлинга:", e);
      showOsd(dict.settings.cmenuUI.osdUpscaleModelErr, { isError: true });
    }
  }, [upscaleBackend, dict.settings.cmenuUI]);

  // ── Control bar button visibility toggle handler ────
  const handleToggleControlButton = useCallback((buttonId: string, label: string, currentVal: boolean) => {
    const nextVal = !currentVal;
    const updated = { ...visibleButtons, [buttonId]: nextVal };
    setVisibleButtons(updated);
    localStorage.setItem("l-mpv-visible-buttons", JSON.stringify(updated));
    window.dispatchEvent(new Event("l-mpv-settings-changed"));
    showOsd(dict.settings.cmenuUI.osdBtn(label, nextVal));
  }, [visibleButtons, dict.settings.cmenuUI]);

  const audioTracks = useMemo(() => tracks.filter((t) => t.type === "audio"), [tracks]);
  const subTracks = useMemo(() => tracks.filter((t) => t.type === "sub"), [tracks]);

  // ── Time placement, format, and bar style handlers ──
  const handleSelectTimePosition = useCallback(
    (pos: TimeDisplayPosition, label: string) => {
      saveTimePosition(pos);
      setCurrentTimePos(pos);
      showOsd(dict.settings.cmenuUI.osdTime(label));
    },
    [dict.settings.cmenuUI]
  );

  const handleSelectTimeFormat = useCallback(
    (fmt: TimeFormatMode, label: string) => {
      saveTimeFormat(fmt);
      setTimeFormat(fmt);
      showOsd(dict.settings.cmenuUI.osdTimeFmt(label));
    },
    [dict.settings.cmenuUI]
  );

  const handleSelectControlBarStyle = useCallback(
    (style: ControlBarStyle, label: string) => {
      styleSwitchGuardUntilRef.current = performance.now() + 260;
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      if (nestedCloseTimerRef.current !== null) {
        window.clearTimeout(nestedCloseTimerRef.current);
        nestedCloseTimerRef.current = null;
      }
      if (nestedOpenTimerRef.current !== null) {
        window.clearTimeout(nestedOpenTimerRef.current);
        nestedOpenTimerRef.current = null;
      }
      saveControlBarStyle(style, getPlayerTheme());
      setControlBarStyle(style);
      showOsd(dict.settings.cmenuUI.osdBarStyle(label));
    },
    [dict.settings.cmenuUI]
  );

  const handleSelectPlayerTheme = useCallback(
    (theme: PlayerTheme, label: string) => {
      styleSwitchGuardUntilRef.current = performance.now() + 260;
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      if (nestedCloseTimerRef.current !== null) {
        window.clearTimeout(nestedCloseTimerRef.current);
        nestedCloseTimerRef.current = null;
      }
      if (nestedOpenTimerRef.current !== null) {
        window.clearTimeout(nestedOpenTimerRef.current);
        nestedOpenTimerRef.current = null;
      }
      setPlayerTheme(theme);
      setPlayerThemeState(theme);
      const nextStyle = getSavedControlBarStyle(theme);
      setControlBarStyle(nextStyle);
      showOsd(`${dict.settings.appearance.interfaceTheme}: ${label}`, { icon: "sparkles" });
    },
    [dict.settings.appearance.interfaceTheme]
  );

  // ── Activity Heatmap handlers ───────────────────────
  const handleToggleHeatmap = useCallback(() => {
    const nextState = !heatmapConfig.enabled;
    const updated = saveHeatmapConfig({ enabled: nextState });
    setHeatmapConfig(updated);
    showOsd(
      nextState
        ? dict.settings.cmenuUI.osdHeatmapOn
        : dict.settings.cmenuUI.osdHeatmapOff,
      { icon: "visualizer" }
    );
  }, [heatmapConfig.enabled, dict.settings.cmenuUI]);

  const handleSetHeatmapSource = useCallback(
    (source: HeatmapDataSource) => {
      const updated = saveHeatmapConfig({ dataSource: source });
      setHeatmapConfig(updated);
      const sourceName =
        source === "audio"
          ? dict.settings.appearance.heatmap?.sources?.audio || "Громкость звука"
          : dict.settings.appearance.heatmap?.sources?.videoBitrate || "Битрейт видео";
      showOsd(`${dict.settings.cmenuUI.heatmap}: ${sourceName}`);
    },
    [dict.settings.cmenuUI, dict.settings.appearance.heatmap?.sources]
  );

  const handleSetHeatmapStyle = useCallback(
    (style: HeatmapStyle) => {
      const updated = saveHeatmapConfig({ style });
      setHeatmapConfig(updated);
      const styleName =
        style === "bars"
          ? dict.settings.appearance.heatmap?.styles?.bars || "Столбики"
          : style === "spline"
          ? dict.settings.appearance.heatmap?.styles?.spline || "Сплайн-рельеф"
          : dict.settings.appearance.heatmap?.styles?.blocks || "Ступенчатые блоки";
      showOsd(`${dict.settings.cmenuUI.heatmap}: ${styleName}`);
    },
    [dict.settings.cmenuUI, dict.settings.appearance.heatmap?.styles]
  );

  // ─── Dynamic assembly of menu items via modular factory ───────
  const menuItems: MenuItem[] = useMemo(
    () =>
      buildContextMenuItems({
        dict,
        hasMedia,
        menuLayout,
        recentFiles,
        audioTracks,
        subTracks,
        downloadingTrackKey,
        trackDownloadState,
        ambientMode,
        currentSpeed,
        currentRotation,
        frameMode,
        repeatMode,
        currentTimePos,
        timeFormat,
        playerTheme,
        controlBarStyle,
        classicStyle: controlBarStyle !== "capsule" ? controlBarStyle : lastClassicStyleRef.current,
        userPresets,
        activePresetId,
        upscaleModels,
        upscaleMode,
        selectedModel,
        selectedSlot,
        visibleButtons,
        hotkeys,
        onOpenFile,
        onShowChapters,
        onShowSubtitlesSearch,
        onShowMediaInfo,
        onShowDetailedMediaInfo,
        onShowSettings,
        handleClose,
        handleSelectAudio,
        handleSelectSub,
        handleDisableSubs,
        handleLoadAudioFile,
        handleLoadSubFile,
        handleSetSpeed,
        handleSetFrameMode,
        handleSetRotation,
        handleSetAmbientMode,
        handleDownloadTrack,
        handleCancelDownloadTrack,
        handleToggleAlwaysOnTop,
        handleTakeScreenshot,
        handleSetRepeatMode,
        handleToggleShuffle,
        handleClearRecent,
        handleApplyPreset,
        handleSetUpscaleOff,
        handleSelectUpscaleModel,
        handleToggleControlButton,
        handleSelectTimePosition,
        handleSelectTimeFormat,
        handleSelectPlayerTheme,
        handleSelectControlBarStyle,
        heatmapConfig,
        handleToggleHeatmap,
        handleSetHeatmapSource,
        handleSetHeatmapStyle,
      }),
    [
      dict,
      hasMedia,
      menuLayout,
      recentFiles,
      audioTracks,
      subTracks,
      downloadingTrackKey,
      trackDownloadState,
      ambientMode,
      currentSpeed,
      currentRotation,
      frameMode,
      repeatMode,
      currentTimePos,
      timeFormat,
      playerTheme,
      controlBarStyle,
      userPresets,
      activePresetId,
      upscaleModels,
      upscaleMode,
      selectedModel,
      selectedSlot,
      visibleButtons,
      hotkeys,
      onOpenFile,
      onShowChapters,
      onShowSubtitlesSearch,
      onShowMediaInfo,
      onShowDetailedMediaInfo,
      onShowSettings,
      handleClose,
      handleSelectAudio,
      handleSelectSub,
      handleDisableSubs,
      handleLoadAudioFile,
      handleLoadSubFile,
      handleSetSpeed,
      handleSetFrameMode,
      handleSetRotation,
      handleSetAmbientMode,
      handleDownloadTrack,
      handleCancelDownloadTrack,
      handleToggleAlwaysOnTop,
      handleTakeScreenshot,
      handleSetRepeatMode,
      handleToggleShuffle,
      handleClearRecent,
      handleApplyPreset,
      handleSetUpscaleOff,
      handleSelectUpscaleModel,
      handleToggleControlButton,
      handleSelectTimePosition,
      handleSelectTimeFormat,
      handleSelectPlayerTheme,
      handleSelectControlBarStyle,
      heatmapConfig,
      handleToggleHeatmap,
      handleSetHeatmapSource,
      handleSetHeatmapStyle,
    ]
  );

  useLayoutEffect(() => {
    if (!positioned) return;
    // Align every open submenu to the active item top by default; when it would clip
    // below the safe vertical bounds, shift it up to fit and cap height if needed.
    const submenus = menuRef.current?.querySelectorAll<HTMLElement>(
      '.context-menu__submenu:not([data-submenu-exiting="true"])'
    );
    if (submenus && submenus.length > 0) {
      submenus.forEach((el) => {
        el.style.top = "";
        el.style.maxHeight = "";
        el.style.overflowY = "";
      });
      const zoom = getUiScale();
      const { minY, maxY } = getSafeVerticalBounds(zoom);
      const maxAvailableHeight = Math.max(120, Math.floor(maxY - minY));
      submenus.forEach((submenuEl) => {
        const subRect = submenuEl.getBoundingClientRect();
        const subHeightCss = submenuEl.offsetHeight || (subRect.bottom - subRect.top) / zoom;
        if (subHeightCss > maxAvailableHeight && !submenuEl.classList.contains("context-menu__submenu--has-nested")) {
          submenuEl.style.maxHeight = `${maxAvailableHeight}px`;
          submenuEl.style.overflowY = "auto";
        }
        const boundedRect = submenuEl.getBoundingClientRect();
        const curTopCss = boundedRect.top / zoom;
        const curHeightCss = submenuEl.offsetHeight || (boundedRect.bottom - boundedRect.top) / zoom;
        const curBottomCss = curTopCss + curHeightCss;
        let shiftY = 0;
        if (curBottomCss > maxY) {
          shiftY = maxY - curBottomCss;
        }
        if (curTopCss + shiftY < minY) {
          shiftY = minY - curTopCss;
        }
        if (Math.abs(shiftY) > 0.5) {
          submenuEl.style.top = `${-5 + Math.round(shiftY)}px`;
        }
      });
    }
    notifyLiquidGlassSync();
    notifyLiquidGlassAnimation(180);
    return () => {
      queueMicrotask(() => {
        notifyLiquidGlassSync();
        notifyLiquidGlassAnimation(180);
      });
    };
  }, [positioned, activeSubmenu, activeNestedSubmenu, playerTheme, controlBarStyle, adjustedPos.x, adjustedPos.y, menuItems]);

  // Check proximity to right edge to flip submenu leftward.
  // Menu width is measured (not a constant), submenu width is estimated at 220.
  const isRightScreenEdge = useMemo(() => {
    if (typeof window === "undefined") return false;
    const zoom = getUiScale();
    return adjustedPos.x + menuWidth + 220 > (window.innerWidth / zoom);
  }, [adjustedPos.x, menuWidth]);

  // For a nested third-level submenu: check whether both windows fit
  const isRightScreenEdgeForNested = useMemo(() => {
    if (typeof window === "undefined") return false;
    const zoom = getUiScale();
    return adjustedPos.x + menuWidth + 420 > (window.innerWidth / zoom);
  }, [adjustedPos.x, menuWidth]);

  // Polished menu growth origin: transform-origin tracks actual X/Y flip
  const menuOrigin = useMemo(() => {
    const zoom = getUiScale();
    const cssX = x / zoom;
    const cssY = y / zoom;
    const flippedX = adjustedPos.x < cssX - 1;
    const flippedY = adjustedPos.y < cssY - 1;
    const vertical = flippedY ? "bottom" : "top";
    const horizontal = flippedX ? "right" : "left";
    return `${vertical} ${horizontal}`;
  }, [adjustedPos.x, adjustedPos.y, x, y]);

  // ─── Render menu item ─────────────────────────────
  const renderItem = useCallback(
    (item: MenuItem, index: number, depth: number = 0) => {
      if (item.type === "divider") {
        return (
          <div
            key={`divider-${index}`}
            role="separator"
            className="context-menu__divider"
            onMouseEnter={() => {
              if (openTimerRef.current !== null) {
                window.clearTimeout(openTimerRef.current);
                openTimerRef.current = null;
              }
              if (depth === 0) {
                if (closeTimerRef.current !== null) {
                  window.clearTimeout(closeTimerRef.current);
                }
                closeTimerRef.current = window.setTimeout(() => {
                  setActiveSubmenu(null);
                  setActiveNestedSubmenu(null);
                  closeTimerRef.current = null;
                }, 250);
              } else if (depth === 1) {
                if (closeTimerRef.current !== null) {
                  window.clearTimeout(closeTimerRef.current);
                  closeTimerRef.current = null;
                }
                if (nestedCloseTimerRef.current !== null) {
                  window.clearTimeout(nestedCloseTimerRef.current);
                }
                nestedCloseTimerRef.current = window.setTimeout(() => {
                  setActiveNestedSubmenu(null);
                  nestedCloseTimerRef.current = null;
                }, 150);
              } else {
                if (closeTimerRef.current !== null) {
                  window.clearTimeout(closeTimerRef.current);
                  closeTimerRef.current = null;
                }
                if (nestedCloseTimerRef.current !== null) {
                  window.clearTimeout(nestedCloseTimerRef.current);
                  nestedCloseTimerRef.current = null;
                }
              }
            }}
          />
        );
      }

      if (item.type === "header") {
        return (
          <div
            key={`header-${index}`}
            className="context-menu__group-header"
            aria-hidden="true"
          >
            {item.label}
          </div>
        );
      }

      if (item.type === "track") {
        return (
          <div
            key={`track-${index}`}
            role="none"
            className="context-menu__track-row"
            onMouseEnter={() => {
              if (openTimerRef.current !== null) {
                window.clearTimeout(openTimerRef.current);
                openTimerRef.current = null;
              }
              if (depth === 0) {
                if (closeTimerRef.current !== null) {
                  window.clearTimeout(closeTimerRef.current);
                }
                closeTimerRef.current = window.setTimeout(() => {
                  setActiveSubmenu(null);
                  setActiveNestedSubmenu(null);
                  closeTimerRef.current = null;
                }, 250);
              } else if (depth === 1) {
                if (closeTimerRef.current !== null) {
                  window.clearTimeout(closeTimerRef.current);
                  closeTimerRef.current = null;
                }
                if (nestedCloseTimerRef.current !== null) {
                  window.clearTimeout(nestedCloseTimerRef.current);
                }
                nestedCloseTimerRef.current = window.setTimeout(() => {
                  setActiveNestedSubmenu(null);
                  nestedCloseTimerRef.current = null;
                }, 150);
              } else {
                if (closeTimerRef.current !== null) {
                  window.clearTimeout(closeTimerRef.current);
                  closeTimerRef.current = null;
                }
                if (nestedCloseTimerRef.current !== null) {
                  window.clearTimeout(nestedCloseTimerRef.current);
                  nestedCloseTimerRef.current = null;
                }
              }
            }}
            >
              <button
              type="button"
              role={item.indicator === "dot" ? "menuitemradio" : "menuitemcheckbox"}
              aria-checked={Boolean(item.active)}
              data-menu-hover-target={!item.isDownloading && !item.isDownloadCompleted ? "true" : undefined}
              className={`context-menu__track-btn ${
                item.active ? "context-menu__track-btn--active" : ""
              } ${
                item.isDownloading || item.isDownloadCompleted
                  ? "context-menu__track-btn--liquid"
                  : ""
              }`}
              onClick={item.action}
              title={item.title || item.label}
              >
              {(item.isDownloading || item.isDownloadCompleted) && (
                <TrackLiquidProgressFill
                  progress={item.downloadProgress ?? 0}
                  status={item.isDownloadCompleted ? "completed" : "running"}
                />
              )}
              <span className="context-menu__track-main">
                <span className="context-menu__track-title">{item.label}</span>
                {item.isExternal && (
                  <span
                    className="track-badge-ext"
                    title={item.externalTooltip || dict.controls.externalTrackTooltip}
                    aria-label={item.externalTooltip || dict.controls.externalTrackTooltip}
                  >
                    <ExternalLink size={10} strokeWidth={2.2} />
                  </span>
                )}
              </span>
              <span className="context-menu__track-check">
                {item.active && (
                  <span className="context-menu__radio-dot" aria-hidden="true" />
                )}
              </span>
            </button>
            {item.onDownload && (
              <TrackDownloadActionButton
                downloadLabel={item.downloadTitle || dict.controls.downloadAudio}
                cancelLabel={dict.controls.cancelDownload}
                completedLabel={dict.controls.downloadCompleted}
                status={
                  item.isDownloading
                    ? "running"
                    : item.isDownloadCompleted
                    ? "completed"
                    : "idle"
                }
                progress={item.downloadProgress ?? 0}
                iconSize={13}
                onDownload={item.onDownload}
                onCancel={item.onCancelDownload}
              />
            )}
          </div>
        );
      }

      if (item.type === "submenu") {
        const isNestedSubmenu = depth > 0;
        const submenuId = item.id || (isNestedSubmenu ? `nested-submenu-${index}` : `submenu-${index}`);
        const isSubmenuOpen = isNestedSubmenu
          ? activeNestedSubmenu === submenuId
          : activeSubmenu === submenuId;
        const isLeftPosition = isNestedSubmenu ? isRightScreenEdgeForNested : isRightScreenEdge;

        return (
          <div
            key={submenuId}
            role="none"
            style={{
              position: "relative",
              zIndex: isSubmenuOpen ? (isNestedSubmenu ? 200 : 100) : 1,
            }}
            onMouseEnter={() => {
              if (isNestedSubmenu) {
                if (closeTimerRef.current !== null) {
                  window.clearTimeout(closeTimerRef.current);
                  closeTimerRef.current = null;
                }
                if (nestedCloseTimerRef.current !== null) {
                  window.clearTimeout(nestedCloseTimerRef.current);
                  nestedCloseTimerRef.current = null;
                }
                if (activeNestedSubmenu === submenuId) {
                  if (nestedOpenTimerRef.current !== null) {
                    window.clearTimeout(nestedOpenTimerRef.current);
                    nestedOpenTimerRef.current = null;
                  }
                  return;
                }
                if (nestedOpenTimerRef.current !== null) {
                  window.clearTimeout(nestedOpenTimerRef.current);
                }
                const delay = activeNestedSubmenu ? 120 : 40;
                nestedOpenTimerRef.current = window.setTimeout(() => {
                  setActiveNestedSubmenu(submenuId);
                  nestedOpenTimerRef.current = null;
                }, delay);
              } else {
                if (closeTimerRef.current !== null) {
                  window.clearTimeout(closeTimerRef.current);
                  closeTimerRef.current = null;
                }
                if (activeSubmenu === submenuId) {
                  if (openTimerRef.current !== null) {
                    window.clearTimeout(openTimerRef.current);
                    openTimerRef.current = null;
                  }
                  return;
                }
                if (openTimerRef.current !== null) {
                  window.clearTimeout(openTimerRef.current);
                }
                const delay = activeSubmenu ? 150 : 50;
                openTimerRef.current = window.setTimeout(() => {
                  setActiveSubmenu(submenuId);
                  setActiveNestedSubmenu(null);
                  openTimerRef.current = null;
                }, delay);
              }
            }}
            onMouseLeave={() => {
              if (performance.now() < styleSwitchGuardUntilRef.current) {
                return;
              }
              if (isNestedSubmenu) {
                if (nestedOpenTimerRef.current !== null) {
                  window.clearTimeout(nestedOpenTimerRef.current);
                  nestedOpenTimerRef.current = null;
                }
                if (nestedCloseTimerRef.current !== null) {
                  window.clearTimeout(nestedCloseTimerRef.current);
                }
                nestedCloseTimerRef.current = window.setTimeout(() => {
                  setActiveNestedSubmenu(null);
                  nestedCloseTimerRef.current = null;
                }, 200);
              } else {
                if (openTimerRef.current !== null) {
                  window.clearTimeout(openTimerRef.current);
                  openTimerRef.current = null;
                }
                if (closeTimerRef.current !== null) {
                  window.clearTimeout(closeTimerRef.current);
                }
                closeTimerRef.current = window.setTimeout(() => {
                  setActiveSubmenu(null);
                  setActiveNestedSubmenu(null);
                  closeTimerRef.current = null;
                }, 250);
              }
            }}
            >
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={isSubmenuOpen}
              data-menu-hover-target="true"
              data-submenu-open={isSubmenuOpen ? "true" : undefined}
              className={`context-menu__item ${isSubmenuOpen ? "context-menu__item--submenu-open" : ""} ${
                item.active ? "context-menu__item--active" : ""
              } ${isLeftPosition ? "context-menu__item--submenu-left" : ""}`}
              onClick={item.action}
              >
              {item.icon && (
                <span
                  className="context-menu__item-icon"
                  data-icon-motion={getMenuIconMotion(item.id, item.iconMotion)}
                >
                  {item.icon}
                </span>
              )}
              <span className="context-menu__item-label context-menu__item-label--truncate">
                {item.label}
              </span>
              {item.active && item.indicator === "dot" && (
                <span className="context-menu__radio-dot" aria-hidden="true" style={{ marginRight: 6 }} />
              )}
              <ChevronRight
                size={15}
                className="context-menu__item-arrow"
                style={{ opacity: 0.5, marginLeft: item.active && item.indicator === "dot" ? 0 : "auto" }}
              />
            </button>

            <ContextMenuSubmenu
              open={Boolean(isSubmenuOpen && item.children)}
              submenuKey={submenuId}
              isLeftPosition={isLeftPosition}
              ariaLabel={item.label}
              useHoverRail={controlBarStyle !== "capsule"}
              openAnchorKey={isNestedSubmenu ? null : activeNestedSubmenu}
              className={`context-menu__submenu ${
                controlBarStyle === "capsule"
                  ? "context-menu__submenu--capsule"
                  : "context-menu__submenu--solid"
              } ${
                item.submenuClassName || ""
              } ${isLeftPosition ? "context-menu__submenu--left" : ""}`}
              onMouseEnter={() => {
                if (closeTimerRef.current !== null) {
                  window.clearTimeout(closeTimerRef.current);
                  closeTimerRef.current = null;
                }
                if (openTimerRef.current !== null) {
                  window.clearTimeout(openTimerRef.current);
                  openTimerRef.current = null;
                }
                if (nestedCloseTimerRef.current !== null) {
                  window.clearTimeout(nestedCloseTimerRef.current);
                  nestedCloseTimerRef.current = null;
                }
                if (nestedOpenTimerRef.current !== null) {
                  window.clearTimeout(nestedOpenTimerRef.current);
                  nestedOpenTimerRef.current = null;
                }
              }}
            >
              {item.children && (controlBarStyle === "capsule"
                ? groupSubmenuChildren(item.children).map((group, gi) => (
                    <ContextMenuGroupCard
                      key={`group-${gi}`}
                      ariaLabel={group.header}
                      className="context-menu__group"
                      openAnchorKey={isNestedSubmenu ? null : activeNestedSubmenu}
                    >
                      {group.header && (
                        <div className="context-menu__group-header" aria-hidden="true">
                          {group.header}
                        </div>
                      )}
                      {group.items.map((child, ci) => renderItem(child, ci, depth + 1))}
                    </ContextMenuGroupCard>
                  ))
                : item.children.map((child, ci) => renderItem(child, ci, depth + 1)))}
            </ContextMenuSubmenu>
          </div>
        );
      }

      return (
        <button
          type="button"
          key={`item-${index}`}
          data-menu-hover-target={!item.disabled ? "true" : undefined}
          role={
            item.active !== undefined
              ? item.indicator === "dot"
                ? "menuitemradio"
                : "menuitemcheckbox"
              : "menuitem"
          }
          aria-checked={item.active !== undefined ? Boolean(item.active) : undefined}
          className={`context-menu__item ${
            item.active ? "context-menu__item--active" : ""
          } ${item.disabled ? "context-menu__item--disabled" : ""}`}
          onClick={item.action}
          disabled={item.disabled}
          onMouseEnter={() => {
            if (openTimerRef.current !== null) {
              window.clearTimeout(openTimerRef.current);
              openTimerRef.current = null;
            }
            if (depth === 0) {
              if (closeTimerRef.current !== null) {
                window.clearTimeout(closeTimerRef.current);
              }
              closeTimerRef.current = window.setTimeout(() => {
                setActiveSubmenu(null);
                setActiveNestedSubmenu(null);
                closeTimerRef.current = null;
              }, 250);
            } else if (depth === 1) {
              if (closeTimerRef.current !== null) {
                window.clearTimeout(closeTimerRef.current);
                closeTimerRef.current = null;
              }
              if (nestedCloseTimerRef.current !== null) {
                window.clearTimeout(nestedCloseTimerRef.current);
              }
              nestedCloseTimerRef.current = window.setTimeout(() => {
                setActiveNestedSubmenu(null);
                nestedCloseTimerRef.current = null;
              }, 150);
            } else {
              if (closeTimerRef.current !== null) {
                window.clearTimeout(closeTimerRef.current);
                closeTimerRef.current = null;
              }
              if (nestedCloseTimerRef.current !== null) {
                window.clearTimeout(nestedCloseTimerRef.current);
                nestedCloseTimerRef.current = null;
              }
            }
          }}
          >
          {item.icon && (
            <span
              className="context-menu__item-icon"
              data-icon-motion={getMenuIconMotion(item.id, item.iconMotion)}
            >
              {item.icon}
            </span>
          )}
          <span className="context-menu__item-label context-menu__item-label--truncate">
            {item.label}
          </span>
          {item.active && (
            <span
              className="context-menu__radio-dot"
              style={{ marginLeft: "var(--space-3)" }}
              aria-hidden="true"
            />
          )}
          {item.shortcut && (
            <span className="context-menu__item-shortcut">
              {item.shortcut}
            </span>
          )}
        </button>
      );
    },
    [activeSubmenu, activeNestedSubmenu, isRightScreenEdge, isRightScreenEdgeForNested, dict.controls.downloadAudio, controlBarStyle]
  );

  const isCapsule = controlBarStyle === "capsule";
  const mainRailActive = !isCapsule && mainHoverRail.hoverEnabled;
  let renderedItemCount = 0;

  return (
    <MotionSurface kind="popover" ready={positioned}
      ref={menuRef}
      role="menu"
      aria-label={dict.controls.contextMenu}
      className={`context-menu ${
        isCapsule ? "context-menu--capsule" : ""
      }${mainRailActive ? " context-menu__hover-rail-host context-menu__hover-rail-host--active" : ""}`}
      style={{
        left: adjustedPos.x,
        top: adjustedPos.y,
        transformOrigin: menuOrigin,
        visibility: positioned ? "visible" : "hidden",
      }}
      onPointerMove={mainRailActive ? mainHoverRail.handlePointerMove : undefined}
      onPointerLeave={mainRailActive ? mainHoverRail.handlePointerLeave : undefined}
      >
      {mainRailActive && (
        <span ref={mainHoverRail.railRef} className="context-menu__hover-rail" aria-hidden="true" />
      )}
      {isCapsule
        ? groupMenuItems(menuItems).map((group, gi) => (
            <ContextMenuGroupCard
              key={`main-group-${gi}`}
              ariaLabel={group.header}
              className="context-menu__group context-menu__group--main"
              openAnchorKey={activeSubmenu}
            >
              {group.header && (
                <div className="context-menu__group-header" aria-hidden="true">
                  {group.header}
                </div>
              )}
              {group.items.map((item) => {
                const itemIdx = renderedItemCount++;
                return renderItem(item, itemIdx, 0);
              })}
            </ContextMenuGroupCard>
          ))
        : menuItems.map((item, rawIndex) => {
            if (item.type === "divider" || item.type === "header") {
              return renderItem(item, rawIndex, 0);
            }
            const itemIdx = renderedItemCount++;
            return renderItem(item, itemIdx, 0);
          })}
    </MotionSurface>
  );
}
