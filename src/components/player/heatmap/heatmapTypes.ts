/**
 * Types and configuration module for the advanced timeline Activity Heatmap (Waveform / Activity Strip).
 *
 * Provides control over six visual styles,
 * data sources (audio volume, video stream bitrate),
 * color palettes, and geometric positioning in the L-MPV UI.
 */

export type HeatmapStyle = "bars" | "spline" | "blocks" | "area" | "steps" | "dots";

export type HeatmapDataSource = "audio" | "video_bitrate";

export type HeatmapPalette =
  | "theme"
  | "thermal"
  | "cyberpunk"
  | "monochrome"
  | "sunset"
  | "aurora"
  | "ocean"
  | "plasma";

export type HeatmapPlacement = "above_controls" | "above_timeline";

/**
 * Detailed physical interval metrics for the heatmap.
 */
export type HeatmapMetricsData =
  | {
      type: "audio";
      payload: {
        /** Array of root-mean-square loudness values (RMS dBFS) per interval */
        rms_db: number[];
        /** Array of peak loudness values (Peak dBFS) per interval */
        peak_db: number[];
      };
    }
  | {
      type: "video_bitrate";
      payload: {
        /** Array of physical frame bitrate values in kbps per interval */
        bitrate_kbps: number[];
        /** Number of packets/frames in each interval */
        packet_counts: number[];
      };
    };

/**
 * Full dual heatmap data contract from the backend.
 */
export interface HeatmapDataResponse {
  media_path: string;
  stream_mode: string;
  track_idx: number | null;
  external_track_path: string | null;
  duration_sec: number;
  step_duration_sec: number;
  start_time_offset: number;
  /** Normalized bytes 0..255 for fast Canvas rendering */
  visual_bins: number[];
  /** Physical measurements for analytics tooltips */
  metrics: HeatmapMetricsData;
  /** Session request generation ID to guard against races */
  generation_id: number;
}

export interface HeatmapConfig {
  /** Enable / disable heatmap display */
  enabled: boolean;
  /** Data rendering appearance style */
  style: HeatmapStyle;
  /** Source of displayed metrics */
  dataSource: HeatmapDataSource;
  /** Gradient color scheme */
  palette: HeatmapPalette;
  /** Placement in player: floating above the control bar or above the timeline inside the bar */
  placement: HeatmapPlacement;
  /** Strip height in pixels (16..36) */
  height: number;
  /** Strip opacity (0.2..1.0) */
  opacity: number;
}

export const HEATMAP_STORAGE_KEY = "l-mpv-heatmap-config";
export const HEATMAP_CONFIG_CHANGED_EVENT = "l-mpv-heatmap-config-changed";

export const DEFAULT_HEATMAP_CONFIG: HeatmapConfig = {
  enabled: false,
  style: "bars",
  dataSource: "audio",
  palette: "theme",
  placement: "above_controls",
  height: 34,
  opacity: 0.9,
};

/**
 * Reads current heatmap configuration from localStorage with validation and migration.
 */
export const MIN_HEATMAP_HEIGHT = 16;
export const MAX_HEATMAP_HEIGHT = 36;

function pick<T extends string>(value: unknown, options: readonly T[], fallback: T): T {
  return options.includes(value as T) ? value as T : fallback;
}

/** Canonical settings strip retired fields from old presets and disk snapshots. */
export function normalizeHeatmapConfig(value: unknown): HeatmapConfig {
  const data = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const oldHeight = typeof data.height === "number" && Number.isFinite(data.height) ? data.height : DEFAULT_HEATMAP_CONFIG.height;
  const height = data._schemaVersion !== 2 && data._schemaVersion !== 3 && oldHeight === 24
    ? DEFAULT_HEATMAP_CONFIG.height : oldHeight;
  return {
    enabled: typeof data.enabled === "boolean" ? data.enabled : DEFAULT_HEATMAP_CONFIG.enabled,
    style: data.style === "mirrored" ? "steps"
      : pick(data.style, ["bars", "spline", "blocks", "area", "steps", "dots"], DEFAULT_HEATMAP_CONFIG.style),
    dataSource: pick(data.dataSource, ["audio", "video_bitrate"], DEFAULT_HEATMAP_CONFIG.dataSource),
    palette: pick(data.palette, ["theme", "thermal", "cyberpunk", "monochrome", "sunset", "aurora", "ocean", "plasma"], DEFAULT_HEATMAP_CONFIG.palette),
    placement: data.placement === "inside_timeline" ? "above_timeline"
      : pick(data.placement, ["above_controls", "above_timeline"], DEFAULT_HEATMAP_CONFIG.placement),
    height: Math.min(MAX_HEATMAP_HEIGHT, Math.max(MIN_HEATMAP_HEIGHT, height)),
    opacity: typeof data.opacity === "number" && Number.isFinite(data.opacity)
      ? Math.min(1, Math.max(0.2, data.opacity)) : DEFAULT_HEATMAP_CONFIG.opacity,
  };
}

export function getHeatmapConfig(): HeatmapConfig {
  try {
    const raw = localStorage.getItem(HEATMAP_STORAGE_KEY);
    if (raw) return normalizeHeatmapConfig(JSON.parse(raw));
    const legacy = localStorage.getItem("l-mpv-waveform-enabled");
    return { ...DEFAULT_HEATMAP_CONFIG, enabled: legacy === null ? false : legacy === "true" };
  } catch {
    return { ...DEFAULT_HEATMAP_CONFIG };
  }
}

/**
 * Saves updated heatmap configuration and broadcasts change events.
 */
export function saveHeatmapConfig(patch: Partial<HeatmapConfig>): HeatmapConfig {
  try {
    const current = getHeatmapConfig();
    const updated = normalizeHeatmapConfig({ ...current, ...patch, _schemaVersion: 3 });
    localStorage.setItem(
      HEATMAP_STORAGE_KEY,
      JSON.stringify({ ...updated, _schemaVersion: 3 })
    );
    // Backward compatibility with legacy flag
    localStorage.setItem("l-mpv-waveform-enabled", String(updated.enabled));

    // Notify player components (single dedicated event without duplication)
    window.dispatchEvent(new CustomEvent(HEATMAP_CONFIG_CHANGED_EVENT, { detail: updated }));

    return updated;
  } catch (e) {
    console.error("Ошибка сохранения конфигурации тепловой карты:", e);
    return getHeatmapConfig();
  }
}

