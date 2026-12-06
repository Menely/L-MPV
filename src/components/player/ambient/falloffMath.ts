/**
 * @file falloffMath.ts
 * @description Mathematical core for light falloff, perceptual sRGB
 * correction, corner transitions, and dithering debanding
 * for AmbiLight screen illumination.
 */

import type { AmbientLayout } from "../../../utils/ambientSettingsUtils";

/** Maximum mask buffer dimension on the longer side for crisp bilinear smoothing. */
export const MAX_MASK_DIMENSION = 960;

/** Size of the precomputed light falloff curve LUT. */
export const FALLOFF_LUT_SIZE = 2048;

/** Inverse gamma for perceptual calibration of the mask alpha channel in sRGB. */
export const INV_PERCEPTUAL_GAMMA = 1 / 2.2;

/** Pixel threshold to filter out subpixel frame boundary rounding errors. */
export const MIN_BAR_THRESHOLD_PX = 2;

/** Minimum residual light transmission in sRGB (10% glow, 90% max blackness). */
export const AMBIENT_RESIDUAL_TRANSMITTANCE = 0.10;

/**
 * Clamps a numeric value to the specified interval [min, max].
 */
export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * Smooth quintic interpolation (C2-continuous) on the interval [0, 1].
 * Zero first and second derivatives at endpoints eliminate Mach bands.
 */
export function smootherstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * x * (x * (6 * x - 15) + 10);
}

/**
 * Cubic smoothstep over an arbitrary interval [edge0, edge1].
 */
export function smoothstepRange(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (span <= 0) {
    return x >= edge1 ? 1 : 0;
  }
  const t = clamp((x - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * High-frequency pseudo-blue noise (Interleaved Gradient Noise)
 * to suppress 8-bit banding without regular grid artifacts.
 */
export function interleavedGradientNoise(x: number, y: number): number {
  const dot = (0.06711056 * x + 0.00583715 * y) % 1;
  const f = 52.9829189 * dot;
  return f - Math.floor(f);
}

/**
 * Computes Canvas buffer dimensions matching the current video window aspect,
 * ensuring physically square texels and fast rendering.
 */
export function computeMaskBufferSize(
  layoutWidth: number,
  layoutHeight: number,
): { width: number; height: number } {
  if (
    !Number.isFinite(layoutWidth) ||
    !Number.isFinite(layoutHeight) ||
    layoutWidth <= 0 ||
    layoutHeight <= 0
  ) {
    return { width: 512, height: 512 };
  }
  const scale = Math.min(1, MAX_MASK_DIMENSION / Math.max(layoutWidth, layoutHeight));
  return {
    width: Math.max(64, Math.round(layoutWidth * scale)),
    height: Math.max(64, Math.round(layoutHeight * scale)),
  };
}

/**
 * Builds an sRGB light transmission coefficient LUT [0..1]
 * over normalized distance d in [0, 1].
 */
export function buildTransmittanceLut(fade: number, applyHdrDim: boolean): Float32Array {
  const lut = new Float32Array(FALLOFF_LUT_SIZE);
  const fadeNorm = clamp(fade / 100, 0, 1);
  // At fade=100 the curve is maximally wide and airy (k=0.85); at fade=0 it is focused (k=5.05)
  const baseDecay = 0.85 + Math.pow(1 - fadeNorm, 1.35) * 4.2;
  const decayK = applyHdrDim ? baseDecay + 0.9 : baseDecay;
  const minFloor = applyHdrDim
    ? AMBIENT_RESIDUAL_TRANSMITTANCE * 0.8
    : AMBIENT_RESIDUAL_TRANSMITTANCE;

  for (let i = 0; i < FALLOFF_LUT_SIZE; i++) {
    const d = i / (FALLOFF_LUT_SIZE - 1);
    const window = 1 - smootherstep(d);
    let perceived = window * Math.exp(-decayK * Math.pow(d, 1.75));

    // Uniform soft brightness attenuation across the full bar depth for HDR without edge shadow
    if (applyHdrDim) {
      perceived *= 1 - 0.2 * smootherstep(d);
    }

    const baseTransmittance = perceived > 0 ? Math.pow(perceived, INV_PERCEPTUAL_GAMMA) : 0;
    lut[i] = minFloor + (1 - minFloor) * baseTransmittance;
  }

  lut[0] = 1;
  lut[FALLOFF_LUT_SIZE - 1] = minFloor;
  return lut;
}

/**
 * Computes angular weight of the backlight direction with soft diagonal feathering.
 */
export function computeDirectionWeight(
  dx: number,
  dy: number,
  hOn: boolean,
  vOn: boolean,
): number {
  if (!hOn && !vOn) {
    return 0;
  }
  if (dx <= 0) {
    return vOn ? 1 : 0;
  }
  if (dy <= 0) {
    return hOn ? 1 : 0;
  }
  if (hOn && vOn) {
    return 1;
  }
  // Smooth angular transition around the diagonal instead of a sharp triangular cut
  const ratio = dy / (dx + dy);
  const blend = smoothstepRange(0.25, 0.75, ratio);
  return vOn ? blend : 1 - blend;
}

/**
 * Checks whether visible black bars exist around the frame (>= 2 px).
 */
export function hasVisibleBars(layout: AmbientLayout | null): boolean {
  if (!layout || layout.w <= 0 || layout.h <= 0) {
    return false;
  }
  return (
    layout.mt >= MIN_BAR_THRESHOLD_PX ||
    layout.mb >= MIN_BAR_THRESHOLD_PX ||
    layout.ml >= MIN_BAR_THRESHOLD_PX ||
    layout.mr >= MIN_BAR_THRESHOLD_PX
  );
}

/**
 * Compares two geometric layouts for exact parameter equality
 * to prevent redundant Canvas redraws.
 */
export function areAmbientLayoutsEqual(
  prev: AmbientLayout | null,
  next: AmbientLayout | null,
): boolean {
  if (prev === next) {
    return true;
  }
  if (!prev || !next) {
    return false;
  }
  return (
    prev.w === next.w &&
    prev.h === next.h &&
    prev.mt === next.mt &&
    prev.mb === next.mb &&
    prev.ml === next.ml &&
    prev.mr === next.mr &&
    prev.isHdr === next.isHdr
  );
}
