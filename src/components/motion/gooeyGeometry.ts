export interface SelectionRect {
  left: number;
  top: number;
  width: number;
  height: number;
  borderRadius: number;
}

export interface GooeyDropletPose {
  cx: number;
  cy: number;
  r: number;
}

export interface GooeyFramePose {
  pill: SelectionRect;
  droplets: GooeyDropletPose[];
  groupAlphaMultiplier: number;
  done: boolean;
}

export interface GooeyParticleTrajectory {
  kind: "wake" | "orbit";
  startX: number;
  startY: number;
  cp1X: number;
  cp1Y: number;
  cp2X: number;
  cp2Y: number;
  endX: number;
  endY: number;
  swirlRadius: number;
  startAngle: number;
  endAngle: number;
  waveAmp: number;
  waveFreq: number;
  wavePhase: number;
  normalX: number;
  normalY: number;
  peakRadius: number;
  delayMs: number;
  durationMs: number;
}

export const GOOEY_DROPLET_COUNT = 17;
export const GOOEY_DURATION_MS = 640;

const TWO_PI = Math.PI * 2;
const WAKE_COUNT = 7;
const ORBIT_COUNT = GOOEY_DROPLET_COUNT - WAKE_COUNT;

interface MotionBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface MotionFrame {
  fromCx: number;
  fromCy: number;
  toCx: number;
  toCy: number;
  ux: number;
  uy: number;
  nx: number;
  ny: number;
  halfForwardFrom: number;
  halfForwardTo: number;
  halfPerpTo: number;
  maxWakePerp: number;
  minDim: number;
  bounds: MotionBounds;
}

function clamp(value: number, min: number, max: number): number {
  if (min > max) return (min + max) / 2;
  return value <= min ? min : value >= max ? max : value;
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function easeOutQuint(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv * inv * inv;
}

function seededUnit(seed: number, index: number): number {
  const x = Math.sin((seed + 1) * 127.1 + (index + 1) * 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function noise(spread: number, seed: number, index: number): number {
  return spread / 2 - seededUnit(seed, index) * spread;
}

/**
 * Evaluates a cubic Bezier scalar coordinate `(p0, cp1, cp2, p1)` at `t in [0, 1]`.
 */
function cubicBezier(p0: number, cp1: number, cp2: number, p1: number, t: number): number {
  const inv = 1 - t;
  const inv2 = inv * inv;
  const t2 = t * t;
  return inv2 * inv * p0 + 3 * inv2 * t * cp1 + 3 * inv * t2 * cp2 + t2 * t * p1;
}

function computeUnionBounds(fromRect: SelectionRect, toRect: SelectionRect): MotionBounds {
  const inset = 0.5;
  return {
    minX: Math.min(fromRect.left, toRect.left) + inset,
    maxX: Math.max(fromRect.left + fromRect.width, toRect.left + toRect.width) - inset,
    minY: Math.min(fromRect.top, toRect.top) + inset,
    maxY: Math.max(fromRect.top + fromRect.height, toRect.top + toRect.height) - inset,
  };
}

function clampPoint(x: number, y: number, bounds: MotionBounds): { x: number; y: number } {
  return {
    x: clamp(x, bounds.minX, bounds.maxX),
    y: clamp(y, bounds.minY, bounds.maxY),
  };
}

function computeMotionFrame(fromRect: SelectionRect, toRect: SelectionRect): MotionFrame {
  const fromCx = fromRect.left + fromRect.width / 2;
  const fromCy = fromRect.top + fromRect.height / 2;
  const toCx = toRect.left + toRect.width / 2;
  const toCy = toRect.top + toRect.height / 2;
  const dx = toCx - fromCx;
  const dy = toCy - fromCy;
  const travelDist = Math.hypot(dx, dy);
  const ux = travelDist > 0.5 ? dx / travelDist : 1;
  const uy = travelDist > 0.5 ? dy / travelDist : 0;
  const nx = -uy;
  const ny = ux;

  const halfForwardFrom = (Math.abs(ux) * fromRect.width + Math.abs(uy) * fromRect.height) / 2;
  const halfForwardTo = (Math.abs(ux) * toRect.width + Math.abs(uy) * toRect.height) / 2;
  const halfPerpFrom = (Math.abs(nx) * fromRect.width + Math.abs(ny) * fromRect.height) / 2;
  const halfPerpTo = (Math.abs(nx) * toRect.width + Math.abs(ny) * toRect.height) / 2;
  const minHalfPerp = Math.min(halfPerpFrom, halfPerpTo);

  return {
    fromCx,
    fromCy,
    toCx,
    toCy,
    ux,
    uy,
    nx,
    ny,
    halfForwardFrom,
    halfForwardTo,
    halfPerpTo,
    maxWakePerp: Math.max(4, minHalfPerp - 1.5),
    minDim: Math.min(fromRect.height, toRect.height, fromRect.width, toRect.width),
    bounds: computeUnionBounds(fromRect, toRect),
  };
}

function createWakeTrajectories(frame: MotionFrame, seed: number): GooeyParticleTrajectory[] {
  // Balanced vertical lanes spanning the full tab height (top, upper-mid, center, lower-mid, bottom).
  const lanes = [-0.94, -0.58, -0.2, 0.0, 0.2, 0.58, 0.94];
  const radiusScales = [0.22, 0.24, 0.21, 0.25, 0.21, 0.24, 0.22];
  const out: GooeyParticleTrajectory[] = [];

  for (let i = 0; i < WAKE_COUNT; i++) {
    const lane = lanes[i];
    const laneJitter = noise(0.16, seed + 13, i);
    const baseLane = clamp(lane + laneJitter, -0.98, 0.98);
    const sign = baseLane >= 0 ? 1 : -1;
    const isCenterBand = Math.abs(lane) <= 0.25;

    const startForward =
      -frame.halfForwardFrom * (0.16 + seededUnit(seed + 3, i) * 0.45) + noise(6, seed + 5, i);
    const startPerp =
      frame.maxWakePerp *
      (isCenterBand ? -sign * (0.35 + seededUnit(seed + 9, i) * 0.35) : baseLane * 0.72 + noise(0.25, seed + 7, i));
    const p0 = clampPoint(
      frame.fromCx + frame.ux * startForward + frame.nx * startPerp,
      frame.fromCy + frame.uy * startForward + frame.ny * startPerp,
      frame.bounds,
    );

    const endForward = (seededUnit(seed + 19, i) - 0.5) * frame.halfForwardTo * 0.95;
    const endPerp = frame.maxWakePerp * clamp(baseLane * 0.85 + noise(0.3, seed + 23, i), -0.96, 0.96);
    const p1 = clampPoint(
      frame.toCx + frame.ux * endForward + frame.nx * endPerp,
      frame.toCy + frame.uy * endForward + frame.ny * endPerp,
      frame.bounds,
    );

    const cp1T = 0.22 + seededUnit(seed + 29, i) * 0.2;
    const cp2T = 0.64 + seededUnit(seed + 31, i) * 0.2;
    const swingDir = (i + seed) % 2 === 0 ? 1 : -1;
    const cp1Perp = isCenterBand
      ? swingDir * frame.maxWakePerp * (0.68 + seededUnit(seed + 37, i) * 0.28)
      : frame.maxWakePerp * baseLane;
    const cp2Perp = isCenterBand
      ? -swingDir * frame.maxWakePerp * (0.68 + seededUnit(seed + 41, i) * 0.28)
      : frame.maxWakePerp * clamp(baseLane * 0.88 - sign * seededUnit(seed + 41, i) * 0.32, -0.98, 0.98);

    const cp1 = clampPoint(
      lerp(frame.fromCx, frame.toCx, cp1T) + frame.nx * cp1Perp,
      lerp(frame.fromCy, frame.toCy, cp1T) + frame.ny * cp1Perp,
      frame.bounds,
    );
    const cp2 = clampPoint(
      lerp(frame.fromCx, frame.toCx, cp2T) + frame.nx * cp2Perp,
      lerp(frame.fromCy, frame.toCy, cp2T) + frame.ny * cp2Perp,
      frame.bounds,
    );

    out.push({
      kind: "wake",
      startX: p0.x,
      startY: p0.y,
      cp1X: cp1.x,
      cp1Y: cp1.y,
      cp2X: cp2.x,
      cp2Y: cp2.y,
      endX: p1.x,
      endY: p1.y,
      swirlRadius: 1.5 + seededUnit(seed + 43, i) * 1.8,
      startAngle: sign * 0.35 + i * 0.5,
      endAngle: sign * (Math.PI + 1.2) + i * 0.5,
      waveAmp: 1.6 + seededUnit(seed + 47, i) * 1.6,
      waveFreq: isCenterBand ? 1.5 : 1.0,
      wavePhase: seededUnit(seed + 53, i) * TWO_PI,
      normalX: frame.nx,
      normalY: frame.ny,
      peakRadius: Math.max(4.5, Math.min(7.8, frame.minDim * radiusScales[i])),
      delayMs: Math.round(seededUnit(seed + 59, i) * 105),
      durationMs: 340 + Math.round(seededUnit(seed + 61, i) * 90),
    });
  }

  return out;
}

function createOrbitTrajectories(frame: MotionFrame, seed: number): GooeyParticleTrajectory[] {
  const out: GooeyParticleTrajectory[] = [];
  // Spread perimeter ripples across top rim (4), bottom rim (4), and rounded end-caps (2).
  const rimAnchors = [
    { fx: -0.72, py: -0.98, dir: 1 },
    { fx: -0.24, py: -1.0, dir: -1 },
    { fx: 0.24, py: -1.0, dir: 1 },
    { fx: 0.72, py: -0.98, dir: -1 },
    { fx: -0.72, py: 0.98, dir: -1 },
    { fx: -0.24, py: 1.0, dir: 1 },
    { fx: 0.24, py: 1.0, dir: -1 },
    { fx: 0.72, py: 0.98, dir: 1 },
    { fx: -0.98, py: 0.05, dir: 1 },
    { fx: 0.98, py: -0.05, dir: -1 },
  ];

  for (let i = 0; i < ORBIT_COUNT; i++) {
    const anchor = rimAnchors[i % rimAnchors.length];
    const pointAtRim = (fNorm: number, pNorm: number) =>
      clampPoint(
        frame.toCx + frame.ux * (fNorm * frame.halfForwardTo) + frame.nx * (pNorm * frame.halfPerpTo),
        frame.toCy + frame.uy * (fNorm * frame.halfForwardTo) + frame.ny * (pNorm * frame.halfPerpTo),
        frame.bounds,
      );

    const glideSpan = (0.18 + seededUnit(seed + 67, i) * 0.18) * anchor.dir * ((seed + i) % 2 === 0 ? 1 : -1);
    const fStart = anchor.fx + noise(0.14, seed + 71, i);
    const fEnd = clamp(fStart + glideSpan, -0.96, 0.96);
    const isEndCap = Math.abs(anchor.py) < 0.3;

    const pStart = isEndCap ? anchor.py + noise(0.3, seed + 73, i) : anchor.py * 0.68;
    const pCrest1 = isEndCap ? pStart + anchor.dir * 0.35 : anchor.py * (0.98 + seededUnit(seed + 79, i) * 0.08);
    const pCrest2 = isEndCap ? pStart - anchor.dir * 0.32 : anchor.py * (0.95 + seededUnit(seed + 83, i) * 0.1);
    const pEnd = isEndCap ? pStart * 0.4 : anchor.py * 0.72;

    const p0 = pointAtRim(fStart * 0.84, pStart);
    const cp1 = pointAtRim(lerp(fStart, fEnd, 0.35), pCrest1);
    const cp2 = pointAtRim(lerp(fStart, fEnd, 0.72), pCrest2);
    const p1 = pointAtRim(fEnd, pEnd);
    const startAngle = Math.atan2(anchor.py, anchor.fx);

    out.push({
      kind: "orbit",
      startX: p0.x,
      startY: p0.y,
      cp1X: cp1.x,
      cp1Y: cp1.y,
      cp2X: cp2.x,
      cp2Y: cp2.y,
      endX: p1.x,
      endY: p1.y,
      swirlRadius: 1.4 + seededUnit(seed + 89, i) * 1.4,
      startAngle,
      endAngle: startAngle + anchor.dir * (Math.PI * 0.8 + seededUnit(seed + 97, i) * 0.7),
      waveAmp: 1.8 + seededUnit(seed + 101, i) * 1.4,
      waveFreq: 1.5,
      wavePhase: seededUnit(seed + 103, i) * TWO_PI,
      normalX: isEndCap ? frame.ux : frame.nx,
      normalY: isEndCap ? frame.uy : frame.ny,
      peakRadius: Math.max(4.6, Math.min(7.5, frame.minDim * (0.19 + seededUnit(seed + 107, i) * 0.07))),
      delayMs: 55 + Math.round(seededUnit(seed + 109, i) * 115),
      durationMs: 340 + Math.round(seededUnit(seed + 113, i) * 100),
    });
  }

  return out;
}

/**
 * Parses a computed CSS `rgb(...)` or `rgba(...)` string into an opaque `rgb(r, g, b)` fill
 * and a separate container alpha so the SVG metaball filter operates cleanly on 100% alpha shapes.
 */
export function parseCssColorToRgbAlpha(
  cssColor: string,
  fallbackAlpha = 0.18,
): { rgb: string; alpha: number } {
  const match = cssColor
    .trim()
    .match(/^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);

  if (!match) {
    return { rgb: "rgb(127, 199, 255)", alpha: fallbackAlpha };
  }

  const r = Math.round(Number(match[1]));
  const g = Math.round(Number(match[2]));
  const b = Math.round(Number(match[3]));
  let alpha = 1;

  if (match[4] !== undefined) {
    alpha = match[4].endsWith("%")
      ? Number(match[4].slice(0, -1)) / 100
      : Number(match[4]);
  }

  if (!Number.isFinite(alpha) || alpha <= 0.01) {
    alpha = fallbackAlpha;
  }

  return {
    rgb: `rgb(${r}, ${g}, ${b})`,
    alpha: Math.min(1, Math.max(0.05, Number(alpha.toFixed(4)))),
  };
}

/**
 * Builds 17 card-contained droplet trajectories combining:
 * - 7 balanced trailing `wake` droplets distributed across the full card height (top, middle, bottom),
 * - 10 perimeter `orbit` wave droplets distributed around top, bottom, and side borders for rich wavy arrival.
 */
export function buildGooeyTrajectories(
  fromRect: SelectionRect,
  toRect: SelectionRect,
  seed = 1,
): GooeyParticleTrajectory[] {
  const frame = computeMotionFrame(fromRect, toRect);
  return [
    ...createWakeTrajectories(frame, seed),
    ...createOrbitTrajectories(frame, seed),
  ];
}

/**
 * Evaluates the frame pose for the leading pill and all card-contained droplets at `elapsedMs`.
 */
export function evaluateGooeyFrame(
  fromRect: SelectionRect,
  toRect: SelectionRect,
  elapsedMs: number,
  trajectories: readonly GooeyParticleTrajectory[],
): GooeyFramePose {
  const safeElapsed = Math.max(0, elapsedMs);
  const pillT = easeOutCubic(clamp01(safeElapsed / 240));
  const travelX = toRect.left - fromRect.left;
  const travelY = toRect.top - fromRect.top;
  const stretchEnvelope = Math.sin(clamp01(safeElapsed / 240) * Math.PI);
  const extraStretchX = Math.min(20, Math.abs(travelX) * 0.16) * stretchEnvelope;
  const extraStretchY = Math.min(10, Math.abs(travelY) * 0.16) * stretchEnvelope;

  const baseLeft = lerp(fromRect.left, toRect.left, pillT);
  const baseTop = lerp(fromRect.top, toRect.top, pillT);
  const baseWidth = lerp(fromRect.width, toRect.width, pillT);
  const baseHeight = lerp(fromRect.height, toRect.height, pillT);

  const pillLeft = travelX >= 0 ? baseLeft - extraStretchX * 0.35 : baseLeft - extraStretchX * 0.65;
  const pillTop = travelY >= 0 ? baseTop - extraStretchY * 0.35 : baseTop - extraStretchY * 0.65;
  const pillWidth = baseWidth + extraStretchX;
  const pillHeight = baseHeight + extraStretchY;

  const swellEnvelope = Math.sin(clamp01(safeElapsed / GOOEY_DURATION_MS) * Math.PI);
  const groupAlphaMultiplier = 1 + 0.52 * swellEnvelope;
  const bounds = computeUnionBounds(fromRect, toRect);

  const droplets = trajectories.map((traj) => {
    const rawT = clamp01((safeElapsed - traj.delayMs) / traj.durationMs);
    if (safeElapsed < traj.delayMs || rawT >= 1) {
      return { cx: traj.startX, cy: traj.startY, r: 0 };
    }

    const posT = traj.kind === "orbit" ? easeOutQuint(rawT) : easeOutCubic(rawT);
    const angle = lerp(traj.startAngle, traj.endAngle, posT);
    const swirlAmp = traj.swirlRadius * Math.sin(rawT * Math.PI);
    const waveOffset =
      traj.waveAmp * Math.sin(posT * Math.PI * traj.waveFreq + traj.wavePhase) * Math.sin(posT * Math.PI);

    const rawCx =
      cubicBezier(traj.startX, traj.cp1X, traj.cp2X, traj.endX, posT) +
      Math.cos(angle % TWO_PI) * swirlAmp +
      traj.normalX * waveOffset;
    const rawCy =
      cubicBezier(traj.startY, traj.cp1Y, traj.cp2Y, traj.endY, posT) +
      Math.sin(angle % TWO_PI) * swirlAmp +
      traj.normalY * waveOffset;

    const clamped = clampPoint(rawCx, rawCy, bounds);

    const sizeScale =
      rawT < 0.18
        ? easeOutCubic(rawT / 0.18)
        : rawT < 0.58
          ? 1
          : 1 - easeOutCubic((rawT - 0.58) / 0.42);

    return {
      cx: clamped.x,
      cy: clamped.y,
      r: Math.max(0, traj.peakRadius * sizeScale),
    };
  });

  return {
    pill: {
      left: pillLeft,
      top: pillTop,
      width: pillWidth,
      height: pillHeight,
      borderRadius: lerp(fromRect.borderRadius, toRect.borderRadius, pillT),
    },
    droplets,
    groupAlphaMultiplier,
    done: safeElapsed >= GOOEY_DURATION_MS,
  };
}
