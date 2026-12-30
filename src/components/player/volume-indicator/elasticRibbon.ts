/**
 * Frame-rate-independent velocity-driven physics and low-allocation SVG contour
 * generator for the elastic volume ribbon indicator.
 *
 * The entire track silhouette (both the unfilled background and the filled
 * accent/boost region) is clipped to a single symmetrical bulging ribbon path.
 * The bulge peak stays strictly locked to the active fill edge while swelling
 * with movement speed, stretching a subtle inertial tail backward along the
 * motion direction, and smoothly relaxing back into a flat pill when settled.
 */

export const ELASTIC_VOLUME_RANGE = {
  min: 0,
  max: 150,
  nominal: 100,
} as const;

export const ELASTIC_PHYSICS = {
  /** Time constant for the active fill cut line (fast & responsive). */
  fillTauSec: 0.02,
  /** Time constant for inflating the bulge on velocity/lag changes. */
  attackTauSec: 0.022,
  /** Time constant for relaxing the bulge back into a flat pill when settled. */
  releaseTauSec: 0.078,
  /** Time constant smoothing the directional tail bias (-1..1). */
  tailTauSec: 0.095,
  /** Extra trailing shoulder multiplier along the opposite side of motion. */
  tailStretchFactor: 0.68,
  /** Front shoulder tightening factor ahead of motion so the peak leads cleanly. */
  frontTightenFactor: 0.48,
  /** Fixed maximum integration substep in seconds for Hz independence. */
  maxSubstepSec: 0.004,
  /** Clamp maximum elapsed frame delta to prevent explosions after tab switches. */
  maxFrameDtSec: 0.05,
  /** Subtle rounding parameter at the diamond apex so the peak stays smooth. */
  apexRoundness: 0.078,
  /** Exponent controlling the concave shoulders tapering into the flat track. */
  shoulderExponent: 1.9,
} as const;

export interface ElasticRibbonGeometry {
  viewBoxWidth: number;
  viewBoxHeight: number;
  padX: number;
  baseHalfH: number;
  peakExtraHalfH: number;
  baseHalfW: number;
  extraHalfW: number;
}

/** Geometry presets shared by the on-frame overlay and compact OSD card. */
export const OVERLAY_RIBBON_GEOMETRY: ElasticRibbonGeometry = {
  viewBoxWidth: 360,
  viewBoxHeight: 34,
  padX: 4,
  baseHalfH: 2.6,
  peakExtraHalfH: 10.6,
  baseHalfW: 42,
  extraHalfW: 26,
};

export const OSD_RIBBON_GEOMETRY: ElasticRibbonGeometry = {
  viewBoxWidth: 116,
  viewBoxHeight: 18,
  padX: 2,
  baseHalfH: 2,
  peakExtraHalfH: 5.4,
  baseHalfW: 18,
  extraHalfW: 10,
};

export interface ElasticRibbonState {
  /** Current position of the vertical fill cut line in volume units (0..150). */
  fillVol: number;
  /** Center of the traveling bulge in volume units (locked strictly to `fillVol`). */
  bulgeVol: number;
  /** Velocity of the active fill cut line in volume units per second. */
  bulgeVel: number;
  /** Normalized bulge inflation factor (0 = flat track, 1 = full diamond swell). */
  bulgeAmp: number;
  /** Smoothed signed motion direction (`-1` dropping left, `+1` rising right) controlling tail stretch. */
  dirBias: number;
}

/** Reusable buffers avoiding per-frame array allocations inside `requestAnimationFrame`. */
export interface ElasticRibbonScratch {
  xs: number[];
  halfHeights: number[];
  parts: string[];
}

export interface ElasticRibbonTargets {
  clipPath: SVGPathElement | null;
  shadowPath: SVGPathElement | null;
  normalFill: SVGRectElement | null;
  boostFill: SVGRectElement | null;
  nominalTick: SVGLineElement | null;
}

export function createElasticRibbonScratch(): ElasticRibbonScratch {
  return {
    xs: [],
    halfHeights: [],
    parts: [],
  };
}

export function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 0;
  return Math.max(ELASTIC_VOLUME_RANGE.min, Math.min(ELASTIC_VOLUME_RANGE.max, volume));
}

export function createElasticRibbonState(initialVolume: number): ElasticRibbonState {
  const v = clampVolume(initialVolume);
  return {
    fillVol: v,
    bulgeVol: v,
    bulgeVel: 0,
    bulgeAmp: 0,
    dirBias: 0,
  };
}

function computeTargetAmp(absLag: number, absVel: number): number {
  const combinedEnergy = (absLag / 10.0) * 0.9 + (absVel / 210) * 0.55;
  // Softly fade tiny trailing residuals to zero so the bar snaps flat cleanly.
  if (combinedEnergy < 0.035) return 0;
  return 1 - Math.exp(-(combinedEnergy - 0.035) * 1.45);
}

/**
 * Injects a subtle elastic pulse when the user scrolls or presses past the
 * `0%` or `150%` boundary so even clamped hits feel alive and responsive.
 */
export function applyBoundaryPulse(state: ElasticRibbonState, volume: number): void {
  const v = clampVolume(volume);
  const atMin = v <= ELASTIC_VOLUME_RANGE.min;
  const atMax = v >= ELASTIC_VOLUME_RANGE.max;
  if (!atMin && !atMax) return;
  state.bulgeVol = v;
  state.bulgeVel = atMin ? 36 : -36;
  state.bulgeAmp = Math.max(state.bulgeAmp, 0.34);
  // Stretch the visible tail inward from the hit boundary (right at 0%, left at 150%).
  state.dirBias = atMin ? -0.8 : 0.8;
}

/**
 * Advances the ribbon simulation by `dtMs` milliseconds toward `targetVolume`.
 * Keeps the bulge peak locked strictly to the active fill cut line while
 * swelling from movement speed and stretching a smoothed tail opposite the
 * motion direction. Fixed substeps keep 60 / 120 / 144 / 240 Hz identical.
 * Returns `true` when the ribbon has fully settled.
 */
export function stepElasticRibbon(
  state: ElasticRibbonState,
  targetVolume: number,
  dtMs: number,
  motionAllowed: boolean,
): boolean {
  const target = clampVolume(targetVolume);

  if (!motionAllowed) {
    state.fillVol = target;
    state.bulgeVol = target;
    state.bulgeVel = 0;
    state.bulgeAmp = 0;
    state.dirBias = 0;
    return true;
  }

  const rawDtSec = Number.isFinite(dtMs) && dtMs > 0 ? dtMs / 1000 : 1 / 60;
  const totalDtSec = Math.min(ELASTIC_PHYSICS.maxFrameDtSec, rawDtSec);
  const steps = Math.max(1, Math.ceil(totalDtSec / ELASTIC_PHYSICS.maxSubstepSec));
  const dt = totalDtSec / steps;

  const {
    fillTauSec,
    attackTauSec,
    releaseTauSec,
    tailTauSec,
  } = ELASTIC_PHYSICS;

  const fullDecay = Math.exp(-dt / fillTauSec);
  const attackAlpha = 1 - Math.exp(-dt / attackTauSec);
  const releaseAlpha = 1 - Math.exp(-dt / releaseTauSec);
  const tailAlpha = 1 - Math.exp(-dt / tailTauSec);

  for (let i = 0; i < steps; i++) {
    const f0 = state.fillVol;
    const f1 = target + (f0 - target) * fullDecay;
    const instantVel = (f1 - f0) / dt;
    const absLag = Math.abs(target - f1);

    state.fillVol = f1;
    state.bulgeVol = f1;
    state.bulgeVel = instantVel;

    const targetAmp = computeTargetAmp(absLag, Math.abs(instantVel));
    const ampAlpha = targetAmp > state.bulgeAmp ? attackAlpha : releaseAlpha;
    state.bulgeAmp += (targetAmp - state.bulgeAmp) * ampAlpha;

    const targetDir =
      Math.abs(instantVel) > 6 ? Math.max(-1, Math.min(1, instantVel / 180)) : 0;
    state.dirBias += (targetDir - state.dirBias) * tailAlpha;
  }

  const settled =
    Math.abs(target - state.fillVol) < 0.06 &&
    state.bulgeAmp < 0.012 &&
    Math.abs(state.dirBias) < 0.02;

  if (settled) {
    state.fillVol = target;
    state.bulgeVol = target;
    state.bulgeVel = 0;
    state.bulgeAmp = 0;
    state.dirBias = 0;
  }

  return settled;
}

/** Smoothly rounded diamond-spindle profile in [0, 1] for a given distance from bulge center. */
export function evaluateBulgeProfile(distPx: number, halfWidthPx: number): number {
  if (!Number.isFinite(halfWidthPx) || halfWidthPx <= 0.01) return 0;
  const absU = Math.abs(distPx) / halfWidthPx;
  if (absU >= 1) return 0;
  const r = ELASTIC_PHYSICS.apexRoundness;
  const smoothAbs = Math.sqrt(absU * absU + r * r) - r;
  const normU = Math.min(1, smoothAbs / (1 - r));
  return Math.pow(1 - normU, ELASTIC_PHYSICS.shoulderExponent);
}

/** Returns the half-thickness of the ribbon at horizontal coordinate `x`. */
export function sampleRibbonHalfHeight(
  x: number,
  bulgeCenterX: number,
  bulgeHalfW: number,
  amp: number,
  geom: ElasticRibbonGeometry,
): number {
  if (amp <= 0.002) return geom.baseHalfH;
  const profile = evaluateBulgeProfile(x - bulgeCenterX, bulgeHalfW);
  return geom.baseHalfH + amp * geom.peakExtraHalfH * profile;
}

function resolveBulgeCenterX(state: ElasticRibbonState, geom: ElasticRibbonGeometry): number {
  const trackW = Math.max(0, geom.viewBoxWidth - geom.padX * 2);
  const clampedBulge = Math.max(
    ELASTIC_VOLUME_RANGE.min,
    Math.min(ELASTIC_VOLUME_RANGE.max, state.bulgeVol),
  );
  return geom.padX + (clampedBulge / ELASTIC_VOLUME_RANGE.max) * trackW;
}

function resolveBulgeHalfWidths(
  amp: number,
  dirBias: number,
  geom: ElasticRibbonGeometry,
): { leftHalfW: number; rightHalfW: number } {
  const symHalfW = geom.baseHalfW + amp * geom.extraHalfW;
  const clamped = Math.max(-1, Math.min(1, dirBias));
  const strength = Math.abs(clamped);
  const stretch = 1 + strength * ELASTIC_PHYSICS.tailStretchFactor;
  const tighten = 1 - strength * ELASTIC_PHYSICS.frontTightenFactor;
  return clamped >= 0
    ? { leftHalfW: symHalfW * stretch, rightHalfW: symHalfW * tighten }
    : { leftHalfW: symHalfW * tighten, rightHalfW: symHalfW * stretch };
}

function sampleDirectionalHalfHeight(
  x: number,
  bulgeCenterX: number,
  leftHalfW: number,
  rightHalfW: number,
  amp: number,
  geom: ElasticRibbonGeometry,
): number {
  if (amp <= 0.002) return geom.baseHalfH;
  const dist = x - bulgeCenterX;
  const halfW = dist < 0 ? leftHalfW : rightHalfW;
  const profile = evaluateBulgeProfile(dist, halfW);
  return geom.baseHalfH + amp * geom.peakExtraHalfH * profile;
}

/** Builds a closed, symmetrical-vertically SVG path string for the current ribbon state. */
export function buildElasticRibbonPath(
  state: ElasticRibbonState,
  geom: ElasticRibbonGeometry,
  scratch?: ElasticRibbonScratch,
): string {
  const startX = geom.padX;
  const trackW = Math.max(geom.baseHalfH * 2, geom.viewBoxWidth - geom.padX * 2);
  const endX = startX + trackW;
  const cy = geom.viewBoxHeight / 2;

  const amp = Math.max(0, Math.min(1, state.bulgeAmp));
  if (amp <= 0.002) {
    const r = geom.baseHalfH;
    const yTop = cy - r;
    const yBot = cy + r;
    const rFixed = r.toFixed(2);
    const leftX = (startX + r).toFixed(2);
    const rightX = (endX - r).toFixed(2);
    const topStr = yTop.toFixed(2);
    const botStr = yBot.toFixed(2);
    return `M ${leftX} ${topStr} L ${rightX} ${topStr} A ${rFixed} ${rFixed} 0 0 1 ${rightX} ${botStr} L ${leftX} ${botStr} A ${rFixed} ${rFixed} 0 0 1 ${leftX} ${topStr} Z`;
  }

  const bulgeCenterX = resolveBulgeCenterX(state, geom);
  const { leftHalfW, rightHalfW } = resolveBulgeHalfWidths(amp, state.dirBias, geom);

  const leftEdgeH = sampleDirectionalHalfHeight(
    startX, bulgeCenterX, leftHalfW, rightHalfW, amp, geom,
  );
  const rightEdgeH = sampleDirectionalHalfHeight(
    endX, bulgeCenterX, leftHalfW, rightHalfW, amp, geom,
  );
  const leftCapR = Math.min(Math.max(geom.baseHalfH, leftEdgeH * 0.7), trackW * 0.2);
  const rightCapR = Math.min(Math.max(geom.baseHalfH, rightEdgeH * 0.7), trackW * 0.2);

  const innerStart = startX + leftCapR;
  const innerEnd = endX - rightCapR;
  const bulgeStart = Math.max(innerStart, bulgeCenterX - leftHalfW);
  const bulgeEnd = Math.min(innerEnd, bulgeCenterX + rightHalfW);

  const xs = scratch ? scratch.xs : [];
  const halfHeights = scratch ? scratch.halfHeights : [];
  const parts = scratch ? scratch.parts : [];
  xs.length = 0;
  halfHeights.length = 0;
  parts.length = 0;

  xs.push(innerStart);
  if (bulgeStart > innerStart + 0.5) {
    xs.push(bulgeStart);
  }

  const segments = Math.max(20, Math.round((bulgeEnd - bulgeStart) / 3.0));
  if (bulgeEnd > bulgeStart + 0.5) {
    const span = bulgeEnd - bulgeStart;
    for (let i = 1; i < segments; i++) {
      xs.push(bulgeStart + (span * i) / segments);
    }
    xs.push(bulgeEnd);
  }

  if (innerEnd > xs[xs.length - 1] + 0.5) {
    xs.push(innerEnd);
  }

  const count = xs.length;
  for (let i = 0; i < count; i++) {
    halfHeights.push(
      sampleDirectionalHalfHeight(xs[i], bulgeCenterX, leftHalfW, rightHalfW, amp, geom),
    );
  }

  const firstH = halfHeights[0];
  const lastH = halfHeights[count - 1];

  parts.push(`M ${xs[0].toFixed(2)} ${(cy - firstH).toFixed(2)}`);
  for (let i = 1; i < count; i++) {
    parts.push(`L ${xs[i].toFixed(2)} ${(cy - halfHeights[i]).toFixed(2)}`);
  }
  parts.push(
    `A ${rightCapR.toFixed(2)} ${lastH.toFixed(2)} 0 0 1 ${xs[count - 1].toFixed(2)} ${(cy + lastH).toFixed(2)}`,
  );
  for (let i = count - 2; i >= 0; i--) {
    parts.push(`L ${xs[i].toFixed(2)} ${(cy + halfHeights[i]).toFixed(2)}`);
  }
  parts.push(
    `A ${leftCapR.toFixed(2)} ${firstH.toFixed(2)} 0 0 1 ${xs[0].toFixed(2)} ${(cy - firstH).toFixed(2)}`,
  );
  parts.push("Z");

  return parts.join(" ");
}

/** Boost zone color (100-150%): linear transition from `#f59e0b` to `#fb7185`. */
export function getBoostAccentColor(volume: number): string {
  const t = Math.max(
    0,
    Math.min(
      1,
      (volume - ELASTIC_VOLUME_RANGE.nominal) /
        (ELASTIC_VOLUME_RANGE.max - ELASTIC_VOLUME_RANGE.nominal),
    ),
  );
  const r = Math.round(245 + (251 - 245) * t);
  const g = Math.round(158 + (113 - 158) * t);
  const b = Math.round(11 + (133 - 11) * t);
  return `rgb(${r}, ${g}, ${b})`;
}

/** Synchronously updates SVG DOM attributes for the current animation frame. */
export function paintElasticRibbon(
  targets: ElasticRibbonTargets,
  state: ElasticRibbonState,
  geom: ElasticRibbonGeometry,
  scratch?: ElasticRibbonScratch,
): void {
  const startX = geom.padX;
  const trackW = Math.max(0, geom.viewBoxWidth - geom.padX * 2);
  const nominalRatio = ELASTIC_VOLUME_RANGE.nominal / ELASTIC_VOLUME_RANGE.max;
  const normalMaxW = trackW * nominalRatio;
  const boostStartX = startX + normalMaxW;
  const boostMaxW = trackW - normalMaxW;

  const pathD = buildElasticRibbonPath(state, geom, scratch);
  if (targets.clipPath) {
    targets.clipPath.setAttribute("d", pathD);
  }
  if (targets.shadowPath) {
    targets.shadowPath.setAttribute("d", pathD);
  }

  const clampedFill = clampVolume(state.fillVol);
  if (targets.normalFill) {
    const ratio =
      Math.min(ELASTIC_VOLUME_RANGE.nominal, clampedFill) / ELASTIC_VOLUME_RANGE.nominal;
    targets.normalFill.setAttribute("width", Math.max(0, normalMaxW * ratio).toFixed(2));
  }

  if (targets.boostFill) {
    const boostRatio =
      clampedFill > ELASTIC_VOLUME_RANGE.nominal
        ? (clampedFill - ELASTIC_VOLUME_RANGE.nominal) /
          (ELASTIC_VOLUME_RANGE.max - ELASTIC_VOLUME_RANGE.nominal)
        : 0;
    targets.boostFill.setAttribute("x", boostStartX.toFixed(2));
    targets.boostFill.setAttribute("width", Math.max(0, boostMaxW * boostRatio).toFixed(2));
  }

  if (targets.nominalTick) {
    const cy = geom.viewBoxHeight / 2;
    const amp = Math.max(0, Math.min(1, state.bulgeAmp));
    const bulgeCenterX = resolveBulgeCenterX(state, geom);
    const { leftHalfW, rightHalfW } = resolveBulgeHalfWidths(amp, state.dirBias, geom);
    const halfH = sampleDirectionalHalfHeight(
      boostStartX, bulgeCenterX, leftHalfW, rightHalfW, amp, geom,
    );
    targets.nominalTick.setAttribute("y1", (cy - halfH).toFixed(2));
    targets.nominalTick.setAttribute("y2", (cy + halfH).toFixed(2));
    targets.nominalTick.setAttribute(
      "opacity",
      clampedFill > ELASTIC_VOLUME_RANGE.nominal ? "0.48" : "0.30",
    );
  }
}
