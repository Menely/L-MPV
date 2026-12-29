import { invoke } from "@tauri-apps/api/core";
import type {
  LiquidGlassConfigurePayload,
  LiquidGlassConfigureResult,
} from "./types";

export type LiquidGlassInvokeFn = (
  cmd: string,
  args: { options: LiquidGlassConfigurePayload },
) => Promise<LiquidGlassConfigureResult>;

export interface LiquidGlassTransportHandlers {
  onResult?: (res: LiquidGlassConfigureResult) => void;
  onError?: (error: unknown) => void;
}

export interface LiquidGlassTransport {
  send: (
    options: LiquidGlassConfigurePayload,
    handlers?: LiquidGlassTransportHandlers,
  ) => void;
  cancelPending: () => void;
}

interface QueuedGlassRequest {
  options: LiquidGlassConfigurePayload;
  handlers?: LiquidGlassTransportHandlers;
}

/**
 * Creates a single-in-flight IPC transport for `configure_liquid_glass`.
 *
 * - Serializes calls so at most one IPC request is in flight at any time.
 * - Coalesces rapid updates to the latest payload while preserving `forceBounds: true`
 *   when a newer geometry snapshot arrives within the same `mediaEpoch`.
 * - Propagates IPC rejections to `onError` so the sync controller can recover and fall back.
 */
export function createLiquidGlassTransport(
  invokeFn: LiquidGlassInvokeFn = (cmd, args) =>
    invoke<LiquidGlassConfigureResult>(cmd, args),
): LiquidGlassTransport {
  let pending: QueuedGlassRequest | null = null;
  let sending = false;

  const pump = (): void => {
    const next = pending;
    pending = null;
    if (!next) {
      sending = false;
      return;
    }

    void invokeFn("configure_liquid_glass", { options: next.options })
      .then((res) => {
        next.handlers?.onResult?.(res);
      })
      .catch((error: unknown) => {
        next.handlers?.onError?.(error);
      })
      .finally(() => {
        if (pending) {
          pump();
        } else {
          sending = false;
        }
      });
  };

  return {
    send(options, handlers) {
      let mergedOptions = options;
      if (
        pending &&
        pending.options.forceBounds === true &&
        options.active &&
        pending.options.mediaEpoch === options.mediaEpoch &&
        options.forceBounds !== true
      ) {
        mergedOptions = { ...options, forceBounds: true };
      }
      pending = { options: mergedOptions, handlers };
      if (sending) return;
      sending = true;
      pump();
    },
    cancelPending() {
      pending = null;
    },
  };
}
