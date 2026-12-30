import { useCallback, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import {
  getVisualizerConfig,
  saveVisualizerConfig,
  type VisualizerMode,
} from "../../components/player/AudioVisualizer";
import { formatSpeedValue } from "../../components/player/controls/SpeedPopover";
import type { MediaInfo, usePlayerState } from "../../contexts/PlayerStateContext";
import type { ExecuteAction } from "../../hooks/useGlobalHotkeys";
import type { useModalRouter } from "../../hooks/useModalRouter";
import type { UseOsdReturn } from "../../hooks/useOsd";
import { getDict, getEffectiveLocale, saveLocale, type Locale } from "../../i18n";
import { toggleAmbientMode } from "../../utils/ambientPreviewQueue";
import { normalizeAmbientSettings, type AmbientMode } from "../../utils/ambientSettingsUtils";
import {
  getSavedSeekStepSeconds,
  getSavedSkipOpeningSeconds,
  triggerSeekIndicator,
} from "../../utils/seekUtils";
import { triggerVolumeFeedback } from "../../utils/volumeFeedback";
import { capturePlayerFrame } from "./capture";
import {
  selectUpscaleModel,
  showUpscaleStats,
  toggleFavoriteUpscaleModel,
  turnOffUpscaling,
} from "./upscale";

type ActionPlaybackState = Pick<
  ReturnType<typeof usePlayerState>,
  "hasMedia" | "mediaInfo" | "togglePause" | "seekBy" | "setVolume" |
  "toggleFullscreen" | "cycleAudioTrack" | "cycleSubTrack" |
  "isPlaylistOpen" | "setIsPlaylistOpen" | "prolongControlsIfActive"
> & { showSettings: boolean };

type PlayerActionOptions = Pick<
  ReturnType<typeof useModalRouter>,
  "openSettings" | "closeSettings" | "toggleOverlay" | "toggleContextMenu"
> & Pick<UseOsdReturn, "triggerOsd" | "clearOsd" | "getOsdText"> & {
  latestRef: { readonly current: ActionPlaybackState };
  resetVideoZoom: () => void;
};

export function usePlayerActions({
  latestRef,
  openSettings,
  closeSettings,
  toggleOverlay,
  toggleContextMenu,
  resetVideoZoom,
  triggerOsd,
  clearOsd,
  getOsdText,
}: PlayerActionOptions) {
  const isSteppingRef = useRef(false);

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

  const executeAction = useCallback<ExecuteAction>(async (actionId, coords) => {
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
        await capturePlayerFrame("copy", false, dict, triggerOsd);
        break;
      case "copyFrameWithSubs":
        await capturePlayerFrame("copy", true, dict, triggerOsd);
        break;
      case "screenshot":
        await capturePlayerFrame("save", false, dict, triggerOsd);
        break;
      case "screenshotWithSubs":
        await capturePlayerFrame("save", true, dict, triggerOsd);
        break;
      case "screenshotsGallery":
      case "fileInfo":
      case "chapters":
      case "searchSubtitles":
        toggleOverlay(actionId);
        break;
      case "detailedMediaInfo":
        invoke("toggle_mediainfo_window", { path: null }).catch(console.error);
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
          const curRot = (curMediaInfo as (MediaInfo & { rotation?: number }) | null)?.rotation || 0;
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
        toggleContextMenu(coords);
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
      case "upscaleStats":
        await showUpscaleStats(curMediaInfo, curLocale, dict, { clearOsd, getOsdText, triggerOsd });
        break;
      case "upscaleOff":
        await turnOffUpscaling(dict, triggerOsd);
        break;
      case "upscaleFavorite":
        await toggleFavoriteUpscaleModel(dict, triggerOsd);
        break;
      case "upscaleNet1":
      case "upscaleNet2":
      case "upscaleNet3":
      case "upscaleNet4":
      case "upscaleNet5":
      case "upscaleNet6":
      case "upscaleNet7":
      case "upscaleNet8":
      case "upscaleNet9":
        await selectUpscaleModel(Number(actionId.slice("upscaleNet".length)) - 1, curLocale, dict, triggerOsd);
        break;
    }
  }, [
    clearOsd, closeSettings, getOsdText, handleOpenFile, latestRef, openSettings,
    resetVideoZoom, toggleContextMenu, toggleOverlay, triggerFrameOsd, triggerOsd,
  ]);

  return { executeAction, handleOpenFile };
}
