/**
 * Public facade for the cinematic timeline Activity Heatmap module.
 *
 * Subfolder `components/player/heatmap/` architecture:
 * - `heatmapTypes.ts` — data types, IPC contracts, and configuration persistence;
 * - `heatmapHoverUtils.ts` — pure metric calculation at cursor hover position;
 * - `waveformPalette.ts` — thermodynamic palettes, Canvas metrics, and in-memory LRU cache;
 * - `heatmapDisplay.ts` — adaptive aggregation of audio energy and bitrate;
 * - `waveformDrawer.ts` / `waveformShapes.ts` — six Canvas rendering styles;
 * - `waveformCacheClient.ts` — client cache, in-flight request deduplication, and preloading;
 * - `WaveformActivityStrip.tsx` — React component for the heatmap strip.
 */

export * from "./heatmapTypes";
export * from "./heatmapHoverUtils";
export * from "./waveformPalette";
export * from "./waveformDrawer";
export * from "./waveformCacheClient";
export * from "./WaveformActivityStrip";

