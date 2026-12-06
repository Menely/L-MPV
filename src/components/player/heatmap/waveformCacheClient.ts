/**
 * Client module for caching, request deduplication, and preloading of Activity Heatmap profiles.
 *
 * Handles solely the data infrastructure layer:
 * - In-memory session LRU cache of responses (WaveformMemoryCache);
 * - Deduplication of parallel in-flight requests to Tauri command `get_media_heatmap_data`;
 * - Cache epoch guard (`cacheEpoch`) against write races when clearing disk cache.
 */

import { invoke } from "@tauri-apps/api/core";
import {
  HeatmapDataSource,
  HeatmapDataResponse,
  getHeatmapConfig,
  saveHeatmapConfig,
} from "./heatmapTypes";
import { WaveformMemoryCache } from "./waveformPalette";

export const WAVEFORM_STORAGE_KEY = "l-mpv-waveform-enabled";

/**
 * Global session LRU cache storing full heatmap response structs.
 */
const waveformMemoryCache = new WaveformMemoryCache<HeatmapDataResponse>(128, 32 * 1024 * 1024, response => {
  const payload = response.metrics.payload;
  const metricLength = "bitrate_kbps" in payload
    ? payload.bitrate_kbps.length + payload.packet_counts.length
    : payload.rms_db.length + payload.peak_db.length;
  return (response.visual_bins.length + metricLength) * 8;
});

/**
 * Registry of active in-flight promises to coalesce identical backend requests.
 */
const inFlightRequests = new Map<string, Promise<HeatmapDataResponse | null>>();

/**
 * In-memory cache epoch counter to prevent writing results from stale requests after clearing.
 */
let cacheEpoch = 0;

/**
 * Checks whether the heatmap is enabled in local settings storage.
 */
export function isWaveformEnabled(): boolean {
  return getHeatmapConfig().enabled;
}

/**
 * Persists heatmap enabled state.
 */
export function setWaveformEnabled(enabled: boolean): void {
  saveHeatmapConfig({ enabled });
}

/**
 * Background profile preload with deduplication and feature-active check.
 */
export async function preloadWaveform(
  path: string,
  dataSource?: HeatmapDataSource,
  trackIdx?: number,
  durationHint?: number,
  externalTrackPath?: string
): Promise<HeatmapDataResponse | null> {
  if (!path) return null;
  if ((dataSource || getHeatmapConfig().dataSource) === "audio" && typeof durationHint === "number" && durationHint <= 0) {
    return null;
  }

  // If heatmap is disabled in settings, do not launch background FFmpeg process
  if (!isWaveformEnabled()) {
    return null;
  }

  const effectiveSource = dataSource || getHeatmapConfig().dataSource;
  const isAudio = effectiveSource === "audio";
  const effectiveTrackIdx = isAudio ? (trackIdx ?? 0) : undefined;
  const effectiveExtPath = isAudio ? externalTrackPath : undefined;

  const trackSuffix = effectiveTrackIdx !== undefined ? `::track_${effectiveTrackIdx}` : "";
  const extSuffix = effectiveExtPath ? `::ext_${effectiveExtPath}` : "";
  const durSuffix =
    durationHint && durationHint > 0 ? `::dur_${Math.round(durationHint * 10)}` : "";
  const cacheKey = `${path}::${effectiveSource}${trackSuffix}${extSuffix}${durSuffix}`;

  const cached = waveformMemoryCache.get(cacheKey);
  if (cached) return cached;

  if (inFlightRequests.has(cacheKey)) {
    return inFlightRequests.get(cacheKey)!;
  }

  const requestEpoch = cacheEpoch;
  const taskPromise = (async () => {
    try {
      const data = await invoke<HeatmapDataResponse>("get_media_heatmap_data", {
        path,
        mode: effectiveSource,
        trackIdx: effectiveTrackIdx ?? null,
        externalTrackPath: effectiveExtPath ?? null,
        durationHint: durationHint ?? null,
      });
      if (data && Array.isArray(data.visual_bins) && data.visual_bins.length > 0) {
        if (requestEpoch === cacheEpoch) {
          waveformMemoryCache.set(cacheKey, data);
        }
        return data;
      }
    } catch (e: any) {
      if (e === "NoVideoStream" || e?.message === "NoVideoStream") {
        throw new Error("NoVideoStream");
      }
      if (e === "TaskCancelled" || e?.message === "TaskCancelled") {
        throw new Error("TaskCancelled");
      }
      console.warn(`[L-MPV] Ошибка извлечения метрики '${effectiveSource}' для '${path}':`, e);
    } finally {
      inFlightRequests.delete(cacheKey);
    }
    return null;
  })();

  inFlightRequests.set(cacheKey, taskPromise);
  return taskPromise;
}

/**
 * Full clear of in-memory and disk activity profile caches.
 */
export async function clearAllWaveformCaches(): Promise<number> {
  cacheEpoch += 1;
  waveformMemoryCache.clear();
  inFlightRequests.clear();
  try {
    const deletedCount = await invoke<number>("clear_waveform_cache");
    window.dispatchEvent(new CustomEvent("l-mpv-waveform-cache-cleared"));
    return deletedCount;
  } catch (e) {
    console.error("[L-MPV] Ошибка при очистке дискового кэша звуковых карт:", e);
    return 0;
  }
}

