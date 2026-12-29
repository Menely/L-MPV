//! Tauri commands for audio, video, and subtitle tracks.

use super::types::{escape_mpv_path, AppSettings, PlayerState, SubtitleLineInfo, TrackInfo};
use crate::mpv_manager::MpvManager;
use tauri::State;

mod external;
mod extraction;
mod subtitle_analysis;
#[path = "subtitle_io.rs"]
mod subtitle_io;

pub use external::{invalidate_external_scan_cache, load_external_tracks_internal};
pub use extraction::TrackExtractProgress;

// ─── Track Switching ────────────────────────────────────

/// Switches audio track by ID.
#[tauri::command]
pub fn set_audio_track(
    state: State<'_, PlayerState>,
    track_id: i64,
) -> Result<(), String> {
    state.ebu128.before_audio_change(&state.mpv, track_id);
    state.mpv.set_audio_track_synced(track_id)
}

/// Switches subtitle track by ID.
/// If `track_id <= 0`, subtitles are completely disabled (`sid = "no"`).
#[tauri::command]
pub fn set_subtitle_track(
    state: State<'_, PlayerState>,
    track_id: i64,
) -> Result<(), String> {
    if track_id <= 0 {
        state.mpv.set_property_string("sid", "no")
    } else {
        state
            .mpv
            .set_property_string("sid", &track_id.to_string())
    }
}

/// Disables subtitles.
#[tauri::command]
pub fn disable_subtitles(
    state: State<'_, PlayerState>,
) -> Result<(), String> {
    state.mpv.set_property_string("sid", "no")
}

/// Subtitle timing offset (seconds, + — later, - — earlier).
/// Positive value delays cue display.
#[tauri::command]
pub fn set_sub_delay(
    state: State<'_, PlayerState>,
    delay: f64,
) -> Result<(), String> {
    state.mpv.set_property_double("sub-delay", delay)
}

/// Current subtitle timing offset in seconds.
#[tauri::command]
pub fn get_sub_delay(
    state: State<'_, PlayerState>,
) -> Result<f64, String> {
    state.mpv.get_property_double("sub-delay")
}

/// Loads an external subtitle file (Hotload).
///
/// Two-step approach: `sub-add cached` + manual `sid` switch.
#[tauri::command]
pub fn load_subtitle_file(
    state: State<'_, PlayerState>,
    path: String,
) -> Result<(), String> {
    let safe_path = escape_mpv_path(&path);

    // Step 1: add subtitles without immediate switching
    state.mpv.command(&format!(
        "sub-add \"{}\" cached",
        safe_path
    ))?;

    // Step 2: locate ID of newly added subtitles and activate them
    let updated_count = state
        .mpv
        .get_property_double("track-list/count")
        .unwrap_or(0.0) as i64;

    for i in (0..updated_count).rev() {
        let t_type = state
            .mpv
            .get_property_string(&format!(
                "track-list/{}/type",
                i
            ))
            .unwrap_or_default();
        if t_type == "sub" {
            if let Ok(id) =
                state.mpv.get_property_double(&format!(
                    "track-list/{}/id",
                    i
                ))
            {
                let _ = state.mpv.set_property_string(
                    "sid",
                    &(id as i64).to_string(),
                );
                break;
            }
        }
    }

    Ok(())
}

/// Hot-loads an external audio file (hotload audio) with automatic selection.
///
/// Uses a two-step approach (similar to `load_external_tracks_internal`):
/// 1. Add audio track with `cached` flag — this does NOT reset the video pipeline.
/// 2. Locate the added track's ID in `track-list` and switch `aid` manually.
///
/// The `select` flag triggers a full demuxer rebuild in wid mode,
/// which causes video frame loss.
#[tauri::command]
pub fn load_audio_file(
    state: State<'_, PlayerState>,
    path: String,
) -> Result<(), String> {
    println!(
        "[L-MPV] Вызван load_audio_file с путем: {}",
        path
    );
    let safe_path = escape_mpv_path(&path);

    // Step 1: add track without immediate switching
    state.mpv.command(&format!(
        "audio-add \"{}\" auto",
        safe_path
    ))?;

    // Step 2: locate ID of newly added track and activate it
    let updated_count = state
        .mpv
        .get_property_double("track-list/count")
        .unwrap_or(0.0) as i64;

    for i in (0..updated_count).rev() {
        let t_type = state
            .mpv
            .get_property_string(&format!(
                "track-list/{}/type",
                i
            ))
            .unwrap_or_default();
        if t_type == "audio" {
            if let Ok(id) =
                state.mpv.get_property_double(&format!(
                    "track-list/{}/id",
                    i
                ))
            {
                let aid = id as i64;
                state.ebu128.before_audio_change(&state.mpv, aid);
                if let Err(err) = state.mpv.set_audio_track_synced(aid) {
                    crate::logging::log_warn(
                        "tracks",
                        &format!("Failed to select hot-loaded audio track id={aid}: {err}"),
                    );
                }
                println!(
                    "[L-MPV] Хотлоад: переключено на \
                     аудиодорожку id={}",
                    aid
                );
                break;
            }
        }
    }

    Ok(())
}

/// Switches video track by ID.
#[tauri::command]
pub fn set_video_track(
    state: State<'_, PlayerState>,
    track_id: i64,
) -> Result<(), String> {
    state
        .mpv
        .set_property_string("vid", &track_id.to_string())
}

/// Returns the list of all available tracks (audio, subtitles, video).
///
/// Ensures instant synchronous availability of embedded tracks: if the mpv
/// demuxer has just started reading the container after `loadfile`, performs
/// an ultra-short adaptive wait (up to 60 ms in 5 ms steps), then atomically
/// captures a snapshot under a single mpv mutex acquisition.
#[tauri::command]
pub fn get_tracks(
    state: State<'_, PlayerState>,
) -> Result<Vec<TrackInfo>, String> {
    track_snapshot(&state.mpv)
}

fn track_snapshot(mpv: &MpvManager) -> Result<Vec<TrackInfo>, String> {
    let mut count = mpv
        .get_property_double("track-list/count")
        .unwrap_or(0.0) as i64;

    // If list is empty while the file is already open in demuxer, wait for
    // embedded tracks readiness (typical MKV/MP4 parsing takes 2-10 ms).
    if count == 0 {
        let current_path =
            mpv.get_property_string("path").unwrap_or_default();
        if !current_path.is_empty() {
            for _ in 0..12 {
                std::thread::sleep(std::time::Duration::from_millis(5));
                count = mpv
                    .get_property_double("track-list/count")
                    .unwrap_or(0.0) as i64;
                if count > 0 {
                    break;
                }
            }
        }
    }

    mpv.get_tracks_snapshot()
}

/// Scans and loads external audio and subtitle tracks for the given media file.
#[tauri::command]
pub fn load_external_tracks_for_file(
    state: State<'_, PlayerState>,
    path: String,
) -> Result<(), String> {
    // Flags are read once here rather than inside each pass.
    let settings = AppSettings::load_portable();
    if !settings.auto_load_tracks {
        return Ok(());
    }
    load_external_tracks_internal(
        &state.mpv,
        std::path::Path::new(&path),
        settings.auto_select_external_audio,
        // Direct call for current file: no generation tracking,
        // validity is checked via matching path in mpv.
        None,
        "",
    )
}

/// Cancels active track extraction by key.
#[tauri::command]
pub async fn cancel_track_extract(track_key: String) -> Result<bool, String> {
    extraction::cancel(&track_key)
}

/// Extracts an audio or subtitle track to a separate file using bundled FFmpeg.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn extract_track(
    app: tauri::AppHandle,
    state: State<'_, PlayerState>,
    video_path: String,
    track_type: String,
    track_index: i64,
    ff_index: Option<i64>,
    external_filename: Option<String>,
    target_path: String,
    track_key: Option<String>,
    duration_sec: Option<f64>,
) -> Result<String, String> {
    extraction::extract(
        app,
        &state.mpv,
        extraction::ExtractionRequest {
            video_path,
            track_type,
            track_index,
            ff_index,
            external_filename,
            target_path,
            track_key,
            duration_sec,
        },
    )
    .await
}

/// Full analysis and extraction of all subtitle cues for the given track via bundled FFmpeg.
///
/// Finds the target track by `track_id` (or uses the active one),
/// and if the track is embedded in a video file (MKV, MP4, etc.), spawns an optimized
/// FFmpeg process converting to SRT directly to stdout without disk writes.
/// For external tracks, parses the file directly from disk instantaneously.
#[tauri::command]
pub async fn analyze_subtitle_track(
    state: State<'_, PlayerState>,
    track_id: Option<i64>,
) -> Result<Vec<SubtitleLineInfo>, String> {
    subtitle_analysis::analyze(&state.mpv, track_id).await
}

/// Returns parsed subtitle lines for the currently active track.
#[tauri::command]
pub async fn get_active_subtitle_lines(
    state: State<'_, PlayerState>,
) -> Result<Vec<SubtitleLineInfo>, String> {
    analyze_subtitle_track(state, None).await
}
