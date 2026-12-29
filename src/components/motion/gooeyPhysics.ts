/**
 * Faithful, DOM-free port of React Bits GooeyNav's liquid metaball physics engine.
 * Models mass-conserving drop emission along cubic Bezier arcs, velocity-stretched
 * capsule tails, mid-flight retargeting, and a 240Hz-substepped damped harmonic spring
 * on each pill so arriving drops visibly inflate and wobble the destination pill.
 */

export interface RailRect {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
}

export interface GooeyPhysicsConfig {
  animationTimeMs: number;
  particleCount: number;
  timeVarianceMs: number;
  maxSpread: number;
  gooeyness: number;
  wobble: number;
}

export interface GooeyBlobBox {
  cx: number;
  cy: number;
  hw: number;
  hh: number;
  r: number;
}

export interface GooeyDropRender {
  x: number;
  y: number;
  r: number;
  tx: number;
  ty: number;
}

export interface GooeyRenderSnapshot {
  boxes: GooeyBlobBox[];
  drops: GooeyDropRender[];
  smooth: number;
  settled: boolean;
}

interface PillState {
  rect: RailRect;
  mass: number;
  scale: number;
  velocity: number;
  outgoing: number;
}

interface DropState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  mass: number;
  size: number;
  given: number;
  sourceId: string;
  targetId: string;
  leaveMs: number;
  startMs: number;
  durationSec: number;
  path: [number, number, number, number, number, number, number, number];
  emerged: number;
  absorbed: number;
  state: "waiting" | "flying" | "absorbing";
}

export const GOOEY_MAX_DROPS = 32;
export const GOOEY_MAX_PILLS = 4;
export const GOOEY_MARGIN = 72;

export const DEFAULT_GOOEY_CONFIG: GooeyPhysicsConfig = {
  animationTimeMs: 462,
  particleCount: 15,
  timeVarianceMs: 209,
  maxSpread: 56,
  gooeyness: 0.5,
  wobble: 0.5,
};

const EMERGE_TIME_SEC = 0.0715;
const ABSORB_TIME_SEC = 0.0935;
const SPRING_OMEGA = 28.2;
const MAX_DT_SEC = 0.05;
const SUBSTEP_SEC = 1 / 240;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function travelEase(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function cubicBezier(a: number, b: number, c: number, d: number, t: number): number {
  const u = 1 - t;
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
}

/** Euclidean center-to-center distance between two tab rectangles. */
export function getRailTravelDistance(from: RailRect, to: RailRect): number {
  const fx = from.x + from.w * 0.5;
  const fy = from.y + from.h * 0.5;
  const tx = to.x + to.w * 0.5;
  const ty = to.y + to.h * 0.5;
  return Math.hypot(tx - fx, ty - fy);
}

/** Parses `#rgb`, `#rrggbb`, `rgb()`, or `rgba()` into normalized `[r, g, b, a]` channels. */
export function parseCssColorToRgba(value: string): [number, number, number, number] {
  const trimmed = value.trim();
  const hexMatch = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
  if (hexMatch) {
    const raw =
      hexMatch[1].length === 3
        ? hexMatch[1].replace(/./g, (digit) => digit + digit)
        : hexMatch[1];
    return [
      parseInt(raw.slice(0, 2), 16) / 255,
      parseInt(raw.slice(2, 4), 16) / 255,
      parseInt(raw.slice(4, 6), 16) / 255,
      1,
    ];
  }
  const rgbaMatch = /rgba?\(([^)]+)\)/i.exec(trimmed);
  if (rgbaMatch) {
    const parts = rgbaMatch[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
      const alpha = parts.length >= 4 && Number.isFinite(parts[3]) ? clamp01(parts[3]) : 1;
      return [
        clamp01(parts[0] / 255),
        clamp01(parts[1] / 255),
        clamp01(parts[2] / 255),
        alpha,
      ];
    }
  }
  return [0.77, 0.71, 0.99, 1];
}

function writeShapedPill(rect: RailRect, amount: number, out: GooeyBlobBox): boolean {
  if (amount <= 0.002) return false;
  const safeAmount = Math.max(0, amount);
  const h = rect.h * Math.min(1.08, 0.42 + 0.58 * Math.sqrt(safeAmount));
  const w = Math.max(h, rect.w * Math.pow(safeAmount, 0.75));
  const hw = w * 0.5;
  const hh = h * 0.5;
  const fullPillR = Math.min(hw, hh);
  // Match button border-radius at rest and round smoothly into liquid beads while shrinking.
  const roundnessMix = clamp01(1 - safeAmount);
  out.cx = rect.x + rect.w * 0.5;
  out.cy = rect.y + rect.h * 0.5;
  out.hw = hw;
  out.hh = hh;
  out.r = Math.min(fullPillR, rect.r + (fullPillR - rect.r) * roundnessMix);
  return true;
}

/** Stateful simulation backing one active GooeyNav transition. */
export class GooeySimulation {
  private readonly pills = new Map<string, PillState>();
  private readonly drops: DropState[] = [];
  private readonly boxBuffer: GooeyBlobBox[] = [];
  private readonly boxPool: GooeyBlobBox[] = [];
  private readonly dropBuffer: GooeyDropRender[] = [];
  private readonly dropPool: GooeyDropRender[] = [];
  private readonly snapshotOut: GooeyRenderSnapshot;
  private readonly config: GooeyPhysicsConfig;
  private readonly random: () => number;
  private targetId = "";
  private lastNowMs = 0;

  constructor(
    config: Partial<GooeyPhysicsConfig> = {},
    random: () => number = Math.random,
  ) {
    this.config = { ...DEFAULT_GOOEY_CONFIG, ...config };
    this.random = random;
    this.snapshotOut = {
      boxes: this.boxBuffer,
      drops: this.dropBuffer,
      smooth: 0,
      settled: true,
    };
  }

  private getOrCreatePill(id: string, rect: RailRect): PillState {
    const existing = this.pills.get(id);
    if (existing) {
      existing.rect = rect;
      return existing;
    }
    const created: PillState = {
      rect,
      mass: 0,
      scale: 0,
      velocity: 0,
      outgoing: 0,
    };
    this.pills.set(id, created);
    return created;
  }

  private getSpreadForHeight(height: number): number {
    return Math.min(this.config.maxSpread, Math.max(28, height * 1.55));
  }

  private planDrop(
    drop: DropState,
    targetId: string,
    targetRect: RailRect,
    nowMs: number,
    fresh: boolean,
  ): void {
    const reach = this.getSpreadForHeight(targetRect.h);
    const ex = targetRect.x + targetRect.w * 0.5 + (this.random() - 0.5) * targetRect.w * 0.45;
    const ey = targetRect.y + targetRect.h * 0.5 + (this.random() - 0.5) * targetRect.h * 0.2;
    const baseSec = Math.max(0.11, this.config.animationTimeMs / 1000);
    const varianceSec = (this.random() - 0.5) * (Math.max(0, this.config.timeVarianceMs) / 1000);
    const durationSec = Math.max(0.11, baseSec * (0.62 + this.random() * 0.32) + varianceSec * 0.6);
    const outAngle = this.random() * Math.PI * 2;
    const intoAngle = this.random() * Math.PI * 2;
    const burst = reach * (0.7 + this.random() * 0.6);
    const swing = reach * (0.55 + this.random() * 0.55);
    const carry = Math.min(durationSec / 3, 0.12);

    drop.targetId = targetId;
    drop.startMs = nowMs;
    drop.durationSec = durationSec;
    drop.path = [
      drop.x,
      drop.y,
      fresh ? drop.x + Math.cos(outAngle) * burst * 1.6 : drop.x + drop.vx * carry,
      fresh ? drop.y + Math.sin(outAngle) * burst * 1.6 : drop.y + drop.vy * carry,
      ex + Math.cos(intoAngle) * swing * 1.5,
      ey + Math.sin(intoAngle) * swing * 1.5,
      ex,
      ey,
    ];
  }

  private emitDrops(fromId: string, toId: string, nowMs: number): void {
    const source = this.pills.get(fromId);
    const target = this.pills.get(toId);
    if (!source || !target) return;

    const available = source.mass - source.outgoing;
    if (available <= 0.002) return;

    const room = GOOEY_MAX_DROPS - this.drops.length;
    const count = Math.min(
      room,
      Math.max(1, Math.round(Math.max(1, this.config.particleCount) * available)),
    );
    if (count <= 0) return;

    const windowMs = Math.max(0.11, this.config.animationTimeMs / 1000) * 0.16 * 1000;
    const massPerDrop = available / count;

    for (let i = 0; i < count; i += 1) {
      source.outgoing += massPerDrop;
      this.drops.push({
        x: source.rect.x + source.rect.w * 0.5 + (this.random() - 0.5) * source.rect.w * 0.6,
        y: source.rect.y + source.rect.h * 0.5 + (this.random() - 0.5) * source.rect.h * 0.3,
        vx: 0,
        vy: 0,
        mass: massPerDrop,
        size: 0.8 + this.random() * 0.4,
        given: 0,
        sourceId: fromId,
        targetId: toId,
        leaveMs: nowMs + this.random() * windowMs,
        startMs: nowMs,
        durationSec: 0.5,
        path: [0, 0, 0, 0, 0, 0, 0, 0],
        emerged: 0,
        absorbed: 0,
        state: "waiting",
      });
    }
  }

  /** Resets cleanly onto a single settled pill without emitting drops. */
  settle(id: string, rect: RailRect, nowMs: number): void {
    this.pills.clear();
    this.drops.length = 0;
    this.targetId = id;
    this.lastNowMs = nowMs;
    const pill = this.getOrCreatePill(id, rect);
    pill.mass = 1;
    pill.scale = 1;
    pill.velocity = 0;
    pill.outgoing = 0;
  }

  /** Starts a new liquid transition from `fromRect` or redirects all in-flight drops to `toRect`. */
  transitionTo(
    fromId: string,
    fromRect: RailRect,
    toId: string,
    toRect: RailRect,
    nowMs: number,
  ): void {
    if (this.pills.size === 0) {
      this.settle(fromId, fromRect, nowMs);
    } else if (!this.pills.has(fromId) && this.targetId === "") {
      this.settle(fromId, fromRect, nowMs);
    }

    this.targetId = toId;
    this.lastNowMs = nowMs;
    this.getOrCreatePill(toId, toRect);

    for (let i = 0; i < this.drops.length; i += 1) {
      const drop = this.drops[i];
      drop.targetId = toId;
      if (drop.state === "flying") {
        this.planDrop(drop, toId, toRect, nowMs, false);
      } else if (drop.state === "absorbing") {
        drop.state = "flying";
        drop.mass *= 1 - drop.absorbed;
        drop.absorbed = 0;
        this.planDrop(drop, toId, toRect, nowMs, false);
      }
    }

    for (const id of this.pills.keys()) {
      if (id !== toId) {
        this.emitDrops(id, toId, nowMs);
      }
    }
  }

  /** Advances drop emission, cubic Bezier flight, mass absorption, and spring wobble. */
  step(nowMs: number, reducedMotion = false): GooeyRenderSnapshot {
    const dt = Math.min(MAX_DT_SEC, Math.max(0, (nowMs - this.lastNowMs) / 1000));
    this.lastNowMs = nowMs;

    if (reducedMotion) {
      const target = this.pills.get(this.targetId);
      if (target) {
        this.settle(this.targetId, target.rect, nowMs);
      }
      return this.snapshot();
    }

    for (let i = this.drops.length - 1; i >= 0; i -= 1) {
      const drop = this.drops[i];
      const target = this.pills.get(drop.targetId);
      if (!target) {
        this.drops.splice(i, 1);
        continue;
      }

      if (drop.state === "waiting") {
        if (nowMs < drop.leaveMs) continue;
        drop.state = "flying";
        this.planDrop(drop, drop.targetId, target.rect, nowMs, true);
      }

      if (drop.state === "flying") {
        drop.emerged = Math.min(1, drop.emerged + dt / EMERGE_TIME_SEC);
        const source = this.pills.get(drop.sourceId);
        if (source && drop.given < drop.mass) {
          const share = Math.min(drop.mass * (dt / EMERGE_TIME_SEC), drop.mass - drop.given);
          source.mass = Math.max(0, source.mass - share);
          source.outgoing = Math.max(0, source.outgoing - share);
          drop.given += share;
        }
        const t = clamp01((nowMs - drop.startMs) / 1000 / drop.durationSec);
        const eased = travelEase(t);
        const [x0, y0, x1, y1, x2, y2, x3, y3] = drop.path;
        const x = cubicBezier(x0, x1, x2, x3, eased);
        const y = cubicBezier(y0, y1, y2, y3, eased);
        if (dt > 0) {
          drop.vx = (x - drop.x) / dt;
          drop.vy = (y - drop.y) / dt;
        }
        drop.x = x;
        drop.y = y;
        if (t >= 1) drop.state = "absorbing";
      }

      if (drop.state === "absorbing") {
        const share = Math.min(1 - drop.absorbed, dt / ABSORB_TIME_SEC);
        drop.absorbed += share;
        drop.vx *= 0.8;
        drop.vy *= 0.8;
        target.mass = Math.min(1, target.mass + drop.mass * share);
        if (drop.absorbed >= 1) {
          this.drops.splice(i, 1);
        }
      }
    }

    const zeta = 1 - 0.72 * clamp01(this.config.wobble);
    const steps = Math.max(1, Math.ceil(dt / SUBSTEP_SEC));
    const h = dt / steps;

    for (const [id, state] of this.pills) {
      for (let n = 0; n < steps; n += 1) {
        const accel =
          SPRING_OMEGA * SPRING_OMEGA * (state.mass - state.scale) -
          2 * zeta * SPRING_OMEGA * state.velocity;
        state.velocity += accel * h;
        state.scale += state.velocity * h;
      }
      if (
        id !== this.targetId &&
        state.mass <= 0.002 &&
        state.outgoing <= 0.002 &&
        Math.abs(state.scale) < 0.004
      ) {
        this.pills.delete(id);
      }
    }

    const snap = this.snapshot();
    if (snap.settled) {
      const host = this.pills.get(this.targetId);
      if (host) {
        host.mass = 1;
        host.scale = 1;
        host.velocity = 0;
      }
    }
    return snap;
  }

  /** Produces render-ready pill boxes and velocity-stretched capsule drops using reusable buffers. */
  snapshot(): GooeyRenderSnapshot {
    const targetPill = this.pills.get(this.targetId);
    const refHeight = targetPill?.rect.h ?? 36;
    const smooth = refHeight * (0.18 + 0.5 * clamp01(this.config.gooeyness));

    let boxCount = 0;
    for (const state of this.pills.values()) {
      let slot = this.boxPool[boxCount];
      if (!slot) {
        slot = { cx: 0, cy: 0, hw: 0, hh: 0, r: 0 };
        this.boxPool[boxCount] = slot;
      }
      if (writeShapedPill(state.rect, state.scale, slot)) {
        this.boxBuffer[boxCount] = slot;
        boxCount += 1;
      }
    }
    this.boxBuffer.length = boxCount;

    let dropCount = 0;
    for (let i = 0; i < this.drops.length; i += 1) {
      const drop = this.drops[i];
      if (drop.state === "waiting") continue;
      const radius = 0.26 * refHeight * drop.size * Math.min(drop.emerged, 1 - drop.absorbed);
      if (radius <= 0.05) continue;
      const speed = Math.hypot(drop.vx, drop.vy);
      const length = Math.min(radius * 1.1, speed * 0.018);
      let slot = this.dropPool[dropCount];
      if (!slot) {
        slot = { x: 0, y: 0, r: 0, tx: 0, ty: 0 };
        this.dropPool[dropCount] = slot;
      }
      slot.x = drop.x;
      slot.y = drop.y;
      slot.r = radius;
      slot.tx = speed > 0.01 ? (drop.vx / speed) * length : 0;
      slot.ty = speed > 0.01 ? (drop.vy / speed) * length : 0;
      this.dropBuffer[dropCount] = slot;
      dropCount += 1;
    }
    this.dropBuffer.length = dropCount;

    const settled =
      this.drops.length === 0 &&
      this.pills.size === 1 &&
      targetPill !== undefined &&
      Math.abs(targetPill.mass - targetPill.scale) < 0.0008 &&
      Math.abs(targetPill.velocity) < 0.004;

    this.snapshotOut.smooth = smooth;
    this.snapshotOut.settled = settled;
    return this.snapshotOut;
  }
}
