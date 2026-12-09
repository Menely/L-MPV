import {
  DEFAULT_DOT_GRID_CONFIG,
  type DotGridPhysicsConfig,
  type LogoGridNode,
  type PointerSample,
  type ShockwaveRing,
} from "./emptyScreenTypes";

const MAX_ACTIVE_SHOCKWAVES = 4;
const MAX_FRAME_DT_SECONDS = 1 / 30;
const MAX_SUBSTEP_SECONDS = 1 / 120;
const REST_OFFSET_EPSILON = 0.035;
const REST_VELOCITY_EPSILON = 0.14;
const REST_ENERGY_EPSILON = 0.004;
const REST_POINTER_SPEED_EPSILON = 0.6;

export interface DotGridSimulationState {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly cols: number;
  readonly rows: number;
  readonly nodes: LogoGridNode[];
  /** Maps `(row * cols + col)` to node index in `nodes`, or `-1` if pruned outside vignette. */
  readonly gridLookup: Int32Array;
  readonly shockwaves: ShockwaveRing[];
  settled: boolean;
}

/**
 * Builds the adaptive mini-logo grid matching L-MPV's center-weighted sizing
 * while pruning nodes outside the radial CSS mask to save simulation & draw work.
 */
export function createDotGridSimulation(
  width: number,
  height: number,
  config: DotGridPhysicsConfig = DEFAULT_DOT_GRID_CONFIG,
): DotGridSimulationState {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const scale = Math.max(
    0.65,
    Math.min(1.85, Math.min(safeW, safeH) / config.baseRefDim),
  );
  const gridStep = Math.max(16, Math.round(config.baseGridStep * scale));
  const centerIcon = config.baseCenterIcon * scale;
  const edgeIcon = config.baseEdgeIcon * scale;

  const cols = Math.max(1, Math.ceil((safeW - gridStep / 2) / gridStep));
  const rows = Math.max(1, Math.ceil((safeH - gridStep / 2) / gridStep));
  const gridLookup = new Int32Array(rows * cols).fill(-1);
  const nodes: LogoGridNode[] = [];

  const cx = safeW * 0.5;
  const cy = safeH * 0.43;
  const maskCenterX = safeW * 0.5;
  const maskCenterY = safeH * 0.5;
  const maskRx = Math.max(1, safeW * 0.56);
  const maskRy = Math.max(1, safeH * 0.54);
  const maxDist = Math.hypot(safeW * 0.5, safeH * 0.5) || 1;

  for (let row = 0; row < rows; row++) {
    const gy = gridStep * 0.5 + row * gridStep;
    const normMaskY = (gy - maskCenterY) / maskRy;
    for (let col = 0; col < cols; col++) {
      const gx = gridStep * 0.5 + col * gridStep;
      const normMaskX = (gx - maskCenterX) / maskRx;
      // CSS radial-gradient becomes fully transparent at 94% of (56% x 54%) ellipse.
      if (Math.hypot(normMaskX, normMaskY) > 0.96) {
        continue;
      }

      const d = Math.min(1, Math.hypot(gx - cx, gy - cy) / maxDist);
      const baseSize = centerIcon - (centerIcon - edgeIcon) * Math.pow(d, 1.08);

      gridLookup[row * cols + col] = nodes.length;
      nodes.push({
        hx: gx,
        hy: gy,
        row,
        col,
        baseSize,
        ox: 0,
        oy: 0,
        vx: 0,
        vy: 0,
        energy: 0,
      });
    }
  }

  return {
    width: safeW,
    height: safeH,
    scale,
    cols,
    rows,
    nodes,
    gridLookup,
    shockwaves: [],
    settled: true,
  };
}

/** Triggers a radial click shockwave expanding from `(x, y)`. */
export function spawnDotGridShockwave(
  state: DotGridSimulationState,
  x: number,
  y: number,
  strength = 1,
): void {
  if (state.shockwaves.length >= MAX_ACTIVE_SHOCKWAVES) {
    state.shockwaves.shift();
  }
  const maxRadius = Math.min(
    Math.hypot(state.width, state.height) * 0.65,
    540 * state.scale,
  );
  state.shockwaves.push({
    x,
    y,
    maxRadius,
    strength: Math.max(0.25, Math.min(2, strength)),
    radius: 0,
  });
  state.settled = false;
}

/** Immediately snaps all nodes and waves to their zero-motion resting state. */
export function resetDotGridToRest(state: DotGridSimulationState): void {
  state.shockwaves.length = 0;
  for (let i = 0; i < state.nodes.length; i++) {
    const node = state.nodes[i];
    node.ox = 0;
    node.oy = 0;
    node.vx = 0;
    node.vy = 0;
    node.energy = 0;
  }
  state.settled = true;
}

/** Advances shockwaves and removes expired rings in place without array allocations. */
function stepShockwaves(
  shockwaves: ShockwaveRing[],
  dt: number,
  speed: number,
): void {
  let writeIdx = 0;
  for (let i = 0; i < shockwaves.length; i++) {
    const wave = shockwaves[i];
    wave.radius += speed * dt;
    if (wave.radius <= wave.maxRadius) {
      shockwaves[writeIdx++] = wave;
    }
  }
  shockwaves.length = writeIdx;
}

/**
 * Advances the spring-mesh simulation by `dtSeconds` using clamped substeps
 * so behavior is frame-rate independent across 60/120/144/240 Hz displays.
 *
 * Returns `true` while motion is active, or `false` once equilibrium is reached
 * so the caller can stop `requestAnimationFrame` at 0% idle CPU load.
 */
export function stepDotGridSimulation(
  state: DotGridSimulationState,
  pointer: PointerSample,
  dtSeconds: number,
  config: DotGridPhysicsConfig = DEFAULT_DOT_GRID_CONFIG,
): boolean {
  if (dtSeconds <= 0 || !Number.isFinite(dtSeconds)) {
    return !state.settled;
  }

  const clampedDt = Math.min(dtSeconds, MAX_FRAME_DT_SECONDS);
  const substeps = Math.max(1, Math.ceil(clampedDt / MAX_SUBSTEP_SECONDS));
  const h = clampedDt / substeps;

  const proximity = config.proximityRadius * state.scale;
  const repulsion = config.repulsionStrength * state.scale;
  const shockBand = config.shockwaveBandWidth * state.scale;
  const shockSpeed = config.shockwaveSpeed * state.scale;
  const shockKick = config.shockwaveImpulse * state.scale;
  const kSpring = config.springStiffness;
  const cDamp = config.springDamping;
  const kNeighbor = config.neighborCoupling;
  const energyKeep = Math.exp(-config.energyDecayRate * h);

  const { nodes, gridLookup, cols, rows, shockwaves } = state;

  for (let step = 0; step < substeps; step++) {
    stepShockwaves(shockwaves, h, shockSpeed);

    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      let fx = -kSpring * node.ox - cDamp * node.vx;
      let fy = -kSpring * node.oy - cDamp * node.vy;

      // 4-neighbor elastic mesh coupling for connected ripple propagation
      const baseSlot = node.row * cols + node.col;
      if (node.col > 0) {
        const leftIdx = gridLookup[baseSlot - 1];
        if (leftIdx >= 0) {
          fx += kNeighbor * (nodes[leftIdx].ox - node.ox);
          fy += kNeighbor * (nodes[leftIdx].oy - node.oy);
        }
      }
      if (node.col + 1 < cols) {
        const rightIdx = gridLookup[baseSlot + 1];
        if (rightIdx >= 0) {
          fx += kNeighbor * (nodes[rightIdx].ox - node.ox);
          fy += kNeighbor * (nodes[rightIdx].oy - node.oy);
        }
      }
      if (node.row > 0) {
        const upIdx = gridLookup[baseSlot - cols];
        if (upIdx >= 0) {
          fx += kNeighbor * (nodes[upIdx].ox - node.ox);
          fy += kNeighbor * (nodes[upIdx].oy - node.oy);
        }
      }
      if (node.row + 1 < rows) {
        const downIdx = gridLookup[baseSlot + cols];
        if (downIdx >= 0) {
          fx += kNeighbor * (nodes[downIdx].ox - node.ox);
          fy += kNeighbor * (nodes[downIdx].oy - node.oy);
        }
      }

      let targetFloorEnergy = 0;

      // Cursor proximity repulsion + kinetic flick transfer
      if (pointer.active) {
        const dx = node.hx - pointer.x;
        const dy = node.hy - pointer.y;
        if (Math.abs(dx) < proximity && Math.abs(dy) < proximity) {
          const dist = Math.hypot(dx, dy);
          if (dist < proximity) {
            const t = 1 - dist / proximity;
            const weight = t * t;
            const invDist = dist > 0.001 ? 1 / dist : 0;
            const pushForce = repulsion * kSpring * weight;
            fx += dx * invDist * pushForce + pointer.vx * config.flickImpulse * kSpring * weight;
            fy += dy * invDist * pushForce + pointer.vy * config.flickImpulse * kSpring * weight;
            targetFloorEnergy = weight * 0.72;
            const speedBoost = Math.min(0.28, Math.hypot(pointer.vx, pointer.vy) * 0.00035 * weight);
            if (targetFloorEnergy + speedBoost > node.energy) {
              node.energy = Math.min(1, targetFloorEnergy + speedBoost);
            }
          }
        }
      }

      // Expanding click shockwave rings
      for (let w = 0; w < shockwaves.length; w++) {
        const wave = shockwaves[w];
        const dx = node.hx - wave.x;
        const dy = node.hy - wave.y;
        const maxCheck = wave.radius + shockBand;
        if (Math.abs(dx) > maxCheck || Math.abs(dy) > maxCheck) {
          continue;
        }
        const dist = Math.hypot(dx, dy);
        const bandDelta = Math.abs(dist - wave.radius);
        if (bandDelta < shockBand) {
          const lifeFade = 1 - wave.radius / wave.maxRadius;
          const ringProfile = 0.5 + 0.5 * Math.cos((bandDelta / shockBand) * Math.PI);
          const impulse = shockKick * wave.strength * lifeFade * ringProfile;
          const invDist = dist > 0.001 ? 1 / dist : 0;
          node.vx += dx * invDist * impulse * h * 8;
          node.vy += dy * invDist * impulse * h * 8;
          const flash = Math.min(1, ringProfile * lifeFade * 1.15 * wave.strength);
          if (flash > node.energy) {
            node.energy = flash;
          }
        }
      }

      node.vx += fx * h;
      node.vy += fy * h;
      node.ox += node.vx * h;
      node.oy += node.vy * h;

      const decayed = node.energy * energyKeep;
      node.energy = decayed > targetFloorEnergy ? decayed : targetFloorEnergy;
    }
  }

  // Decay pointer velocity slightly per frame so parked cursors reach equilibrium
  pointer.vx *= Math.exp(-14 * clampedDt);
  pointer.vy *= Math.exp(-14 * clampedDt);

  const pointerMoving =
    pointer.active &&
    Math.hypot(pointer.vx, pointer.vy) > REST_POINTER_SPEED_EPSILON;
  if (pointerMoving || shockwaves.length > 0) {
    state.settled = false;
    return true;
  }

  let allAtEquilibrium = true;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const speed = Math.abs(node.vx) + Math.abs(node.vy);
    if (speed > REST_VELOCITY_EPSILON) {
      allAtEquilibrium = false;
      break;
    }
    if (!pointer.active) {
      if (
        Math.abs(node.ox) + Math.abs(node.oy) > REST_OFFSET_EPSILON ||
        node.energy > REST_ENERGY_EPSILON
      ) {
        allAtEquilibrium = false;
        break;
      }
    } else {
      // With a stationary cursor inside the area, ensure energy has finished decaying to floor
      const dx = node.hx - pointer.x;
      const dy = node.hy - pointer.y;
      const dist = Math.hypot(dx, dy);
      const t = dist < proximity ? 1 - dist / proximity : 0;
      const floorEnergy = t * t * 0.72;
      if (Math.abs(node.energy - floorEnergy) > REST_ENERGY_EPSILON) {
        allAtEquilibrium = false;
        break;
      }
    }
  }

  if (allAtEquilibrium) {
    if (!pointer.active) {
      resetDotGridToRest(state);
    } else {
      for (let i = 0; i < nodes.length; i++) {
        nodes[i].vx = 0;
        nodes[i].vy = 0;
      }
      state.settled = true;
    }
    return false;
  }

  state.settled = false;
  return true;
}
