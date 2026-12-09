/**
 * Domain types and tuning constants for the interactive EmptyScreen
 * (Dot Grid mini-logo field + Liquid Ether brand wordmark).
 */

export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface EmptyScreenPalette {
  /** Base mini-logo and hyphen accent color (from `--accent-text`). */
  readonly accent: RgbColor;
  /** Energized highlight color when logos are displaced by cursor or shockwaves. */
  readonly accentHighlight: RgbColor;
  /** Fallback static brand fill color. */
  readonly brandBase: RgbColor;
}

export interface LogoGridNode {
  /** Home X coordinate in CSS pixels. */
  readonly hx: number;
  /** Home Y coordinate in CSS pixels. */
  readonly hy: number;
  /** Grid row index for O(1) neighbor ripple lookup. */
  readonly row: number;
  /** Grid column index for O(1) neighbor ripple lookup. */
  readonly col: number;
  /** Base resting icon size in CSS pixels (larger near center, smaller near edges). */
  readonly baseSize: number;
  /** Current X displacement from home in CSS pixels. */
  ox: number;
  /** Current Y displacement from home in CSS pixels. */
  oy: number;
  /** Current X velocity in CSS pixels per second. */
  vx: number;
  /** Current Y velocity in CSS pixels per second. */
  vy: number;
  /** Normalized excitation level (0..1) controlling active highlight glow and scale lift. */
  energy: number;
}

export interface ShockwaveRing {
  /** Origin X in CSS pixels. */
  readonly x: number;
  /** Origin Y in CSS pixels. */
  readonly y: number;
  /** Maximum travel radius in CSS pixels. */
  readonly maxRadius: number;
  /** Peak impulse multiplier. */
  readonly strength: number;
  /** Current wavefront radius in CSS pixels. */
  radius: number;
}

export interface PointerSample {
  /** Pointer X relative to EmptyScreen in CSS pixels. */
  x: number;
  /** Pointer Y relative to EmptyScreen in CSS pixels. */
  y: number;
  /** Smoothed pointer X velocity in CSS pixels per second. */
  vx: number;
  /** Smoothed pointer Y velocity in CSS pixels per second. */
  vy: number;
  /** Whether the pointer is currently active over the empty video surface. */
  active: boolean;
}

export interface DotGridPhysicsConfig {
  /** Reference smaller window dimension for grid scaling (1280x750 baseline). */
  readonly baseRefDim: number;
  /** Base spacing step between mini-logos in CSS pixels. */
  readonly baseGridStep: number;
  /** Base icon size near the frame center in CSS pixels. */
  readonly baseCenterIcon: number;
  /** Base icon size near the frame edges in CSS pixels. */
  readonly baseEdgeIcon: number;
  /** Base resting opacity of mini-logos. */
  readonly baseOpacity: number;
  /** Base cursor influence radius in CSS pixels (scaled with window scale). */
  readonly proximityRadius: number;
  /** Maximum elastic radial push away from the cursor in CSS pixels. */
  readonly repulsionStrength: number;
  /** Momentum transfer factor from cursor flick velocity into nearby nodes. */
  readonly flickImpulse: number;
  /** Hooke spring stiffness returning each node to its home position. */
  readonly springStiffness: number;
  /** Spring damping coefficient (underdamped for tactile jelly return). */
  readonly springDamping: number;
  /** Elastic coupling stiffness between 4-connected neighbor nodes. */
  readonly neighborCoupling: number;
  /** Outward radial propagation speed of click shockwaves in CSS px/s. */
  readonly shockwaveSpeed: number;
  /** Half-thickness of the shockwave force ring in CSS pixels. */
  readonly shockwaveBandWidth: number;
  /** Radial velocity kick imparted by a click shockwave in CSS px/s. */
  readonly shockwaveImpulse: number;
  /** Exponential decay rate (1/s) for active node glow energy. */
  readonly energyDecayRate: number;
}

export const DEFAULT_DOT_GRID_CONFIG: DotGridPhysicsConfig = {
  baseRefDim: 750,
  baseGridStep: 44,
  baseCenterIcon: 27,
  baseEdgeIcon: 9.5,
  baseOpacity: 0.3,
  proximityRadius: 124,
  repulsionStrength: 6.5,
  flickImpulse: 0.028,
  springStiffness: 205,
  springDamping: 16.5,
  neighborCoupling: 12,
  shockwaveSpeed: 640,
  shockwaveBandWidth: 52,
  shockwaveImpulse: 165,
  energyDecayRate: 3.6,
};
