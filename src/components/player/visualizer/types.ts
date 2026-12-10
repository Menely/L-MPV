// Settings persistence moved down a layer to break the utils → components
// edge (presets must not pull the player tree). Re-exported for compatibility.
import type { VisualizerMode } from "../../../utils/visualizerConfig";
export type {
  VisualizerMode,
  VisualizerPlacement,
  VisualizerTheme,
  VisualizerConfig,
} from "../../../utils/visualizerConfig";
export {
  DEFAULT_VISUALIZER_CONFIG,
  getVisualizerConfig,
  saveVisualizerConfig,
} from "../../../utils/visualizerConfig";

export interface VisualizerParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  life: number;
  maxLife: number;
  color: string;
}

export interface VisualizerAnimState {
  phase: number;
  currentAmp: number;
  bars: number[];
  peaks: number[];
  peakVels: number[];
  particles: VisualizerParticle[];
}

export interface VisualizerRenderOptions {
  isAudible: boolean;
  isPaused: boolean;
  speed?: number;
}

export const VISUALIZER_BANDS_COUNT = 32;
export const VISUALIZER_BAR_SLOTS = 48;

export const VISUALIZER_MODES: readonly VisualizerMode[] = [
  "waveform",
  "spectrum",
  "bars",
  "matrix",
  "ribbon",
  "particles",
  "circular",
  "blob",
  "strings",
] as const;

/**
 * Creates initial animation buffer state for the audio visualizer.
 */
export function createInitialAnimState(): VisualizerAnimState {
  return {
    phase: 0,
    currentAmp: 0,
    bars: new Array(VISUALIZER_BAR_SLOTS).fill(0),
    peaks: new Array(VISUALIZER_BAR_SLOTS).fill(0),
    peakVels: new Array(VISUALIZER_BAR_SLOTS).fill(0),
    particles: [],
  };
}
