/**
 * Frame-rate-independent velocity and inertia physics for the live SeekIndicator ruler.
 *
 * Mirrors the directional motion language of the elastic volume indicator:
 * rapid repeated seeks build momentum, stretching a longer trailing wake behind
 * the sweeping needle and swelling nearby ruler ticks vertically before settling
 * cleanly back to rest.
 */

export const SEEK_RULER_GEOMETRY = {
  viewBoxWidth: 108,
  viewBoxHeight: 22,
  padX: 6,
  tickCount: 15,
  tickWidth: 2,
  majorHalfH: 5,
  minorHalfH: 2.6,
  maxExtraHalfH: 4.4,
  needleBaseHalfH: 6.5,
  needleMaxExtraHalfH: 3.5,
  baseTailSpanPx: 22,
  extraTailSpanPx: 30,
  frontSpanPx: 10,
} as const;

export const SEEK_RULER_PHYSICS = {
  /** Base exponential sweep time constant (seconds). */
  baseSweepTauSec: 0.085,
  /** Speedup multiplier at full burst momentum. */
  momentumSpeedBoost: 0.7,
  /** Momentum injected per repeated seek tap. */
  tapMomentumBoost: 0.42,
  /** Time constant for relaxing momentum back toward zero. */
  momentumDecayTauSec: 0.36,
  /** Time constant for relaxing the energy/swell envelope. */
  energyAttackTauSec: 0.025,
  energyReleaseTauSec: 0.14,
  /** Fixed max integration substep (seconds) for Hz independence. */
  maxSubstepSec: 0.004,
  /** Cap frame delta after tab switches / pauses. */
  maxFrameDtSec: 0.05,
} as const;

export interface SeekRulerState {
  /** Needle progress along the ruler track (`0..1`). */
  progress: number;
  /** Instantaneous needle speed in track-widths per second. */
  velocity: number;
  /** Accumulated tap momentum (`0..1`) from rapid repeated seeks. */
  momentum: number;
  /** Smoothed wake/swell energy (`0..1`) controlling tick height and trail opacity. */
  energy: number;
}

export function createSeekRulerState(): SeekRulerState {
  return {
    progress: 0,
    velocity: 0,
    momentum: 0,
    energy: 0,
  };
}

/**
 * Injects a kinetic impulse for a seek event.
 * Rapid repeated taps in the same direction stack momentum and launch a fresh
 * sweep from near the start edge so each keypress reads immediately.
 */
export function triggerSeekRulerImpulse(
  state: SeekRulerState,
  isRepeatedSameDirection: boolean,
  motionAllowed: boolean,
): void {
  if (!motionAllowed) {
    state.progress = 1;
    state.velocity = 0;
    state.momentum = 0;
    state.energy = 0;
    return;
  }

  if (isRepeatedSameDirection) {
    state.momentum = Math.min(1, state.momentum + SEEK_RULER_PHYSICS.tapMomentumBoost);
    state.progress = Math.min(0.14, Math.max(0.04, state.progress * 0.12));
    state.energy = Math.max(state.energy, Math.min(1, 0.55 + state.momentum * 0.45));
  } else {
    state.momentum = SEEK_RULER_PHYSICS.tapMomentumBoost;
    state.progress = 0;
    state.energy = 0.52;
  }
  state.velocity = 3.2 + state.momentum * 2.8;
}

/**
 * Advances the ruler physics by `dtMs` milliseconds with fixed substeps so
 * 60 / 120 / 144 / 240 Hz displays produce consistent curves.
 * Returns `true` when the animation has fully settled.
 */
export function stepSeekRuler(
  state: SeekRulerState,
  dtMs: number,
  motionAllowed: boolean,
): boolean {
  if (!motionAllowed) {
    state.progress = 1;
    state.velocity = 0;
    state.momentum = 0;
    state.energy = 0;
    return true;
  }

  const rawDtSec = Number.isFinite(dtMs) && dtMs > 0 ? dtMs / 1000 : 1 / 60;
  const totalDtSec = Math.min(SEEK_RULER_PHYSICS.maxFrameDtSec, rawDtSec);
  const steps = Math.max(1, Math.ceil(totalDtSec / SEEK_RULER_PHYSICS.maxSubstepSec));
  const dt = totalDtSec / steps;

  const {
    baseSweepTauSec,
    momentumSpeedBoost,
    momentumDecayTauSec,
    energyAttackTauSec,
    energyReleaseTauSec,
  } = SEEK_RULER_PHYSICS;

  const momentumDecay = Math.exp(-dt / momentumDecayTauSec);
  const attackAlpha = 1 - Math.exp(-dt / energyAttackTauSec);
  const releaseAlpha = 1 - Math.exp(-dt / energyReleaseTauSec);

  for (let i = 0; i < steps; i++) {
    state.momentum *= momentumDecay;

    const effTau = baseSweepTauSec / (1 + state.momentum * momentumSpeedBoost);
    const sweepAlpha = 1 - Math.exp(-dt / effTau);
    const prev = state.progress;
    const next = prev + (1 - prev) * sweepAlpha;
    state.progress = next;
    state.velocity = Math.max(0, (next - prev) / dt);

    const speedEnergy = Math.min(1, state.velocity / 5.5);
    const targetEnergy = Math.min(1, Math.max(speedEnergy * 0.92, state.momentum * 0.78));
    const alpha = targetEnergy > state.energy ? attackAlpha : releaseAlpha;
    state.energy += (targetEnergy - state.energy) * alpha;
  }

  const settled =
    1 - state.progress < 0.004 &&
    state.energy < 0.015 &&
    state.momentum < 0.02;

  if (settled) {
    state.progress = 1;
    state.velocity = 0;
    state.momentum = 0;
    state.energy = 0;
  }

  return settled;
}

/** Returns the active trailing wake length in SVG units for the given `momentum`. */
export function getSeekTailSpan(momentum: number): number {
  return (
    SEEK_RULER_GEOMETRY.baseTailSpanPx +
    SEEK_RULER_GEOMETRY.extraTailSpanPx * Math.max(0, Math.min(1, momentum))
  );
}

/**
 * Evaluates the directional swell/glow weight `[0..1]` for a tick at `tickX`
 * relative to the needle at `needleX`.
 * The wake stretches longer behind the needle (`tickX < needleX`) and tapers
 * sharply ahead (`tickX > needleX`), matching the volume indicator's tail feel.
 */
export function evaluateTickWake(
  tickX: number,
  needleX: number,
  energy: number,
  momentum: number,
): number {
  const clampedEnergy = Math.max(0, Math.min(1, energy));
  if (clampedEnergy <= 0.005) return 0;

  const delta = tickX - needleX;
  const tailSpan = getSeekTailSpan(momentum);
  const frontSpan = SEEK_RULER_GEOMETRY.frontSpanPx;

  if (delta < 0) {
    const u = Math.min(1, -delta / tailSpan);
    return Math.pow(1 - u, 1.55) * clampedEnergy;
  }
  const u = Math.min(1, delta / frontSpan);
  return Math.pow(1 - u, 2.2) * clampedEnergy * 0.82;
}

/** Computes horizontal X coordinate for tick `index` (`0..tickCount - 1`). */
export function getSeekTickX(index: number): number {
  const { padX, viewBoxWidth, tickCount } = SEEK_RULER_GEOMETRY;
  const span = viewBoxWidth - padX * 2;
  if (tickCount <= 1) return padX + span / 2;
  return padX + (span * index) / (tickCount - 1);
}

/** Computes needle X coordinate for the given `progress` (`0..1`). */
export function getSeekNeedleX(progress: number): number {
  const { padX, viewBoxWidth } = SEEK_RULER_GEOMETRY;
  const clamped = Math.max(0, Math.min(1, progress));
  return padX + (viewBoxWidth - padX * 2) * clamped;
}
