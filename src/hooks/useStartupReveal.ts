import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow, PhysicalSize } from "@tauri-apps/api/window";
import { addRecentFile } from "../utils/recentFilesUtils";
import { getDict, getEffectiveLocale } from "../i18n";
import type { HudIconType } from "./useOsd";

export type TriggerOsdFn = (
  text: string,
  durationMs?: number,
  isError?: boolean,
  icon?: HudIconType,
) => void;

/** Minimal media snapshot needed for startup sizing and tracking. */
export interface StartupMediaInfo {
  path: string;
  width: number;
  height: number;
  video_track?: boolean | null;
  video_ready?: boolean;
}

export interface StartupRevealDeps {
  hasMedia: boolean;
  mediaInfo?: StartupMediaInfo | null;
  setIsMediaInfoOpen: (open: boolean) => void;
  triggerOsd: TriggerOsdFn;
}

/**
 * Owns window reveal, automatic sizing to video dimensions, CLI/deep-link
 * handling and recent-file tracking. Pure relocation of App logic.
 */
export function useStartupReveal({
  hasMedia,
  mediaInfo,
  setIsMediaInfoOpen,
  triggerOsd,
}: StartupRevealDeps) {
  const isStandaloneModeRef = useRef(false);
  const hasMediaRef = useRef(hasMedia);

  useEffect(() => {
    hasMediaRef.current = hasMedia;
  }, [hasMedia]);

  useEffect(() => {
    invoke<boolean>("is_standalone_mode")
      .then((isStandalone) => {
        isStandaloneModeRef.current = isStandalone;
      })
      .catch(console.error);

    const unlistenFile = listen<string>('open-file-cli', (event) => {
      invoke("open_file", { path: event.payload }).catch((err) => {
        console.error("Ошибка открытия файла из CLI:", err);
        const dict = getDict(getEffectiveLocale());
        triggerOsd(dict.osd.openFileErr, 3200, true);
      });
    });

    const unlistenMediaInfo = listen<string>('open-mediainfo-cli', (event) => {
      invoke("open_mediainfo_window", { path: event.payload || null }).catch(console.error);
    });

    const unlistenOpen = listen("mediainfo-window-opened", () => setIsMediaInfoOpen(true));
    const unlistenClose = listen("mediainfo-window-closed", () => setIsMediaInfoOpen(false));

    return () => {
      unlistenFile.then(f => f());
      unlistenMediaInfo.then(f => f());
      unlistenOpen.then(f => f());
      unlistenClose.then(f => f());
    };
  }, [setIsMediaInfoOpen, triggerOsd]);

  // Sync active file path with open standalone MediaInfo window and save to recent files
  useEffect(() => {
    if (mediaInfo?.path) {
      emit("load-mediainfo-path", mediaInfo.path).catch(() => {});
      addRecentFile(mediaInfo.path);
    }
  }, [mediaInfo?.path]);

  const isWindowRevealedRef = useRef(false);
  const startupRetryRef = useRef<number | null>(null);
  const startupRetryActiveRef = useRef(true);
  useEffect(() => {
    startupRetryActiveRef.current = true;
    return () => {
      startupRetryActiveRef.current = false;
      if (startupRetryRef.current !== null) window.clearTimeout(startupRetryRef.current);
    };
  }, []);

  const revealWindow = useCallback(async () => {
    if (!isWindowRevealedRef.current && !isStandaloneModeRef.current) {
      try {
        await getCurrentWindow().show();
        isWindowRevealedRef.current = true;
        void invoke("sync_window_app_icon").catch(() => {});
        window.dispatchEvent(new Event("l-mpv-window-revealed"));
      } catch { return; }
    }
    if (isWindowRevealedRef.current && hasMediaRef.current && !isStandaloneModeRef.current) {
      // Let React's transparent video surface commit before releasing initial audio.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      try {
        if (await invoke<boolean>("complete_startup_playback")) {
          if (startupRetryRef.current !== null) window.clearTimeout(startupRetryRef.current);
          startupRetryRef.current = null;
          window.dispatchEvent(new Event("l-mpv-force-poll"));
        } else if (startupRetryRef.current === null && startupRetryActiveRef.current) {
          // Track auto-selection may finish without changing video dimensions.
          startupRetryRef.current = window.setTimeout(() => {
            startupRetryRef.current = null;
            void revealWindow();
          }, 100);
        }
      } catch (error) { console.error("Startup playback completion failed:", error); }
    }
  }, []);

  // ─── Automatic window sizing to match video dimensions and aspect ratio ───
  const resizeWindowForVideo = useCallback(async (w: number, h: number) => {
    try {
      const appWindow = getCurrentWindow();
      if (w> 0 && h> 0) {
        const [isFs, isMax, scaleFactor] = await Promise.all([
          appWindow.isFullscreen(),
          appWindow.isMaximized(),
          appWindow.scaleFactor(),
        ]);
        if (!isFs && !isMax) {
          const videoAspect = w / h;
          let targetWidth = w / scaleFactor;
          let targetHeight = h / scaleFactor;

          // Clamp upper bound so window does not exceed screen bounds or become huge
          const MAX_COMFORTABLE_WIDTH = 1280;
          const MAX_COMFORTABLE_HEIGHT = 720;

          const maxWidth = Math.min(window.screen.availWidth * 0.85, MAX_COMFORTABLE_WIDTH);
          const maxHeight = Math.min(window.screen.availHeight * 0.85, MAX_COMFORTABLE_HEIGHT);

          if (targetWidth> maxWidth || targetHeight> maxHeight) {
            const ratio = Math.min(maxWidth / targetWidth, maxHeight / targetHeight);
            targetWidth = targetWidth * ratio;
            targetHeight = targetHeight * ratio;
          }

          // Clamp lower bound to keep UI readable and aspect ratio intact
          const MIN_WIDTH = 560;
          const MIN_HEIGHT = 180;

          if (targetWidth < MIN_WIDTH || targetHeight < MIN_HEIGHT) {
            const ratio = Math.max(MIN_WIDTH / targetWidth, MIN_HEIGHT / targetHeight);
            targetWidth = targetWidth * ratio;
            targetHeight = targetHeight * ratio;
          }

          // Even physical dimensions prevent 1px subpixel DirectX swapchain desync lines
          let physWidth = Math.round(targetWidth * scaleFactor);
          if (physWidth % 2 !== 0) physWidth += 1;
          let physHeight = Math.round(physWidth / videoAspect);
          if (physHeight % 2 !== 0) physHeight += 1;

          await appWindow.setSize(new PhysicalSize(physWidth, physHeight));
          await appWindow.center();
        }
      }

      await revealWindow();
      return true;
    } catch (e) {
      console.error("Ошибка при изменении размера окна:", e);
      await revealWindow();
    }
    return false;
  }, [revealWindow]);

  // Storage for parameters of the last positioned video file
  const lastSizedVideoRef = useRef<{
    path: string;
    width: number;
    height: number;
  } | null>(null);

  useEffect(() => {
    if (mediaInfo?.path && mediaInfo.width> 0 && mediaInfo.height> 0) {
      const prev = lastSizedVideoRef.current;
      const isNewFile = !prev || prev.path !== mediaInfo.path;
      const prevAspect = prev && prev.height> 0 ? prev.width / prev.height : 0;
      const curAspect = mediaInfo.width / mediaInfo.height;
      const isAspectChanged = Math.abs(prevAspect - curAspect)> 0.01;

      if (isNewFile || isAspectChanged) {
        lastSizedVideoRef.current = {
          path: mediaInfo.path,
          width: mediaInfo.width,
          height: mediaInfo.height,
        };
        void resizeWindowForVideo(mediaInfo.width, mediaInfo.height);
      } else {
        // Window is already positioned for the current video — preserve user's choice and ensure visibility
        revealWindow();
      }
    } else if (mediaInfo?.path && mediaInfo.video_track === false) {
      // Audio file or file without video stream: track list is known and contains no video.
      revealWindow();
    }
  }, [
    mediaInfo?.path,
    mediaInfo?.width,
    mediaInfo?.height,
    mediaInfo?.video_track,
    mediaInfo?.video_ready,
    resizeWindowForVideo,
    revealWindow,
  ]);

  // Safety fallback timer (in case of slow decoder response or errors)
  useEffect(() => {
    let timer: number | null = null;

    invoke<boolean>("is_standalone_mode")
      .then((isStandalone) => {
        isStandaloneModeRef.current = isStandalone;
        if (!isStandalone) {
          timer = window.setTimeout(() => {
            revealWindow();
          }, 1500);
        }
      })
      .catch(console.error);

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [revealWindow]);

  // ─── Show window after first frame on empty launch ────
  // Backend does not show the window in this case (prevents transparent window flash).
  // If a media file is expected — do nothing, the existing flow shows the window.
  useEffect(() => {
    let cancelled = false;
    invoke<boolean>("is_standalone_mode")
      .then((isStandalone) => {
        if (isStandalone) return false;
        return invoke<boolean>("startup_pending");
      })
      .then((pending) => {
        if (cancelled || pending !== false) return;
        // Two frames: DOM commit is done, let the browser paint before show().
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            if (!cancelled) revealWindow();
          }),
        );
      })
      .catch(console.error);
    return () => {
      cancelled = true;
    };
  }, [revealWindow]);

  return { revealWindow, resizeWindowForVideo };
}
