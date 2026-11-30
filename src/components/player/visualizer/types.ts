import { reportDiagnostic } from "../../../utils/appLogger";

export type VisualizerMode =
  | "waveform"
  | "spectrum"
  | "bars"
  | "matrix"
  | "ribbon"
  | "particles"
  | "circular"
  | "blob"
  | "strings";

export type VisualizerPlacement = "above_timeline" | "toolbar" | "inside_timeline" | "off";

export type VisualizerTheme =
  | "accent"
  | "pastel"
  | "neon"
  | "sunset"
  | "aurora"
  | "ocean"
  | "crimson"
  | "mint"
  | "violet"
  | "gold"
  | "fire"
  | "ice"
  | "matrix"
  | "plasma";

export interface VisualizerConfig {
  enabled: boolean;
  placement: VisualizerPlacement;
  mode: VisualizerMode;
  theme: VisualizerTheme;
  height: number;
}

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

export const DEFAULT_VISUALIZER_CONFIG: VisualizerConfig = {
  enabled: false,
  placement: "above_timeline",
  mode: "waveform",
  theme: "accent",
  height: 22,
};

const VISUALIZER_STORAGE_KEY = "l-mpv-visualizer-settings";

/**
 * Чтение конфигурации аудио-визуализатора из localStorage с дефолтными значениями.
 */
export function getVisualizerConfig(): VisualizerConfig {
  try {
    const raw = localStorage.getItem(VISUALIZER_STORAGE_KEY);
    if (raw) return { ...DEFAULT_VISUALIZER_CONFIG, ...JSON.parse(raw) };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    reportDiagnostic(
      "ERROR",
      "audio-visualizer",
      `Ошибка чтения настроек визуализатора: ${msg}`,
      "vis:read-config",
    );
  }
  return DEFAULT_VISUALIZER_CONFIG;
}

/**
 * Сохранение конфигурации аудио-визуализатора и оповещение UI-подписчиков.
 */
export function saveVisualizerConfig(config: VisualizerConfig): void {
  try {
    localStorage.setItem(VISUALIZER_STORAGE_KEY, JSON.stringify(config));
    window.dispatchEvent(new Event("l-mpv-settings-changed"));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    reportDiagnostic(
      "ERROR",
      "audio-visualizer",
      `Ошибка сохранения настроек визуализатора: ${msg}`,
      "vis:save-config",
    );
  }
}

/**
 * Создание начального состояния буферов анимации аудио-визуализатора.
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
