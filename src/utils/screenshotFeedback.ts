const SCREENSHOT_EFFECT_EVENT = "l-mpv-screenshot-effect";
const SCREENSHOT_RECEIVE_EVENT = "l-mpv-screenshot-receive";

export const SCREENSHOT_FLIGHT_DURATION_SEC = 1.05;
export const SCREENSHOT_ARRIVE_MS = 930;

export type ScreenshotEffectKind = "save" | "copy";

export interface ScreenshotCaptureSource {
  path: string;
  position: number;
  videoTrack: number | null;
  hasVideo: boolean;
  width: number;
  height: number;
}

export interface ScreenshotEffectPreview {
  relPath?: string;
  dataUrl?: string;
}

export interface ScreenshotEffectDetail {
  kind: ScreenshotEffectKind;
  capture: ScreenshotCaptureSource | null;
  preview: ScreenshotEffectPreview | null;
}

let activeCaptureSource: ScreenshotCaptureSource | null = null;

/**
 * Updates the latest lightweight playback snapshot used by the screenshot
 * fly-to-icon overlay without triggering React state renders.
 */
export function setScreenshotCaptureSource(source: ScreenshotCaptureSource | null): void {
  activeCaptureSource = source;
}

export function getScreenshotCaptureSource(): ScreenshotCaptureSource | null {
  return activeCaptureSource;
}

/**
 * Broadcasts a visual screenshot feedback event containing the active frame snapshot
 * and, when available, the exact captured preview source (`relPath` or `dataUrl`).
 */
export function triggerScreenshotEffect(
  kind: ScreenshotEffectKind = "save",
  preview?: ScreenshotEffectPreview | null,
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<ScreenshotEffectDetail>(SCREENSHOT_EFFECT_EVENT, {
      detail: {
        kind,
        capture: activeCaptureSource ? { ...activeCaptureSource } : null,
        preview: preview ?? null,
      },
    }),
  );
}

/**
 * Subscribes to screenshot shutter feedback events. Returns an unsubscribe fn.
 */
export function subscribeScreenshotEffect(
  listener: (detail: ScreenshotEffectDetail) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (event: Event) => {
    const custom = event as CustomEvent<ScreenshotEffectDetail | undefined>;
    listener({
      kind: custom.detail?.kind ?? "save",
      capture: custom.detail?.capture ?? null,
      preview: custom.detail?.preview ?? null,
    });
  };
  window.addEventListener(SCREENSHOT_EFFECT_EVENT, handler);
  return () => window.removeEventListener(SCREENSHOT_EFFECT_EVENT, handler);
}

/**
 * Fires when the captured miniature frame arrives at the camera icon so the icon
 * can play its absorb/receive animation in sync with the landing pulse.
 */
export function triggerScreenshotReceive(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(SCREENSHOT_RECEIVE_EVENT));
}

export function subscribeScreenshotReceive(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => listener();
  window.addEventListener(SCREENSHOT_RECEIVE_EVENT, handler);
  return () => window.removeEventListener(SCREENSHOT_RECEIVE_EVENT, handler);
}
