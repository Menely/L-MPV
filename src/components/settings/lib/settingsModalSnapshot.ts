import { invoke } from "@tauri-apps/api/core";

export interface VideoAudioSettingsSnapshot {
  audio_limiter_enabled: boolean;
  hdr_target_mode: string;
  dolby_vision_safe_mode: boolean;
  display_hdr_supported: boolean;
  display_hdr_enabled: boolean;
  tone_mapping: string;
  hdr_contrast_recovery: number;
  dither_depth: string;
  deband_enabled: boolean;
  deband_preset: string;
  audio_latency_fix: boolean;
  deinterlace_mode: string;
  hwdec_mode: string;
  audio_normalize: string;
  demuxer_cache_mb: string;
}

export type VideoAudioSnapshotState =
  | { status: "loading" }
  | { status: "ready"; data: VideoAudioSettingsSnapshot }
  | { status: "error" };

export interface SettingsModalSnapshot {
  screenshot_dir: string;
  multi_instance: boolean;
  auto_load_tracks: boolean;
  auto_select_external_audio: boolean;
  play_next_on_end: boolean;
  lock_window_aspect_ratio: boolean;
  subtitles_avoid_ui: boolean;
  screenshot_subtitles: boolean;
  app_version: string;
  ambient: unknown;
  video_audio: VideoAudioSettingsSnapshot;
}

export interface SettingsSnapshotApplyTargets {
  setScreenshotDir: (value: string) => void;
  setMultiInstance: (value: boolean) => void;
  setAutoLoadTracks: (value: boolean) => void;
  setAutoSelectExternalAudio: (value: boolean) => void;
  setPlayNextOnEnd: (value: boolean) => void;
  setLockWindowAspectRatio: (value: boolean) => void;
  setSubtitlesAvoidUi: (value: boolean) => void;
  setScreenshotSubtitles: (value: boolean) => void;
  setAppVersion: (value: string) => void;
  applyAmbient: (ambient: unknown) => void;
  setVideoAudioSnapshotState: (state: VideoAudioSnapshotState) => void;
}

let inflightSnapshot: Promise<SettingsModalSnapshot> | null = null;

/**
 * Fetches all initial settings required by `SettingsModal`, `SettingsPanel`,
 * and `GeneralSettingsTab` in a single batched IPC roundtrip, coalescing concurrent callers.
 */
export function fetchSettingsModalSnapshot(): Promise<SettingsModalSnapshot> {
  if (inflightSnapshot) {
    return inflightSnapshot;
  }
  const request = invoke<SettingsModalSnapshot>("get_settings_modal_snapshot").finally(() => {
    inflightSnapshot = null;
  });
  inflightSnapshot = request;
  return request;
}

/**
 * Applies a loaded snapshot to Settings UI state holders, preserving clean separation
 * between modal and side-panel shells.
 */
export function applySettingsModalSnapshot(
  snap: SettingsModalSnapshot,
  targets: SettingsSnapshotApplyTargets,
): void {
  targets.setScreenshotDir(snap.screenshot_dir);
  targets.setMultiInstance(snap.multi_instance);
  targets.setAutoLoadTracks(snap.auto_load_tracks);
  targets.setAutoSelectExternalAudio(snap.auto_select_external_audio);
  targets.setPlayNextOnEnd(snap.play_next_on_end);
  targets.setLockWindowAspectRatio(snap.lock_window_aspect_ratio);
  targets.setSubtitlesAvoidUi(snap.subtitles_avoid_ui);
  try {
    localStorage.setItem("l-mpv-subtitles-avoid-ui", snap.subtitles_avoid_ui ? "true" : "false");
  } catch {
    // Ignore storage quota errors in ephemeral contexts.
  }
  targets.setScreenshotSubtitles(snap.screenshot_subtitles);
  targets.setAppVersion(snap.app_version);
  targets.applyAmbient(snap.ambient);
  targets.setVideoAudioSnapshotState({ status: "ready", data: snap.video_audio });
}
