import { useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getDict, getEffectiveLocale } from "../i18n";
import {
  getFileNameFromPath,
  isAudioTrackPath,
  isSubtitleTrackPath,
} from "../utils/externalTrackLoader";
import { showOsd } from "./useOsd";

/** Minimal slice of App state needed to route a dropped file. */
export interface FileDropLatest {
  hasMedia: boolean;
  loadTracks: () => Promise<unknown>;
}

/**
 * Routes a dropped file: hotloads external audio/subtitles into the current
 * media or opens it as a new file. Pure relocation of App logic.
 */
export function useFileDrop(latestRef: { readonly current: FileDropLatest }) {
  const handleDroppedFile = useCallback(async (file: string) => {
    const curHasMedia = latestRef.current.hasMedia;
    const hotloadEnabled = localStorage.getItem('l-mpv-hotload-enabled') === 'true';
    const d = getDict(getEffectiveLocale());

    if (hotloadEnabled && curHasMedia && isAudioTrackPath(file)) {
      try {
        await invoke("load_audio_file", { path: file });
        await latestRef.current.loadTracks();
        showOsd(d.osd.audioLoaded(getFileNameFromPath(file)), { icon: "audio" });
      } catch (err) {
        console.error("Ошибка подключения аудиодорожки (Хотлоад):", err);
        showOsd(d.osd.audioLoadErr, { isError: true });
      }
    } else if (hotloadEnabled && curHasMedia && isSubtitleTrackPath(file)) {
      try {
        await invoke("load_subtitle_file", { path: file });
        await latestRef.current.loadTracks();
        showOsd(d.osd.subsLoaded(getFileNameFromPath(file)), { icon: "subtitles" });
      } catch (err) {
        console.error("Ошибка подключения субтитров (Хотлоад):", err);
        showOsd(d.osd.subtitlesLoadErr, { isError: true });
      }
    } else {
      try {
        await invoke("open_file", { path: file });
      } catch (err) {
        console.error("Ошибка открытия файла:", err);
        showOsd(d.osd.openFileErr, { isError: true });
      }
    }
  }, []);

  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
    },
    []
  );

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);

  return { handleDroppedFile, handleDragOver, handleDrop };
}
