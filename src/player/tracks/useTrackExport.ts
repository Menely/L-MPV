import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { save } from "@tauri-apps/plugin-dialog";
import { getDict, getEffectiveLocale } from "../../i18n";
import type { TrackDownloadState, TrackInfo } from "../../types/tracks";

function getExtensionForTrack(track: TrackInfo): string {
  const c = (track.codec || "").toLowerCase();
  if (track.type === "audio") {
    if (c.includes("flac")) return "flac";
    if (c.includes("mp3")) return "mp3";
    if (c.includes("opus")) return "opus";
    if (c.includes("vorbis") || c.includes("ogg")) return "ogg";
    if (c.includes("eac3") || c.includes("ac3")) return "ac3";
    if (c.includes("dts")) return "dts";
    if (c.includes("truehd")) return "thd";
    if (c.includes("wav") || c.includes("pcm")) return "wav";
    if (c.includes("aac")) return "m4a";
    return "m4a";
  } else {
    if (c.includes("ass") || c.includes("ssa")) return "ass";
    if (c.includes("vtt")) return "vtt";
    if (c.includes("pgs")) return "sup";
    return "srt";
  }
}

export function useTrackExport(
  mediaPath: string | undefined,
  duration: number | undefined,
  getTracksForMedia: (path: string) => readonly TrackInfo[],
) {
  const [trackDownloadState, setTrackDownloadState] =
    useState<TrackDownloadState | null>(null);
  const downloadClearTimerRef = useRef<number | null>(null);
  const activeDownloadCancelledRef = useRef<string | null>(null);

  const downloadingTrackKey =
    trackDownloadState?.status === "running"
      ? trackDownloadState.trackKey
      : null;

  const isAudioDownloading = downloadingTrackKey?.startsWith("audio-") ?? false;
  const isSubDownloading = downloadingTrackKey?.startsWith("sub-") ?? false;

  const clearCompletionTimer = useCallback(() => {
    if (downloadClearTimerRef.current !== null) {
      window.clearTimeout(downloadClearTimerRef.current);
      downloadClearTimerRef.current = null;
    }
  }, []);

  const markCompleted = useCallback((trackKey: string) => {
    clearCompletionTimer();
    setTrackDownloadState({ trackKey, progress: 100, status: "completed" });
    downloadClearTimerRef.current = window.setTimeout(() => {
      setTrackDownloadState((previous) =>
        previous?.trackKey === trackKey && previous.status === "completed" ? null : previous
      );
      downloadClearTimerRef.current = null;
    }, 1400);
  }, [clearCompletionTimer]);

  // Subscribe to FFmpeg track extraction progress events
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    listen<{ track_key: string; progress: number; status: string }>(
      "track-extract-progress",
      (event) => {
        if (disposed) return;
        const { track_key: key, progress: rawProgress, status } = event.payload;
        if (!key) return;

        if (status === "running") {
          if (activeDownloadCancelledRef.current === key) return;
          clearCompletionTimer();
          setTrackDownloadState((prev) => {
            const prevProgress = prev?.trackKey === key ? prev.progress : 0;
            return {
              trackKey: key,
              progress: Math.max(prevProgress, rawProgress),
              status: "running",
            };
          });
        } else if (status === "completed") {
          markCompleted(key);
        } else if (status === "cancelled" || status === "error") {
          setTrackDownloadState((prev) =>
            prev?.trackKey === key ? null : prev
          );
        }
      }
    )
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlisten?.();
      clearCompletionTimer();
    };
  }, [clearCompletionTimer, markCompleted]);

  const handleCancelDownloadTrack = useCallback(async (trackKey: string) => {
    activeDownloadCancelledRef.current = trackKey;
    clearCompletionTimer();
    setTrackDownloadState((prev) => (prev?.trackKey === trackKey ? null : prev));
    try {
      await invoke("cancel_track_extract", { trackKey });
    } catch (err) {
      console.error("Ошибка отмены извлечения дорожки:", err);
    }
  }, [clearCompletionTimer]);

  const handleDownloadTrack = useCallback(async (track: TrackInfo) => {
    const curLocale = getEffectiveLocale();
    const d = getDict(curLocale);

    if (!mediaPath) {
      window.dispatchEvent(
        new CustomEvent("show-osd", { detail: d.osd.noVideoExtract })
      );
      return;
    }

    const currentTracks = getTracksForMedia(mediaPath);
    const resolvedTrack =
      currentTracks.find((t) => t.type === track.type && t.id === track.id) || track;

    const trackKey = `${resolvedTrack.type}-${resolvedTrack.id}`;
    clearCompletionTimer();
    activeDownloadCancelledRef.current = null;

    try {
      const ext = getExtensionForTrack(resolvedTrack);

      // Build filename from track title sanitized of invalid Windows characters
      let cleanTrackName = (resolvedTrack.title || "")
        .trim()
        .replace(/[\x00-\x1f\\/:*?"<>|]/g, "_")
        .trim();
      if (!cleanTrackName) {
        const typeLabel = curLocale === "en"
          ? (resolvedTrack.type === "audio" ? "Audio" : "Subtitles")
          : (resolvedTrack.type === "audio" ? "Аудио" : "Субтитры");
        cleanTrackName = resolvedTrack.lang
          ? `${typeLabel}_${resolvedTrack.lang.toUpperCase()}`
          : `${typeLabel}_${resolvedTrack.id}`;
      }

      // Final filename matches track title
      const defaultFileName = `${cleanTrackName}.${ext}`;

      // Base directory path of the video (local files only)
      const isRemote =
        mediaPath.startsWith("http://") || mediaPath.startsWith("https://");
      const normalizedPath = mediaPath.replace(/\\/g, "/");
      const lastSlashIdx = normalizedPath.lastIndexOf("/");
      const videoDir =
        !isRemote && lastSlashIdx !== -1
          ? normalizedPath.substring(0, lastSlashIdx)
          : "";

      // Read setting: save next to video folder or prompt via dialog
      const saveToVideoDir =
        localStorage.getItem("l-mpv-save-tracks-to-video-dir") !== "false";

      let finalTargetPath: string | null = null;

      if (saveToVideoDir && videoDir) {
        finalTargetPath = `${videoDir}/${defaultFileName}`;
      } else {
        const dialogTitle = curLocale === "en"
          ? `Save ${resolvedTrack.type === "audio" ? "audio track" : "subtitles"}`
          : `Сохранить ${resolvedTrack.type === "audio" ? "аудиодорожку" : "субтитры"}`;
        const filterName = curLocale === "en"
          ? (resolvedTrack.type === "audio" ? "Audio file" : "Subtitles")
          : (resolvedTrack.type === "audio" ? "Аудиофайл" : "Субтитры");

        finalTargetPath = await save({
          title: dialogTitle,
          defaultPath: videoDir ? `${videoDir}/${defaultFileName}` : defaultFileName,
          filters: [
            {
              name: filterName,
              extensions: [ext],
            },
          ],
        });
      }

      if (!finalTargetPath) {
        // User canceled explorer dialog
        setTrackDownloadState(null);
        return;
      }

      setTrackDownloadState({ trackKey, progress: 0, status: "running" });

      const typeTracks = currentTracks.filter(
        (t) => t.type === resolvedTrack.type && !t.external
      );
      const trackIdx = typeTracks.findIndex((t) => t.id === resolvedTrack.id);
      const streamIndex = trackIdx >= 0 ? trackIdx : Math.max(0, resolvedTrack.id - 1);

      const savedPath = await invoke<string>("extract_track", {
        videoPath: mediaPath,
        trackType: resolvedTrack.type,
        trackIndex: streamIndex,
        ffIndex: resolvedTrack.ff_index !== undefined ? resolvedTrack.ff_index : null,
        externalFilename: resolvedTrack.external_filename || null,
        targetPath: finalTargetPath,
        trackKey,
        durationSec:
          duration !== undefined && Number.isFinite(duration) && duration > 0
            ? duration
            : null,
      });

      markCompleted(trackKey);

      const successLabel = curLocale === "en"
        ? (resolvedTrack.type === "audio" ? "Audio track saved" : "Subtitles saved")
        : (resolvedTrack.type === "audio" ? "Аудиодорожка сохранена" : "Субтитры сохранены");
      window.dispatchEvent(
        new CustomEvent("show-osd", {
          detail: `${successLabel}: ${savedPath.split(/[\\/]/).pop() || defaultFileName}`,
        })
      );
    } catch (err) {
      const wasCancelled =
        activeDownloadCancelledRef.current === trackKey ||
        String(err).toLowerCase().includes("отменен");
      setTrackDownloadState((prev) => (prev?.trackKey === trackKey ? null : prev));
      if (!wasCancelled) {
        console.error("Ошибка при извлечении дорожки:", err);
        window.dispatchEvent(
          new CustomEvent("show-osd", { detail: d.osd.subsExtractErr })
        );
      }
    }
  }, [mediaPath, duration, getTracksForMedia, clearCompletionTimer, markCompleted]);

  return {
    trackDownloadState,
    downloadingTrackKey,
    isAudioDownloading,
    isSubDownloading,
    handleDownloadTrack,
    handleCancelDownloadTrack,
  };
}
