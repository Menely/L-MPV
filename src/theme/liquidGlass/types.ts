/**
 * Shared types and constants for the Liquid Glass synchronization pipeline.
 */

/** Maximum number of simultaneous GLSL rounded-rectangle slots (must match `glass.lua` and `floating_glass.glsl`). */
export const LIQUID_GLASS_MAX_SLOTS = 24;

/** Maximum retry attempts when the Lua script has not finished registering handlers (`ready: false`). */
export const READY_RETRY_LIMIT = 24;

/** Maximum exponential-backoff retry attempts after a transient Tauri IPC rejection. */
export const ERROR_RETRY_LIMIT = 10;

/** Maximum gentle probes while mpv initializes `vo=gpu-next` and `video-out-params` on media open. */
export const UNSUPPORTED_RETRY_LIMIT = 36;

export type VideoBoundsTuple = [number, number, number, number];

export type LiquidGlassDomStatus = "true" | "pending" | "false";

export interface SurfaceRect {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
  a: number;
  f: number;
  dockedBottom?: boolean;
}

export interface TopBlurRect {
  y: number;
  h: number;
  a: number;
}

export interface GlassTintPayload {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface LiquidGlassSnapshotOptions {
  active: boolean;
  blur: number;
  refraction?: number;
  dispersion?: number;
  viewportW?: number;
  viewportH: number;
  dpr?: number;
  surfaces: SurfaceRect[];
  topBlur?: TopBlurRect | null;
  tint?: GlassTintPayload;
}

export interface LiquidGlassConfigurePayload extends LiquidGlassSnapshotOptions {
  mediaEpoch?: number;
  forceBounds?: boolean;
}

export interface LiquidGlassConfigureResult {
  ready: boolean;
  supported: boolean;
  voSupported?: boolean;
  shaderLoaded?: boolean;
  shaderActive?: boolean;
  warming?: boolean;
  videoBounds?: VideoBoundsTuple | null;
  seq?: number;
  mediaEpoch?: number;
  reason?: string;
  error?: string | null;
}

export interface SurfaceTarget {
  el: HTMLElement;
  rect: DOMRect;
  clipRect?: DOMRect | null;
  nested: boolean;
}

export interface CollectedGlassSurfaces {
  surfaces: SurfaceRect[];
  targets: SurfaceTarget[];
}

/** Formats normalized video bounds into a stable comparison key. */
export function formatBoundsKey(bounds: VideoBoundsTuple | null | undefined): string {
  return bounds ? bounds.map((n) => n.toFixed(5)).join(",") : "";
}

/** Validates that a 4-tuple describes a non-degenerate `[0..1]` video rectangle. */
export function isValidVideoBounds(
  bounds: VideoBoundsTuple | null | undefined,
): bounds is VideoBoundsTuple {
  if (!Array.isArray(bounds) || bounds.length !== 4) return false;
  const [l, t, r, b] = bounds;
  if (![l, t, r, b].every((n) => typeof n === "number" && Number.isFinite(n))) {
    return false;
  }
  return r > l && b > t;
}
