import {
  ERROR_RETRY_LIMIT,
  READY_RETRY_LIMIT,
  UNSUPPORTED_RETRY_LIMIT,
  formatBoundsKey,
  isValidVideoBounds,
  type LiquidGlassConfigureResult,
  type LiquidGlassDomStatus,
  type LiquidGlassSnapshotOptions,
  type VideoBoundsTuple,
} from "./types";
import type { LiquidGlassTransport } from "./transport";

export interface SyncControllerCallbacks {
  transport: LiquidGlassTransport;
  scheduleTimer: (fn: () => void, delayMs: number) => number;
  clearTimer: (id: number) => void;
  onStatusChange: (status: LiquidGlassDomStatus) => void;
  onBoundsChange: (bounds: VideoBoundsTuple | null, forceReapply: boolean) => void;
  onRetryWake: (trackMs: number) => void;
  onErrorLog?: (error: unknown) => void;
}

export interface LiquidGlassSyncController {
  /** Updates current media path and readiness; returns true if a media/readiness transition requires immediate sync. */
  updateMediaSession: (mediaPath: string, videoReady: boolean) => boolean;
  /** Marks cached signature invalid (e.g. on resize, bounds event, or settings change). */
  invalidate: (opts?: { forceBounds?: boolean; resetRetries?: boolean }) => void;
  /** Evaluates a freshly collected snapshot and dispatches to Tauri when changed or forced. */
  pushSnapshot: (options: LiquidGlassSnapshotOptions) => void;
  /** Returns latest confirmed video bounds (`null` when shader is not confirmed active). */
  currentVideoBounds: () => VideoBoundsTuple | null;
  /** Returns whether the GLSL shader is currently confirmed active with valid bounds. */
  isShaderConfirmed: () => boolean;
  /** Cancels timers and ignores any late IPC responses. */
  dispose: () => void;
}

const DEFINITIVE_UNSUPPORTED_REASONS = new Set([
  "rotated-video",
  "shader-attach-failed",
  "audio-only",
]);

function isDefinitivelyUnsupported(reason: string | undefined): boolean {
  if (!reason) return false;
  return DEFINITIVE_UNSUPPORTED_REASONS.has(reason) || reason.startsWith("unsupported-vo:");
}

function isEffectiveShaderActive(res: LiquidGlassConfigureResult): boolean {
  const activeFlag =
    typeof res.shaderActive === "boolean" ? res.shaderActive : Boolean(res.supported);
  if (!activeFlag) return false;
  // Backward compatibility: if `shaderActive` is explicitly provided (real Rust backend),
  // require valid bounds so cards never turn transparent without a known video frame.
  // If an isolated unit-test mock omits `videoBounds` while returning `supported: true`,
  // allow `undefined` bounds as full-frame `[0, 0, 1, 1]` unless explicitly `null`.
  if (typeof res.shaderActive === "boolean") {
    return isValidVideoBounds(res.videoBounds);
  }
  if (res.videoBounds === null) return false;
  return res.videoBounds === undefined || isValidVideoBounds(res.videoBounds);
}

/**
 * Pure session, signature, and bounded-retry state machine for Liquid Glass synchronization.
 */
export function createLiquidGlassSyncController(
  callbacks: SyncControllerCallbacks,
): LiquidGlassSyncController {
  let disposed = false;
  let mediaEpoch = 1;
  let currentMediaPath: string | null = null;
  let currentVideoReady: boolean | null = null;

  let targetSignature = "";
  let forceBoundsNext = true;
  let shaderConfirmed = false;
  let latestBounds: VideoBoundsTuple | null = null;

  let retryTimer: number | null = null;
  let retriesExhausted = false;
  let readyRetries = 0;
  let errorRetries = 0;
  let unsupportedRetries = 0;

  const cancelRetryTimer = (): void => {
    if (retryTimer !== null) {
      callbacks.clearTimer(retryTimer);
      retryTimer = null;
    }
  };

  const resetRetryBudgets = (): void => {
    cancelRetryTimer();
    retriesExhausted = false;
    readyRetries = 0;
    errorRetries = 0;
    unsupportedRetries = 0;
  };

  const scheduleRetry = (delayMs: number, trackMs: number): void => {
    cancelRetryTimer();
    retryTimer = callbacks.scheduleTimer(() => {
      retryTimer = null;
      if (disposed) return;
      targetSignature = "";
      forceBoundsNext = true;
      callbacks.onRetryWake(trackMs);
    }, delayMs);
  };

  const setFallbackStatus = (status: LiquidGlassDomStatus): void => {
    const hadConfirmed = shaderConfirmed || latestBounds !== null;
    shaderConfirmed = false;
    latestBounds = null;
    callbacks.onStatusChange(status);
    if (hadConfirmed) {
      callbacks.onBoundsChange(null, true);
    }
  };

  return {
    updateMediaSession(mediaPath, videoReady) {
      if (disposed) return false;

      if (currentMediaPath === null) {
        currentMediaPath = mediaPath;
        currentVideoReady = videoReady;
        return false;
      }

      const pathChanged = mediaPath !== currentMediaPath;
      const readyChanged = videoReady !== currentVideoReady;
      if (!pathChanged && !readyChanged) {
        return false;
      }

      currentMediaPath = mediaPath;
      currentVideoReady = videoReady;

      mediaEpoch += 1;
      callbacks.transport.cancelPending();
      resetRetryBudgets();
      targetSignature = "";
      forceBoundsNext = true;
      setFallbackStatus("pending");

      return true;
    },

    invalidate(opts) {
      if (disposed) return;
      targetSignature = "";
      if (opts?.forceBounds) {
        forceBoundsNext = true;
      }
      if (opts?.resetRetries && retriesExhausted) {
        resetRetryBudgets();
      }
    },

    pushSnapshot(options) {
      if (disposed || retryTimer !== null || retriesExhausted) return;

      const signature = JSON.stringify(options);
      const shouldForce = forceBoundsNext;
      if (!shouldForce && signature === targetSignature) {
        return;
      }

      forceBoundsNext = false;
      const reqEpoch = mediaEpoch;
      targetSignature = signature;

      const payload = {
        ...options,
        mediaEpoch: reqEpoch,
        ...(shouldForce ? { forceBounds: true } : {}),
      };

      callbacks.transport.send(payload, {
        onResult: (res) => {
          if (disposed || reqEpoch !== mediaEpoch) {
            return;
          }
          if (!res.ready) {
            callbacks.transport.cancelPending();
            setFallbackStatus("false");
            if (readyRetries < READY_RETRY_LIMIT) {
              readyRetries += 1;
              const delayMs =
                readyRetries <= 8
                  ? 30
                  : Math.min(240, Math.round(30 * Math.pow(1.3, readyRetries - 8)));
              scheduleRetry(delayMs, 120);
            } else {
              retriesExhausted = true;
            }
            return;
          }

          if (isEffectiveShaderActive(res)) {
            resetRetryBudgets();
            if (currentVideoReady === false) {
              // mpv can still describe the previous file while the next video opens.
              setFallbackStatus("pending");
              return;
            }
            const nextBounds = isValidVideoBounds(res.videoBounds) ? res.videoBounds : null;
            const boundsChanged = formatBoundsKey(nextBounds) !== formatBoundsKey(latestBounds);
            const wasConfirmed = shaderConfirmed;
            shaderConfirmed = true;
            latestBounds = nextBounds;
            callbacks.onStatusChange("true");
            if (boundsChanged || !wasConfirmed) {
              callbacks.onBoundsChange(latestBounds, true);
            }
            return;
          }

          // Shader is not active yet (warming up, audio-only, rotated video, non-gpu-next, or shader error).
          callbacks.transport.cancelPending();
          setFallbackStatus("false");

          if (isDefinitivelyUnsupported(res.reason)) {
            retriesExhausted = true;
            return;
          }

          if (unsupportedRetries < UNSUPPORTED_RETRY_LIMIT) {
            unsupportedRetries += 1;
            const delayMs = unsupportedRetries <= 6 ? 30 : 80;
            scheduleRetry(delayMs, 100);
          } else {
            retriesExhausted = true;
          }
        },

        onError: (error) => {
          if (disposed || reqEpoch !== mediaEpoch) {
            return;
          }
          callbacks.onErrorLog?.(error);

          // Immediately exit "pending" so surfaces render with readable CSS glass during recovery.
          callbacks.transport.cancelPending();
          setFallbackStatus("false");

          if (errorRetries < ERROR_RETRY_LIMIT) {
            errorRetries += 1;
            const delayMs = Math.min(1000, 40 * Math.pow(2, errorRetries - 1));
            scheduleRetry(delayMs, 120);
          } else {
            retriesExhausted = true;
          }
        },
      });
    },

    currentVideoBounds() {
      return shaderConfirmed ? latestBounds : null;
    },

    isShaderConfirmed() {
      return shaderConfirmed;
    },

    dispose() {
      disposed = true;
      cancelRetryTimer();
      callbacks.transport.cancelPending();
    },
  };
}
