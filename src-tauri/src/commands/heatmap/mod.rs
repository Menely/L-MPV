//! Domain module for streaming extraction, process management, and caching
//! of the timeline Activity Heatmap profile.
//!
//! Architecture of `commands/heatmap/`:
//! - `types.rs` — serializable data contracts `HeatmapDataResponse` and `HeatmapMetricsData`;
//! - `manager.rs` — `HeatmapTaskManager` task dispatcher with generation guards and FFmpeg process control;
//! - `cache.rs` — BLAKE3 keys, atomic `.tmp` writes, and LRU disk cache pruning;
//! - `audio.rs` — streaming `AudioStreamAccumulator` (RMS/Peak dBFS);
//! - `video_bitrate.rs` — streaming `VideoBitrateAccumulator` (kbps).

pub mod audio;
pub mod cache;
pub mod live_bitrate;
pub mod manager;
pub mod types;
pub mod video_bitrate;
pub mod video_native;
pub mod video_profile;

pub use audio::stream_audio_heatmap;
pub use cache::{calculate_file_cache_key, resolve_waveform_cache_path, save_cache_atomically};
pub use live_bitrate::*;
pub use manager::HeatmapTaskManager;
pub use types::HeatmapDataResponse;
pub use video_bitrate::stream_video_bitrate_heatmap;

use crate::commands::types::get_app_dir;
use std::path::{Path, PathBuf};
use tauri::State;

/// Windows flag for launching a process in hidden background mode (CREATE_NO_WINDOW).
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Creates a preconfigured background FFmpeg process without a console window.
pub(crate) fn build_ffmpeg_command(ffmpeg_bin: &Path) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(ffmpeg_bin);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.kill_on_drop(true);
    cmd.arg("-nostdin")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    cmd
}

/// Resolves the FFmpeg executable path in portable builds or development environments.
pub fn resolve_ffmpeg_path() -> PathBuf {
    let Ok(exe_dir) = get_app_dir() else {
        return PathBuf::from("ffmpeg");
    };

    let direct_bin = exe_dir.join("ffmpeg.exe");
    if direct_bin.exists() {
        return direct_bin;
    }

    let sub_bin = exe_dir.join("binaries").join("ffmpeg.exe");
    if sub_bin.exists() {
        return sub_bin;
    }

    let dev_bin = PathBuf::from("src-tauri/binaries/ffmpeg.exe");
    if dev_bin.exists() {
        return dev_bin;
    }

    let local_binaries = PathBuf::from("binaries/ffmpeg.exe");
    if local_binaries.exists() {
        return local_binaries;
    }

    let portable_bin = PathBuf::from("Portable-L-MPV/ffmpeg.exe");
    if portable_bin.exists() {
        return portable_bin;
    }

    let parent_portable_bin = PathBuf::from("../Portable-L-MPV/ffmpeg.exe");
    if parent_portable_bin.exists() {
        return parent_portable_bin;
    }

    if Path::new("ffmpeg.exe").exists() {
        return PathBuf::from("ffmpeg.exe");
    }

    PathBuf::from("ffmpeg")
}

// ─── Public Tauri IPC Commands ────────────────────────────────────────────

/// Fetches normalized heatmap data with full physical analytics.
#[tauri::command]
pub async fn get_media_heatmap_data(
    path: String,
    mode: String,
    track_idx: Option<usize>,
    external_track_path: Option<String>,
    duration_hint: Option<f64>,
    task_manager: State<'_, HeatmapTaskManager>,
    state: State<'_, crate::commands::PlayerState>,
) -> Result<HeatmapDataResponse, String> {
    let media_path = PathBuf::from(&path);
    if !media_path.exists() {
        return Err(format!("Медиафайл не найден: {}", path));
    }

    let normalized_mode = match mode.as_str() {
        "video_bitrate" => "video_bitrate",
        _ => "audio",
    };

    // For video bitrate, exclude audio track from cache key so switching audio does not recompute video
    let effective_track_idx = if normalized_mode == "audio" {
        track_idx
    } else {
        None
    };
    let effective_ext_path = if normalized_mode == "audio" {
        external_track_path.as_deref()
    } else {
        None
    };

    let cache_key = calculate_file_cache_key(
        &media_path,
        normalized_mode,
        effective_track_idx,
        effective_ext_path,
        duration_hint.unwrap_or(0.0),
    )?;
    let cache_file = resolve_waveform_cache_path(&cache_key, normalized_mode)?;

    let current_gen = task_manager.start_request().await;
    task_manager.set_playback_source(&state.mpv);

    // Read cache with generation, identity, and profile structure verification.
    if cache_file.exists() {
        if let Ok(content) = tokio::fs::read_to_string(&cache_file).await {
            if !task_manager.is_generation_current(current_gen) {
                return Err("TaskCancelled".to_string());
            }
            match serde_json::from_str::<HeatmapDataResponse>(&content) {
                Ok(mut cached_resp)
                    if valid_cached_profile(
                        &cached_resp,
                        &path,
                        normalized_mode,
                        effective_track_idx,
                        effective_ext_path,
                    ) =>
                {
                    cached_resp.generation_id = current_gen;
                    return Ok(cached_resp);
                }
                _ => {
                    // Corrupted cache file is automatically deleted
                    let _ = tokio::fs::remove_file(&cache_file).await;
                }
            }
        }
    }

    task_manager.wait_for_read(current_gen).await?;
    let ffmpeg_bin = resolve_ffmpeg_path();
    let duration = duration_hint.unwrap_or(0.0);

    let response = match normalized_mode {
        "video_bitrate" => {
            stream_video_bitrate_heatmap(
                &media_path,
                &ffmpeg_bin,
                duration,
                current_gen,
                &task_manager,
            )
            .await?
        }
        _ => {
            stream_audio_heatmap(
                &media_path,
                &ffmpeg_bin,
                effective_track_idx,
                effective_ext_path,
                duration,
                current_gen,
                &task_manager,
            )
            .await?
        }
    };

    if !task_manager.is_generation_current(current_gen) {
        return Err("TaskCancelled".to_string());
    }

    // Atomically save to cache with generation check and old file pruning
    if let Ok(json_content) = serde_json::to_string(&response) {
        if let Err(e) =
            save_cache_atomically(&cache_file, &json_content, &task_manager, current_gen).await
        {
            crate::logging::log_warn(
                "heatmap",
                &format!("waveform cache save failed for {}: {e}", cache_file.display()),
            );
        }
    }

    Ok(response)
}

fn valid_cached_profile(
    data: &HeatmapDataResponse,
    path: &str,
    mode: &str,
    track: Option<usize>,
    external_path: Option<&str>,
) -> bool {
    let count = data.visual_bins.len();
    if data.media_path != path
        || data.stream_mode != mode
        || data.track_idx != track
        || data.external_track_path.as_deref() != external_path
        || !data.duration_sec.is_finite()
        || data.duration_sec <= 0.0
        || !data.step_duration_sec.is_finite()
        || data.step_duration_sec <= 0.0
        || !data.start_time_offset.is_finite()
        || count == 0
        || count > video_profile::MAX_VIDEO_DURATION as usize
    {
        return false;
    }
    match &data.metrics {
        types::HeatmapMetricsData::VideoBitrate {
            bitrate_kbps,
            packet_counts,
        } => {
            mode == "video_bitrate"
                && data.step_duration_sec == video_profile::VIDEO_BIN_SECONDS
                && count == data.duration_sec.ceil() as usize
                && bitrate_kbps.len() == count
                && packet_counts.len() == count
                && bitrate_kbps.iter().all(|x| x.is_finite() && *x >= 0.0)
        }
        types::HeatmapMetricsData::Audio { rms_db, peak_db } => {
            mode == "audio"
                && count == cache::WAVEFORM_SAMPLES_COUNT
                && rms_db.len() == count
                && peak_db.len() == count
                && rms_db.iter().chain(peak_db).all(|x| x.is_finite())
        }
    }
}

#[cfg(test)]
mod profile_cache_tests {
    use super::*;

    fn profile() -> HeatmapDataResponse {
        HeatmapDataResponse {
            media_path: "video.mkv".into(),
            stream_mode: "video_bitrate".into(),
            track_idx: None,
            external_track_path: None,
            duration_sec: 1.5,
            step_duration_sec: 1.0,
            start_time_offset: 0.0,
            visual_bins: vec![100, 255],
            metrics: types::HeatmapMetricsData::VideoBitrate {
                bitrate_kbps: vec![1000.0, 2000.0],
                packet_counts: vec![24, 12],
            },
            generation_id: 1,
        }
    }

    #[test]
    fn cached_profiles_require_matching_identity_and_interval_layout() {
        let mut data = profile();
        assert!(valid_cached_profile(
            &data,
            "video.mkv",
            "video_bitrate",
            None,
            None
        ));
        assert!(!valid_cached_profile(
            &data,
            "other.mkv",
            "video_bitrate",
            None,
            None
        ));
        assert!(!valid_cached_profile(
            &data,
            "video.mkv",
            "audio",
            None,
            None
        ));
        data.step_duration_sec = 2.0;
        assert!(!valid_cached_profile(
            &data,
            "video.mkv",
            "video_bitrate",
            None,
            None
        ));
        data.step_duration_sec = 1.0;
        data.duration_sec = 20.0;
        assert!(!valid_cached_profile(
            &data,
            "video.mkv",
            "video_bitrate",
            None,
            None
        ));
    }

    #[test]
    fn truncated_or_nonfinite_cached_metrics_are_rejected() {
        let mut data = profile();
        if let types::HeatmapMetricsData::VideoBitrate { bitrate_kbps, .. } = &mut data.metrics {
            bitrate_kbps[1] = f32::NAN;
        }
        assert!(!valid_cached_profile(
            &data,
            "video.mkv",
            "video_bitrate",
            None,
            None
        ));
        data = profile();
        if let types::HeatmapMetricsData::VideoBitrate { packet_counts, .. } = &mut data.metrics {
            packet_counts.pop();
        }
        assert!(!valid_cached_profile(
            &data,
            "video.mkv",
            "video_bitrate",
            None,
            None
        ));
    }
}

/// Forcefully cancels active background heatmap analysis.
#[tauri::command]
pub async fn cancel_media_heatmap_analysis(
    task_manager: State<'_, HeatmapTaskManager>,
) -> Result<(), String> {
    task_manager.abort_current().await;
    Ok(())
}

/// Clears the disk cache of generated heatmap profiles.
#[tauri::command]
pub async fn clear_waveform_cache(
    task_manager: State<'_, HeatmapTaskManager>,
) -> Result<usize, String> {
    // First abort active analysis and invalidate generation so background task doesn't write after clearing
    task_manager.abort_current().await;

    cache::clear_profile_cache(&crate::app_cache::root()?.join("waveforms")).await
}
