import { dispatchSettingsChanged } from "../theme/events";
import { reportDiagnostic } from "./appLogger";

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

export const DEFAULT_VISUALIZER_CONFIG: VisualizerConfig = {
  enabled: false,
  placement: "above_timeline",
  mode: "waveform",
  theme: "accent",
  height: 22,
};

const VISUALIZER_STORAGE_KEY = "l-mpv-visualizer-settings";

/**
 * Reads audio visualizer configuration from localStorage with default values.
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
 * Saves audio visualizer configuration and notifies UI subscribers.
 */
export function saveVisualizerConfig(config: VisualizerConfig): void {
  try {
    localStorage.setItem(VISUALIZER_STORAGE_KEY, JSON.stringify(config));
    dispatchSettingsChanged();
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
