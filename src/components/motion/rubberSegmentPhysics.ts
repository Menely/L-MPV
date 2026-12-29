/**
 * Smooth, DOM-free kinematics adapted from React Bits RubberSegment:
 * 1. Stretch ("dilate") phase: both edges expand across the gap using cubic-bezier(0.23, 1, 0.32, 1),
 *    scaled by `stretch / (100 * sqrt(slotSpan))`, tracking exact analytical velocity.
 * 2. Landing ("handoff") phase at 105ms: leading edge settles on a critically-damped spring
 *    (zero outer overshoot), while trailing edge rides a single continuous underdamped spring
 *    sized so squash overshoot stays around ~3–4.5px with zero pause or sudden end-snap.
 * Supports both horizontal tab bars and vertical side-tab lists.
 */

import type { RailRect } from "./gooeyPhysics";

export interface RubberSegmentConfig {
  /** Stretch factor in percent (React Bits default: 100). */
  stretch: number;
  /** Target trailing-edge squash overshoot in px (default: 3.5). */
  squashPx: number;
  /** Speed multiplier (default: 1). */
  speed: number;
}

export interface RubberSnapshot {
  rect: RailRect;
  settled: boolean;
}

interface EdgeSpring {
  pos: number;
  vel: number;
  target: number;
  omega: number;
  zeta: number;
}

interface EdgeTween {
  from: number;
  to: number;
}

export const DEFAULT_RUBBER_CONFIG: RubberSegmentConfig = {
  stretch: 100,
  squashPx: 3.5,
  speed: 1,
};

const DILATE_SEC = 0.19;
const HANDOFF_SEC = 0.105;
const SPRING_UI_OMEGA = 22;
const MAX_DT_SEC = 0.05;
const SUBSTEP_SEC = 1 / 240;
const MAX_VELOCITY = 2000;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function cubicBezierAxis(p1: number, p2: number, t: number): number {
  const u = 1 - t;
  return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t;
}

function cubicBezierSlope(p1: number, p2: number, t: number): number {
  const u = 1 - t;
  return 3 * u * u * p1 + 6 * u * t * (p2 - p1) + 3 * t * t * (1 - p2);
}

function solveRubberBezierParam(progress: number): number {
  const x = clamp01(progress);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  let guess = x;
  for (let i = 0; i < 6; i += 1) {
    const err = cubicBezierAxis(0.23, 0.32, guess) - x;
    const slope = cubicBezierSlope(0.23, 0.32, guess);
    if (Math.abs(err) < 1e-5 || Math.abs(slope) < 1e-5) break;
    guess = clamp01(guess - err / slope);
  }
  return guess;
}

/** Evaluates React Bits EASE_OUT = cubic-bezier(0.23, 1, 0.32, 1). */
export function easeRubberOut(progress: number): number {
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  return cubicBezierAxis(1, 1, solveRubberBezierParam(progress));
}

/** Analytical derivative of EASE_OUT w.r.t. normalized progress `x ∈ [0..1]`. */
function easeRubberOutSlope(progress: number): number {
  const u = solveRubberBezierParam(progress);
  const dx = cubicBezierSlope(0.23, 0.32, u);
  const dy = cubicBezierSlope(1, 1, u);
  return dx > 1e-4 ? dy / dx : 0;
}

/** Computes damping ratio `zeta` whose classic step overshoot matches `ratio ∈ (0, 1)`. */
function dampingRatioForOvershoot(ratio: number): number {
  const r = clamp(ratio, 0.005, 0.12);
  const ln = -Math.log(r);
  return ln / Math.sqrt(Math.PI * Math.PI + ln * ln);
}

function advanceDampedSpring(edge: EdgeSpring, dt: number): void {
  const steps = Math.max(1, Math.ceil(dt / SUBSTEP_SEC));
  const h = dt / steps;
  const w = edge.omega;
  const c = 2 * edge.zeta * w;
  for (let i = 0; i < steps; i += 1) {
    const disp = edge.pos - edge.target;
    const accel = -w * w * disp - c * edge.vel;
    edge.vel += accel * h;
    edge.pos += edge.vel * h;
  }
}

/** Stateful continuous stretch -> spring-squash controller for one `SelectionRail` marker. */
export class RubberSegmentSimulation {
  private readonly config: RubberSegmentConfig;
  private phase: "idle" | "dilate" | "land" = "idle";
  private isHorizontal = true;
  private dir = 1;
  private startMs = 0;
  private lastNowMs = 0;

  private dilateStart: EdgeTween = { from: 0, to: 0 };
  private dilateEnd: EdgeTween = { from: 0, to: 0 };
  private leadSpring: EdgeSpring = { pos: 0, vel: 0, target: 0, omega: SPRING_UI_OMEGA, zeta: 1 };
  private trailSpring: EdgeSpring = {
    pos: 0,
    vel: 0,
    target: 0,
    omega: SPRING_UI_OMEGA,
    zeta: 0.78,
  };
  private mainStart = 0;
  private mainEnd = 0;
  private mainStartVel = 0;
  private mainEndVel = 0;
  private targetMainStart = 0;
  private targetMainEnd = 0;

  private fromCrossPos = 0;
  private fromCrossSize = 0;
  private fromRadius = 0;
  private toCrossPos = 0;
  private toCrossSize = 0;
  private toRadius = 0;
  private currentRect: RailRect = { x: 0, y: 0, w: 0, h: 0, r: 0 };

  constructor(config: Partial<RubberSegmentConfig> = {}) {
    this.config = { ...DEFAULT_RUBBER_CONFIG, ...config };
  }

  private get dilateSec(): number {
    return DILATE_SEC / Math.max(0.25, this.config.speed);
  }

  private get handoffSec(): number {
    return HANDOFF_SEC / Math.max(0.25, this.config.speed);
  }

  /** Snaps immediately to `rect` and stops any active motion. */
  settle(rect: RailRect, nowMs: number): void {
    this.phase = "idle";
    this.lastNowMs = nowMs;
    this.currentRect = { ...rect };
    this.mainStartVel = 0;
    this.mainEndVel = 0;
  }

  /** Begins a continuous stretch-then-squash transition from `from` to `to`. */
  start(from: RailRect, to: RailRect, slotSpan: number, nowMs: number): void {
    const fCx = from.x + from.w * 0.5;
    const fCy = from.y + from.h * 0.5;
    const tCx = to.x + to.w * 0.5;
    const tCy = to.y + to.h * 0.5;

    this.isHorizontal = Math.abs(tCx - fCx) >= Math.abs(tCy - fCy);
    const aStart = this.isHorizontal ? from.x : from.y;
    const aEnd = this.isHorizontal ? from.x + from.w : from.y + from.h;
    const bStart = this.isHorizontal ? to.x : to.y;
    const bEnd = this.isHorizontal ? to.x + to.w : to.y + to.h;

    this.fromCrossPos = this.isHorizontal ? from.y : from.x;
    this.fromCrossSize = this.isHorizontal ? from.h : from.w;
    this.fromRadius = from.r;
    this.toCrossPos = this.isHorizontal ? to.y : to.x;
    this.toCrossSize = this.isHorizontal ? to.h : to.w;
    this.toRadius = to.r;

    const u = this.config.stretch / (100 * Math.sqrt(Math.max(1, slotSpan)));
    const stretchStart = bStart + (Math.min(aStart, bStart) - bStart) * u;
    const stretchEnd = bEnd + (Math.max(aEnd, bEnd) - bEnd) * u;

    this.dir = Math.sign((bStart + bEnd) * 0.5 - (aStart + aEnd) * 0.5) || 1;
    this.mainStart = aStart;
    this.mainEnd = aEnd;
    this.mainStartVel = 0;
    this.mainEndVel = 0;
    this.targetMainStart = bStart;
    this.targetMainEnd = bEnd;
    this.dilateStart = { from: aStart, to: stretchStart };
    this.dilateEnd = { from: aEnd, to: stretchEnd };
    this.startMs = nowMs;
    this.lastNowMs = nowMs;
    this.phase = "dilate";
    this.currentRect = { ...from };
  }

  private enterLandPhase(): void {
    const leadIsEnd = this.dir > 0;
    const omega = SPRING_UI_OMEGA * Math.max(0.25, this.config.speed);

    this.leadSpring = {
      pos: leadIsEnd ? this.mainEnd : this.mainStart,
      vel: leadIsEnd ? this.mainEndVel : this.mainStartVel,
      target: leadIsEnd ? this.targetMainEnd : this.targetMainStart,
      omega,
      zeta: 1,
    };

    const trailPos = leadIsEnd ? this.mainStart : this.mainEnd;
    const trailTarget = leadIsEnd ? this.targetMainStart : this.targetMainEnd;
    const trailDist = Math.abs(trailTarget - trailPos);
    const squashRatio =
      this.config.squashPx > 0
        ? clamp(this.config.squashPx / Math.max(60, trailDist), 0.012, 0.045)
        : 0;
    const trailZeta = squashRatio > 0 ? dampingRatioForOvershoot(squashRatio) : 1;

    this.trailSpring = {
      pos: trailPos,
      vel: leadIsEnd ? this.mainStartVel : this.mainEndVel,
      target: trailTarget,
      omega,
      zeta: trailZeta,
    };
    this.phase = "land";
  }

  private composeRect(crossT: number): RailRect {
    const crossPos = lerp(this.fromCrossPos, this.toCrossPos, crossT);
    const crossSize = lerp(this.fromCrossSize, this.toCrossSize, crossT);
    const radius = lerp(this.fromRadius, this.toRadius, crossT);
    const mainPos = Math.min(this.mainStart, this.mainEnd);
    const mainSize = Math.max(0, Math.abs(this.mainEnd - this.mainStart));
    return this.isHorizontal
      ? { x: mainPos, y: crossPos, w: mainSize, h: crossSize, r: radius }
      : { x: crossPos, y: mainPos, w: crossSize, h: mainSize, r: radius };
  }

  /** Advances the active rubber transition and returns the marker geometry for this frame. */
  step(nowMs: number, reducedMotion = false): RubberSnapshot {
    if (this.phase === "idle") {
      return { rect: { ...this.currentRect }, settled: true };
    }
    if (reducedMotion) {
      this.mainStart = this.targetMainStart;
      this.mainEnd = this.targetMainEnd;
      this.currentRect = this.composeRect(1);
      this.phase = "idle";
      return { rect: { ...this.currentRect }, settled: true };
    }

    const dt = Math.min(MAX_DT_SEC, Math.max(0, (nowMs - this.lastNowMs) / 1000));
    this.lastNowMs = nowMs;
    const elapsedSec = Math.max(0, (nowMs - this.startMs) / 1000);
    const crossDurationSec = this.handoffSec + 0.3 / Math.max(0.25, this.config.speed);

    if (this.phase === "dilate") {
      const progress = clamp01(elapsedSec / this.dilateSec);
      const eased = easeRubberOut(progress);
      const slope = easeRubberOutSlope(progress) / this.dilateSec;
      this.mainStart = lerp(this.dilateStart.from, this.dilateStart.to, eased);
      this.mainEnd = lerp(this.dilateEnd.from, this.dilateEnd.to, eased);
      this.mainStartVel = clamp(
        (this.dilateStart.to - this.dilateStart.from) * slope,
        -MAX_VELOCITY,
        MAX_VELOCITY,
      );
      this.mainEndVel = clamp(
        (this.dilateEnd.to - this.dilateEnd.from) * slope,
        -MAX_VELOCITY,
        MAX_VELOCITY,
      );
      if (elapsedSec >= this.handoffSec) {
        this.enterLandPhase();
      }
      const crossT = easeRubberOut(clamp01(elapsedSec / crossDurationSec));
      this.currentRect = this.composeRect(crossT);
      return { rect: { ...this.currentRect }, settled: false };
    }

    advanceDampedSpring(this.leadSpring, dt);
    advanceDampedSpring(this.trailSpring, dt);

    const leadIsEnd = this.dir > 0;
    this.mainStart = leadIsEnd ? this.trailSpring.pos : this.leadSpring.pos;
    this.mainEnd = leadIsEnd ? this.leadSpring.pos : this.trailSpring.pos;

    const crossT = easeRubberOut(clamp01(elapsedSec / crossDurationSec));
    this.currentRect = this.composeRect(crossT);

    const settled =
      Math.abs(this.leadSpring.pos - this.leadSpring.target) < 0.08 &&
      Math.abs(this.trailSpring.pos - this.trailSpring.target) < 0.08 &&
      Math.abs(this.leadSpring.vel) < 2 &&
      Math.abs(this.trailSpring.vel) < 2;

    if (settled) {
      this.mainStart = this.targetMainStart;
      this.mainEnd = this.targetMainEnd;
      this.currentRect = this.composeRect(1);
      this.phase = "idle";
      return { rect: { ...this.currentRect }, settled: true };
    }

    return { rect: { ...this.currentRect }, settled: false };
  }
}
