import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow, PhysicalSize } from "@tauri-apps/api/window";
import { addRecentFile } from "../utils/recentFilesUtils";
import { getDict, getEffectiveLocale } from "../i18n";
import { preloadStartupWindowMode } from "../utils/startupMode";
import {
  enableStartupProfiling,
  flushStartupProfile,
  markStartupPhase,
  scheduleStartupProfileFallback,
} from "../utils/startupProfiler";
import type { HudIconType } from "./useOsd";

const STARTUP_FAST_RETRY_MS = 25;
const STARTUP_FAST_RETRY_LIMIT = 12;
const STARTUP_SLOW_RETRY_MS = 100;

/** Computes the next startup playback release retry delay (fast probe first, then 100ms). */
export function getStartupRetryDelayMs(attempt: number): number {
  return attempt < STARTUP_FAST_RETRY_LIMIT ? STARTUP_FAST_RETRY_MS : STARTUP_SLOW_RETRY_MS;
}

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
  const [startupPending, setStartupPending] = useState(true);
  const isStandaloneModeRef = useRef(false);
  const hasMediaRef = useRef(hasMedia);
  const startupRetryCountRef = useRef(0);

  useEffect(() => {
    hasMediaRef.current = hasMedia;
  }, [hasMedia]);

  useEffect(() => {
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
    startupRetryCountRef.current = 0;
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
        markStartupPhase("window_shown_ms");
        void invoke("sync_window_app_icon").catch(() => {});
        window.dispatchEvent(new Event("l-mpv-window-revealed"));
        if (!hasMediaRef.current) {
          flushStartupProfile("empty");
        } else {
          scheduleStartupProfileFallback("media");
        }
      } catch { return; }
    }
    if (isWindowRevealedRef.current && hasMediaRef.current && !isStandaloneModeRef.current) {
      // Let React's transparent video surface commit before releasing initial audio.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      try {
        if (await invoke<boolean>("complete_startup_playback")) {
          markStartupPhase("playback_released_ms");
          flushStartupProfile("media");
          startupRetryCountRef.current = 0;
          if (!hasMediaRef.current) {
            setStartupPending(false);
          }
          if (startupRetryRef.current !== null) window.clearTimeout(startupRetryRef.current);
          startupRetryRef.current = null;
          window.dispatchEvent(new Event("l-mpv-force-poll"));
        } else if (startupRetryRef.current === null && startupRetryActiveRef.current) {
          // Track auto-selection may finish without changing video dimensions.
          const delayMs = getStartupRetryDelayMs(startupRetryCountRef.current);
          startupRetryCountRef.current += 1;
          startupRetryRef.current = window.setTimeout(() => {
            startupRetryRef.current = null;
            void revealWindow();
          }, delayMs);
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

          // Clamp lower bound to keep UI readable while never inflating a vertical
          // or ultrawide video past the monitor's comfortable work area.
          const MIN_WIDTH = 400;
          const MIN_HEIGHT = 220;

          if (targetWidth < MIN_WIDTH || targetHeight < MIN_HEIGHT) {
            const ratio = Math.max(MIN_WIDTH / targetWidth, MIN_HEIGHT / targetHeight);
            targetWidth = targetWidth * ratio;
            targetHeight = targetHeight * ratio;
          }

          const workAreaMaxWidth = Math.max(MIN_WIDTH, window.screen.availWidth * 0.9);
          const workAreaMaxHeight = Math.max(MIN_HEIGHT, window.screen.availHeight * 0.9);
          const clampedHeight = targetHeight > workAreaMaxHeight;
          const clampedWidth = targetWidth > workAreaMaxWidth;
          targetWidth = Math.min(Math.max(targetWidth, MIN_WIDTH), workAreaMaxWidth);
          targetHeight = Math.min(Math.max(targetHeight, MIN_HEIGHT), workAreaMaxHeight);

          // Even physical dimensions prevent 1px subpixel DirectX swapchain desync lines
          const minPhysWidth = Math.round(MIN_WIDTH * scaleFactor);
          const minPhysHeight = Math.round(MIN_HEIGHT * scaleFactor);
          const maxPhysWidth = Math.max(minPhysWidth, Math.floor(workAreaMaxWidth * scaleFactor));
          const maxPhysHeight = Math.max(minPhysHeight, Math.floor(workAreaMaxHeight * scaleFactor));

          let physWidth = Math.round(targetWidth * scaleFactor);
          if (physWidth > maxPhysWidth) physWidth = maxPhysWidth;
          if (physWidth % 2 !== 0) physWidth = physWidth >= maxPhysWidth ? physWidth - 1 : physWidth + 1;
          if (physWidth < minPhysWidth) {
            physWidth = minPhysWidth % 2 === 0 ? minPhysWidth : minPhysWidth + 1;
          }

          let physHeight =
            clampedHeight || clampedWidth
              ? Math.round(targetHeight * scaleFactor)
              : Math.round(physWidth / videoAspect);
          if (physHeight > maxPhysHeight) physHeight = maxPhysHeight;
          if (physHeight % 2 !== 0) physHeight = physHeight >= maxPhysHeight ? physHeight - 1 : physHeight + 1;
          if (physHeight < minPhysHeight) {
            physHeight = minPhysHeight % 2 === 0 ? minPhysHeight : minPhysHeight + 1;
          }

          markStartupPhase("resize_start_ms");
          await appWindow.setSize(new PhysicalSize(physWidth, physHeight));
          await appWindow.center();
          markStartupPhase("resize_done_ms");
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

  // ─── Single batched startup check (standalone MediaInfo vs empty launch vs pending media) ────
  useEffect(() => {
    let cancelled = false;
    let fallbackTimer: number | null = null;

    void preloadStartupWindowMode().then((mode) => {
      markStartupPhase("reveal_ipc_resolved_ms");
      if (!mode) {
        if (!cancelled) {
          setStartupPending(false);
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              if (!cancelled) void revealWindow();
            }),
          );
        }
        return;
      }
      const { standalone, startup_pending, profile_enabled } = mode;
      enableStartupProfiling(Boolean(profile_enabled));
      isStandaloneModeRef.current = standalone;
      if (cancelled || standalone) return;

      if (!startup_pending) {
        setStartupPending(false);
        // Two frames: DOM commit is done, let the browser paint before show().
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            if (!cancelled) void revealWindow();
          }),
        );
      } else {
        scheduleStartupProfileFallback("media");
        // Safety fallback timer in case decoder initialization stalls or errors.
        fallbackTimer = window.setTimeout(() => {
          if (!cancelled) {
            setStartupPending(false);
            void revealWindow();
          }
        }, 1500);
      }
    });

    return () => {
      cancelled = true;
      if (fallbackTimer !== null) clearTimeout(fallbackTimer);
    };
  }, [revealWindow]);

  return { revealWindow, resizeWindowForVideo, startupPending };
}
