/**
 * Types and configuration module for the advanced timeline Activity Heatmap (Waveform / Activity Strip).
 *
 * Provides control over six visual styles,
 * data sources (audio volume, video stream bitrate),
 * color palettes, and geometric positioning in the L-MPV UI.
 */

// Settings persistence moved down a layer to break the utils → components
// edge (theme sync must not pull the player tree). Re-exported for compatibility.
export type {
  HeatmapStyle,
  HeatmapDataSource,
  HeatmapPalette,
  HeatmapPlacement,
  HeatmapConfig,
} from "../../../utils/heatmapConfig";
export {
  HEATMAP_STORAGE_KEY,
  HEATMAP_CONFIG_CHANGED_EVENT,
  DEFAULT_HEATMAP_CONFIG,
  MIN_HEATMAP_HEIGHT,
  MAX_HEATMAP_HEIGHT,
  normalizeHeatmapConfig,
  getHeatmapConfig,
  saveHeatmapConfig,
} from "../../../utils/heatmapConfig";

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

