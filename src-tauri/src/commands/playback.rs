//! IPC commands for controlling playback, timeline, volume, zoom, and telemetry.
//!
//! Includes core mpv operations (play/pause/seek), as well as
//! commands for retrieving media metadata and chapter navigation.

use super::dir_scan::{
    current_open_generation, next_open_generation,
};
use super::history::{
    save_current_playback_position,
    save_history_to_disk,
};
use super::playlist::populate_folder_playlist;
use super::tracks::load_external_tracks_internal;
use super::types::{
    escape_mpv_path, AppSettings, ChapterInfo,
    MediaInfo, PlaybackState, PlayerState,
};
use tauri::State;

fn invalidate_ambient_result<T>(
    state: &PlayerState,
    result: Result<T, String>,
) -> Result<T, String> {
    if result.is_ok() {
        state.ambient_controller.invalidate();
    }
    result
}

// ─── Opening Files ──────────────────────────────────────

/// Opens a media file for playback.
#[tauri::command]
pub fn open_file(
    app: tauri::AppHandle,
    state: State<'_, PlayerState>,
    path: String,
) -> Result<(), String> {
    open_file_internal(&state, &path, Some(&app))
}

/// Internal file-open helper with optional playlist update event emission.
///
/// History saving and resume run before `loadfile`; settings reading runs
/// after queuing in mpv. External track scanning and playlist population
/// are offloaded to a background thread with playback-state guards.
pub fn open_file_internal(
    state: &PlayerState,
    path: &str,
    app: Option<&tauri::AppHandle>,
) -> Result<(), String> {
    open_file_internal_with_resume(state, path, None, app)
}

/// Opens a file after restart during auto-update, restoring exact position and pause state.
pub fn open_file_after_update_resume(
    state: &PlayerState,
    path: &str,
    position: f64,
    paused: bool,
    app: Option<&tauri::AppHandle>,
) -> Result<(), String> {
    if paused {
        let _ = state.mpv.set_property_string("pause", "yes");
    }
    open_file_internal_with_resume(
        state,
        path,
        Some(position.max(0.0)),
        app,
    )
}

fn open_file_internal_with_resume(
    state: &PlayerState,
    path: &str,
    explicit_start: Option<f64>,
    app: Option<&tauri::AppHandle>,
) -> Result<(), String> {
    super::startup::cancel_startup_for_other_file(state, path)?;
    // Save the previous file's position before opening the new one
    if !state.mpv.get_property_string("path").unwrap_or_default().is_empty() {
        save_current_playback_position(state);
        save_history_to_disk();
    }

    let transition = super::dir_scan::lock_open_transition()?;

    let target_path = std::path::PathBuf::from(path);
    let safe_target = escape_mpv_path(path);
    // Single resume point: set `start` BEFORE loadfile;
    // frontend does not perform a second seek.
    let _ = super::history::apply_resume_start_exact(state, path, explicit_start);

    // Path playing prior to loadfile: needed by background task to distinguish
    // "new file still loading" from "user already switched to another file".
    let prev_path = state
        .mpv
        .get_property_string("path")
        .unwrap_or_default();

    // Disable mpv's built-in track auto-search: external files are loaded strictly
    // through L-MPV according to the user's auto_load_tracks setting.
    let _ = state.mpv.set_property_string("sub-auto", "no");
    let _ = state.mpv.set_property_string("audio-file-auto", "no");

    state.mpv.cancel_pending_audio_sync();
    let generation = next_open_generation();
    let open_work = super::background_io::OpenWork::begin(generation, true);

    // 1. Clear tail of the previous playlist and queue the selected file in mpv.
    let _ = state.mpv.command("playlist-clear");
    state.mpv.command(&format!(
        "loadfile \"{}\" replace",
        safe_target
    ))?;
    let _ = state.mpv.set_property_double("video-zoom", 0.0);
    let _ = state.mpv.set_property_double("video-pan-x", 0.0);
    let _ = state.mpv.set_property_double("video-pan-y", 0.0);
    state.ambient_controller.invalidate();
    drop(transition);

    // Read settings after queuing playback, so a slow portable disk does not
    // delay loadfile. The short-lived guard already excludes competing analysis.
    let settings = AppSettings::load_portable();
    let auto_load_tracks = settings.auto_load_tracks;
    let auto_select_external_audio = settings.auto_select_external_audio;
    if !auto_load_tracks || !auto_select_external_audio { open_work.audio_selected(); }

    // 2. Offload heavy work to background: external tracks and playlist.
    // A new generation cancels the stale task from the previous open.
    let bg_mpv = state.mpv.clone();
    let bg_app = app.cloned();
    let bg_prev_path = prev_path.clone();
    let _ = std::thread::Builder::new()
        .name("lmpv-open-bg".to_string())
        .spawn(move || {
            let open_work = open_work;
            if current_open_generation() != generation {
                return;
            }
            // Load external audio and subtitle tracks (if option is enabled).
            // Directory scan comes from the mtime cache.
            if auto_load_tracks {
                if !super::background_io::wait_for_open(
                    &bg_mpv, &target_path.to_string_lossy(), &bg_prev_path, generation, false,
                ) { return; }
                let _ = load_external_tracks_internal(
                    &bg_mpv,
                    &target_path,
                    auto_select_external_audio,
                    Some(generation),
                    &bg_prev_path,
                );
            }
            open_work.audio_selected();
            if current_open_generation() != generation {
                return;
            }
            // Populate playlist in background from sibling files in the same folder.
            // Directory is read once via shared listing (see dir_scan).
            if !super::background_io::wait_for_open(
                &bg_mpv, &target_path.to_string_lossy(), &bg_prev_path, generation, false,
            ) { return; }
            let _ = populate_folder_playlist(
                &bg_mpv,
                &target_path,
                bg_app.as_ref(),
                generation,
                true,
            );
        });

    // 3. Re-evaluate Ambient Light for the new video (auto-disable without
    // bars). Internal deduplication inside apply skips no-ops cheaply even
    // during rapid file opens.
    {
        let current = state.ambient_controller.get_settings();
        let _ = state.ambient_controller.apply(&current);
    }

    Ok(())
}

// ─── Pause and Seeking ──────────────────────────────────

/// Toggles pause state.
#[tauri::command]
pub fn toggle_pause(
    state: State<'_, PlayerState>,
) -> Result<(), String> {
    super::startup::cancel_startup_playback(&state, false)?;
    // If playback reached EOF, restart the video from the beginning
    let dur = state
        .mpv
        .get_property_double("duration")
        .unwrap_or(0.0);
    let is_eof = dur > 0.0
        && state
            .mpv
            .get_property_bool("eof-reached")
            .unwrap_or(false);
    let is_near_end = if !is_eof {
        let pos = state
            .mpv
            .get_property_double("time-pos")
            .unwrap_or(0.0);
        dur > 0.0 && pos >= (dur - 0.3)
    } else {
        dur > 0.0
    };

    let result = if is_near_end {
        let _ = state.mpv.command("seek 0 absolute+exact");
        state.mpv.set_property_string("pause", "no")
    } else {
        state.mpv.command("cycle pause")
    };
    invalidate_ambient_result(&state, result)
}

/// Sets pause to an explicit state.
#[tauri::command]
pub fn set_pause(
    state: State<'_, PlayerState>,
    paused: bool,
) -> Result<(), String> {
    super::startup::cancel_startup_playback(&state, false)?;
    let mut restart = false;
    if !paused {
        let dur = state
            .mpv
            .get_property_double("duration")
            .unwrap_or(0.0);
        let is_eof = dur > 0.0
            && state
                .mpv
                .get_property_bool("eof-reached")
                .unwrap_or(false);
        restart = if !is_eof {
            let pos = state
                .mpv
                .get_property_double("time-pos")
                .unwrap_or(0.0);
            dur > 0.0 && pos >= (dur - 0.3)
        } else {
            dur > 0.0
        };
    }
    let value = if paused { "yes" } else { "no" };
    let result = if restart {
        let _ = state
            .mpv
            .command("seek 0 absolute+exact");
        state.mpv.set_property_string("pause", value)
    } else {
        state.mpv.set_property_string("pause", value)
    };
    invalidate_ambient_result(&state, result)
}

/// Seeks by a relative number of seconds.
#[tauri::command]
pub fn seek(
    state: State<'_, PlayerState>,
    seconds: f64,
) -> Result<(), String> {
    state.mpv.cancel_pending_audio_sync();
    let result = state.mpv.command(&format!(
        "seek {} relative+exact",
        seconds
    ));
    invalidate_ambient_result(&state, result)
}

/// Seeks to an absolute position in seconds.
#[tauri::command]
pub fn seek_absolute(
    state: State<'_, PlayerState>,
    seconds: f64,
) -> Result<(), String> {
    state.mpv.cancel_pending_audio_sync();
    let safe_seconds =
        if seconds.is_nan() || seconds.is_infinite() {
            0.0
        } else {
            seconds.max(0.0)
        };
    let result = state.mpv.command(&format!(
        "seek {} absolute+exact",
        safe_seconds
    ));
    invalidate_ambient_result(&state, result)
}

/// Fast frame preview while dragging the timeline thumb.
///
/// Defaults to `absolute+keyframes` (jumping to keyframes without overloading
/// the hardware decoder with long-GOP decode storms), and uses `absolute+exact`
/// when `exact = Some(true)` is explicitly requested.
#[tauri::command]
pub fn seek_preview(
    state: State<'_, PlayerState>,
    seconds: f64,
    exact: Option<bool>,
) -> Result<(), String> {
    if seconds.is_nan() || seconds.is_infinite() {
        return Ok(());
    }
    state.mpv.cancel_pending_audio_sync();
    let safe_seconds = seconds.max(0.0);

    let mode = if exact.unwrap_or(false) {
        "absolute+exact"
    } else {
        "absolute+keyframes"
    };

    let result = state.mpv.command(&format!(
        "seek {} {}",
        safe_seconds, mode
    ));
    invalidate_ambient_result(&state, result)
}


/// Steps forward by one frame.
#[tauri::command]
pub fn frame_step(
    state: State<'_, PlayerState>,
) -> Result<(), String> {
    super::startup::cancel_startup_playback(&state, false)?;
    let result = state.mpv.command("frame-step");
    invalidate_ambient_result(&state, result)
}

/// Steps backward by one frame.
#[tauri::command]
pub fn frame_back_step(
    state: State<'_, PlayerState>,
) -> Result<(), String> {
    super::startup::cancel_startup_playback(&state, false)?;
    let result = state.mpv.command("frame-back-step");
    invalidate_ambient_result(&state, result)
}

// ─── Volume and Speed ───────────────────────────────────

/// Sets volume (0-150).
#[tauri::command]
pub fn set_volume(
    state: State<'_, PlayerState>,
    volume: f64,
) -> Result<(), String> {
    state.mpv.set_property_double("volume", volume)
}

/// Sets playback speed.
#[tauri::command]
pub fn set_speed(
    state: State<'_, PlayerState>,
    speed: f64,
) -> Result<(), String> {
    state.mpv.set_property_double("speed", speed)
}

// ─── View: Frame Scale, Rotation, Zoom ──────────────────

/// Video frame scaling mode relative to the window.
///
/// Three modes matching MPC-HC behavior:
/// - `stretch` — "Stretch to window": stretches frame across the entire
///   window without preserving aspect ratio (`keepaspect=no`);
/// - `fit` — "Fit to window": fits entire frame inside, filling remaining
///   space with black bars (`keepaspect=yes`, `panscan=0`);
/// - `fill` — "Fill screen and crop": scales frame by the larger ratio,
///   cropping overflow outside window edges
///   (`keepaspect=yes`, `panscan=1`).
#[tauri::command]
pub fn set_frame_mode(
    state: State<'_, PlayerState>,
    mode: String,
) -> Result<(), String> {
    // Player window belongs to Tauri: mpv must not ask the WM
    // to resize the window to match video aspect. Set before changing mode,
    // otherwise the first switch runs with keepaspect-window=yes.
    state
        .mpv
        .set_property_string("keepaspect-window", "no")?;

    match mode.as_str() {
        // Stretch: aspect ratio ignored, no cropping.
        "stretch" => {
            state.mpv.set_property_string("keepaspect", "no")?;
            let _ = state.mpv.set_property_double("panscan", 0.0);
        }
        // Fit: entire frame visible, extra space filled with black bars.
        "fit" => {
            state.mpv.set_property_string("keepaspect", "yes")?;
            state.mpv.set_property_double("panscan", 0.0)?;
        }
        // Fill and crop: scale by larger ratio, edges cropped outside window.
        "fill" => {
            state.mpv.set_property_string("keepaspect", "yes")?;
            state.mpv.set_property_double("panscan", 1.0)?;
        }
        other => {
            return Err(format!("Неизвестный режим видеокадра: {other}"));
        }
    }
    // Letterbox/pillarbox bar geometry changes along with the mode.
    state.ambient_controller.invalidate();
    Ok(())
}

/// Current video frame scaling mode (`stretch` / `fit` / `fill`).
#[tauri::command]
pub fn get_frame_mode(state: State<'_, PlayerState>) -> String {
    let keepaspect = state
        .mpv
        .get_property_string("keepaspect")
        .unwrap_or_default();
    let panscan = state.mpv.get_property_double("panscan").unwrap_or(0.0);

    if keepaspect == "no" {
        "stretch".to_string()
    } else if panscan > 0.999 {
        "fill".to_string()
    } else {
        "fit".to_string()
    }
}

/// Rotates video (0, 90, 180, 270 degrees).
#[tauri::command]
pub fn set_rotation(
    state: State<'_, PlayerState>,
    degrees: i64,
) -> Result<(), String> {
    let result = state.mpv.set_property_string(
        "video-rotate",
        &degrees.to_string(),
    );
    // Preview caches transforms and re-reads them on this signal.
    super::thumbnails::invalidate_transforms();
    result
}

/// Sets video zoom and panning.
#[tauri::command]
pub async fn set_video_zoom_and_pan(
    state: State<'_, PlayerState>,
    zoom: f64,
    pan_x: f64,
    pan_y: f64,
) -> Result<(), String> {
    if ![zoom, pan_x, pan_y].iter().all(|value| value.is_finite()) {
        return Err("Invalid video transform".into());
    }
    let (pan_x, pan_y) = if zoom.abs() < 0.001 {
        (0.0, 0.0)
    } else {
        (pan_x, pan_y)
    };
    state.mpv.command(&format!(
        "no-osd set video-zoom {zoom}; no-osd set video-pan-x {pan_x}; no-osd set video-pan-y {pan_y}"
    ))
}

/// Gets current video zoom.
#[tauri::command]
pub fn get_video_zoom(
    state: State<'_, PlayerState>,
) -> Result<f64, String> {
    state.mpv.get_property_double("video-zoom")
}

// ─── Loop & Shuffle ─────────────────────────────────────

#[tauri::command]
pub fn set_loop_file(
    state: State<'_, PlayerState>,
    loop_file: String,
) -> Result<(), String> {
    state
        .mpv
        .set_property_string("loop-file", &loop_file)
}

#[tauri::command]
pub fn set_loop_playlist(
    state: State<'_, PlayerState>,
    loop_playlist: String,
) -> Result<(), String> {
    state
        .mpv
        .set_property_string("loop-playlist", &loop_playlist)
}

/// Unified repeat mode switcher.
///
/// Previously the context menu called `set_repeat_mode`, which did not exist
/// in the backend, so the three "Repeat Mode" submenu items silently failed in
/// `console.error`. Mode logic had always been duplicated on the frontend
/// (`PlayerControls.handleToggleRepeat`) via two calls `set_loop_file` +
/// `set_loop_playlist`, so it is consolidated here: both properties are always
/// set, otherwise switching to "repeat file" after "repeat playlist" would
/// leave both modes active simultaneously.
///
/// * `0` — no repeat
/// * `1` — repeat current file
/// * `2` — repeat entire playlist
#[tauri::command]
pub fn set_repeat_mode(
    state: State<'_, PlayerState>,
    mode: i64,
) -> Result<(), String> {
    let (loop_file, loop_playlist) = match mode {
        0 => ("no", "no"),
        1 => ("inf", "no"),
        2 => ("no", "inf"),
        other => {
            return Err(format!("Неизвестный режим повтора: {other}"));
        }
    };
    state
        .mpv
        .set_property_string("loop-file", loop_file)?;
    state
        .mpv
        .set_property_string("loop-playlist", loop_playlist)
}

/// Reads current repeat mode (`0` / `1` / `2`) from mpv properties.
#[tauri::command]
pub fn get_repeat_mode(state: State<'_, PlayerState>) -> i64 {
    let loop_playlist = state
        .mpv
        .get_property_string("loop-playlist")
        .unwrap_or_default();
    if loop_playlist == "inf" {
        return 2;
    }
    let loop_file = state
        .mpv
        .get_property_string("loop-file")
        .unwrap_or_default();
    if loop_file == "inf" {
        1
    } else {
        0
    }
}

#[tauri::command]
pub fn toggle_shuffle(
    state: State<'_, PlayerState>,
) -> Result<(), String> {
    state.mpv.command("playlist-shuffle")
}

// ─── Chapter Navigation ─────────────────────────────────

/// Seeks to chapter by index with frame-accurate chapter start time.
#[tauri::command]
pub fn seek_chapter(
    state: State<'_, PlayerState>,
    index: i64,
) -> Result<(), String> {
    let mpv = &state.mpv;
    if let Ok(time) = mpv.get_property_double(&format!("chapter-list/{}/time", index)) {
        mpv.command(&format!("seek {} absolute+exact", time))
    } else {
        state.mpv.set_property_string("chapter", &index.to_string())
    }
}

/// Returns the list of chapters.
#[tauri::command]
pub fn get_chapters(
    state: State<'_, PlayerState>,
) -> Result<Vec<ChapterInfo>, String> {
    let mpv = &state.mpv;
    let count = mpv
        .get_property_double("chapter-list/count")
        .unwrap_or(0.0) as i64;
    let mut chapters = Vec::new();

    for i in 0..count {
        let title = mpv
            .get_property_string(&format!(
                "chapter-list/{}/title",
                i
            ))
            .unwrap_or_else(|_| {
                format!("Глава {}", i + 1)
            });
        let time = mpv
            .get_property_double(&format!(
                "chapter-list/{}/time",
                i
            ))
            .unwrap_or(0.0);

        chapters.push(ChapterInfo {
            index: i,
            title,
            time,
        });
    }

    Ok(chapters)
}

// ─── Telemetry & Metadata ───────────────────────────────

/// Returns current playback position.
#[tauri::command]
pub fn get_position(
    state: State<'_, PlayerState>,
) -> Result<f64, String> {
    state.mpv.get_property_double("time-pos")
}

/// Returns media file duration.
#[tauri::command]
pub fn get_duration(
    state: State<'_, PlayerState>,
) -> Result<f64, String> {
    state.mpv.get_property_double("duration")
}

/// Returns current frame number.
#[tauri::command]
pub fn get_frame_number(
    state: State<'_, PlayerState>,
) -> Result<i64, String> {
    let frame = state
        .mpv
        .get_property_double("estimated-frame-number")
        .unwrap_or(0.0);
    Ok(frame as i64)
}

/// Returns total frame count.
#[tauri::command]
pub fn get_frame_count(
    state: State<'_, PlayerState>,
) -> Result<i64, String> {
    let count = state
        .mpv
        .get_property_double("estimated-frame-count")
        .unwrap_or(0.0);
    Ok(count as i64)
}

/// Returns video FPS.
#[tauri::command]
pub fn get_fps(
    state: State<'_, PlayerState>,
) -> Result<f64, String> {
    state.mpv.get_property_double("container-fps")
}

/// Determines dynamic range (HDR10 / HLG / Dolby Vision / SDR) from gamma curve and matrix.
#[cfg(test)]
fn resolve_hdr_info(gamma: &str, colormatrix: &str) -> String {
    resolve_hdr_info_with_dovi(gamma, colormatrix, None)
}

/// Resolves the source dynamic range and Dolby Vision profile.
pub(crate) fn resolve_hdr_info_with_dovi(
    gamma: &str,
    colormatrix: &str,
    dovi_profile: Option<&str>,
) -> String {
    let gamma_lower = gamma.trim().to_ascii_lowercase();
    let matrix_lower = colormatrix.trim().to_ascii_lowercase();
    let clean_profile = dovi_profile
        .map(str::trim)
        .and_then(|p| p.parse::<u8>().ok())
        .filter(|&p| p != 0);

    let is_ipt_dovi = matrix_lower == "dolbyvision" || gamma_lower == "dovi";
    if let Some(prof) = clean_profile {
        return format!("Dolby Vision (P{prof})");
    }
    if is_ipt_dovi {
        return "Dolby Vision".to_string();
    }

    if gamma_lower == "pq" || gamma_lower == "smpte2084" {
        "HDR10".to_string()
    } else if gamma_lower == "hlg" {
        "HLG".to_string()
    } else if matrix_lower.contains("2020") {
        "HDR (BT.2020)".to_string()
    } else if !gamma_lower.is_empty()
        && gamma_lower != "bt.1886"
        && gamma_lower != "srgb"
        && gamma_lower != "gamma22"
    {
        gamma.trim().to_uppercase()
    } else {
        "SDR".to_string()
    }
}

/// Determines color space from primaries and color matrix.
pub(crate) fn resolve_color_space(primaries: &str, colormatrix: &str) -> String {
    if primaries.contains("2020") || colormatrix.contains("2020") {
        "BT.2020".to_string()
    } else if primaries.contains("709") || colormatrix.contains("709") {
        "BT.709".to_string()
    } else if primaries.contains("dci") || primaries.contains("display-p3") {
        "DCI-P3".to_string()
    } else if primaries.contains("601")
        || primaries.contains("170m")
        || colormatrix.contains("601")
        || colormatrix.contains("170m")
    {
        "BT.601".to_string()
    } else if !primaries.is_empty() {
        primaries.to_uppercase()
    } else if !colormatrix.is_empty() {
        colormatrix.to_uppercase()
    } else {
        "—".to_string()
    }
}

/// Color bit depth from pixel format name (`yuv420p10le`/`p010` -> 10).
/// 0 — unknown, 8 — standard 8-bit format.
pub(crate) fn parse_pixfmt_depth(pixfmt: &str) -> u32 {
    let p = pixfmt.to_ascii_lowercase();
    if p.is_empty() {
        return 0;
    }
    // Higher bit depths first. Match depth suffixes specifically (`p10`,
    // `010`) rather than bare digits: otherwise `yuv410p` (8-bit) would falsely yield 10.
    if p.contains("p16") || p.contains("016") {
        16
    } else if p.contains("p14") || p.contains("014") {
        14
    } else if p.contains("p12") || p.contains("012") {
        12
    } else if p.contains("p10") || p.contains("010") {
        10
    } else if p.contains("p9") || p.contains("009") {
        9
    } else {
        8
    }
}

/// Short video codec name for overlay (`H265/HEVC`, `H264/AVC`).
///
/// mpv returns a verbose string in `video-codec`
/// (e.g. `hevc - H.265 / HEVC ...`), whereas the overlay needs only the codec.
/// Dimensions (`1920x1080`) in parentheses are appended by the frontend — leave them untouched.
pub(crate) fn normalize_video_codec(raw: &str) -> String {
    let short = raw
        .split(" - ")
        .next()
        .unwrap_or("")
        .split(['[', '(', '/'])
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let full_lower = raw.trim().to_ascii_lowercase();
    match short.as_str() {
        "" => String::new(),
        "hevc" | "h265" | "h.265" => "H265/HEVC".to_string(),
        "h264" | "h.264" | "avc" | "avc1" => "H264/AVC".to_string(),
        "av1" | "av01" => "AV1".to_string(),
        "vp9" => "VP9".to_string(),
        "vp8" => "VP8".to_string(),
        "mpeg4" | "mp4v" => "MPEG-4".to_string(),
        "mpeg2video" | "mpeg2" => "MPEG-2".to_string(),
        "mpeg1video" | "mpeg1" => "MPEG-1".to_string(),
        "vc1" | "vc-1" => "VC-1".to_string(),
        "theora" => "Theora".to_string(),
        "prores" | "prores_aw" | "prores_ks" | "prores_lt" | "prores_hq" => {
            "ProRes".to_string()
        }
        "dnxhd" => "DNxHD".to_string(),
        "mjpeg" => "MJPEG".to_string(),
        "ffv1" => "FFV1".to_string(),
        _ if full_lower.contains("hevc") || full_lower.contains("h.265") || full_lower.contains("h265") => {
            "H265/HEVC".to_string()
        }
        _ if full_lower.contains("h.264") || full_lower.contains("h264") || full_lower.contains("avc") => {
            "H264/AVC".to_string()
        }
        _ if full_lower.contains("av1") || full_lower.contains("av01") => "AV1".to_string(),
        _ if full_lower.contains("vp9") => "VP9".to_string(),
        _ if full_lower.contains("vp8") => "VP8".to_string(),
        other => other.to_ascii_uppercase(),
    }
}

/// Color bit depth (bits per channel).
///
/// `plane-depth` sometimes reflects the VO *output* depth (8 after dithering),
/// while the source is 10-bit. Take max of plane-depth and depth from
/// pixel formats — fixes the "reports 8 when actually 10" case.
pub(crate) fn resolve_bit_depth(
    plane_depth_str: &str,
    pixfmts: &[&str],
) -> String {
    let plane = plane_depth_str.trim().parse::<u32>().unwrap_or(0);
    let fmt = pixfmts
        .iter()
        .map(|f| parse_pixfmt_depth(f))
        .max()
        .unwrap_or(0);
    match plane.max(fmt) {
        0 => "—".to_string(),
        depth => format!("{depth}-bit"),
    }
}

#[tauri::command]
pub fn get_media_info(
    state: State<'_, PlayerState>,
    live_bitrate: State<'_, crate::commands::LiveVideoBitrateService>,
) -> Result<MediaInfo, String> {
    let mpv = &state.mpv;
    let current_path =
        mpv.get_property_string("path").unwrap_or_default();
    let position = mpv
        .get_property_double("time-pos")
        .unwrap_or(0.0);
    // Window dimensions can be used only once the inspected
    // properties belong to the same file as the current path.
    let output_status = mpv.video_output_status_for(&current_path);
    if output_status.width > 0 && output_status.height > 0 {
        crate::window_aspect_ratio::set_current_aspect_ratio(
            output_status.width as f64 / output_status.height as f64,
        );
    } else if current_path.is_empty() {
        crate::window_aspect_ratio::reset_aspect_ratio();
    }

    let duration = mpv.get_property_double("duration").unwrap_or(0.0);
    let file_size = mpv.get_property_double("file-size").unwrap_or(0.0);
    let total_bitrate = if duration > 0.0 {
        (file_size * 8.0) / duration
    } else {
        0.0
    };

    let gamma = mpv
        .get_property_string("video-params/gamma")
        .unwrap_or_default();
    let colormatrix = mpv
        .get_property_string("video-params/colormatrix")
        .unwrap_or_default();
    let primaries = mpv
        .get_property_string("video-params/primaries")
        .unwrap_or_default();
    let plane_depth_str = mpv
        .get_property_string("video-params/plane-depth")
        .unwrap_or_default();
    let pixel_format = mpv
        .get_property_string("video-params/pixelformat")
        .unwrap_or_default();
    // Under hardware decoding (d3d11va/hwdec), the true source format
    // often resides in hw-pixelformat (e.g. `p010`), while `pixelformat`/`plane-depth`
    // already reflect software fallback or VO output (8-bit after dithering).
    let hw_pixel_format = mpv
        .get_property_string("video-params/hw-pixelformat")
        .unwrap_or_default();

    let dovi_profile = mpv
        .get_property_string("current-tracks/video/dolby-vision-profile")
        .ok();
    let hdr_info = resolve_hdr_info_with_dovi(
        &gamma,
        &colormatrix,
        dovi_profile.as_deref(),
    );
    let color_space = resolve_color_space(&primaries, &colormatrix);
    let bit_depth =
        resolve_bit_depth(&plane_depth_str, &[&pixel_format, &hw_pixel_format]);
    let (audio_codec, audio_channels) = mpv.get_active_audio_info();
    let audio_disabled = audio_codec.is_empty() && audio_channels.is_empty();

    Ok(MediaInfo {
        path: current_path.clone(),
        duration,
        position,
        frame: mpv
            .get_property_double("estimated-frame-number")
            .unwrap_or(0.0) as i64,
        frame_count: mpv
            .get_property_double("estimated-frame-count")
            .unwrap_or(0.0) as i64,
        fps: mpv
            .get_property_double("container-fps")
            .unwrap_or(0.0),
        width: output_status.width,
        height: output_status.height,
        source_width: output_status.source_width,
        source_height: output_status.source_height,
        video_track: output_status.video_track,
        has_video: output_status.has_video,
        video_ready: output_status.ready,
        video_codec: normalize_video_codec(
            &mpv.get_property_string("video-codec").unwrap_or_default(),
        ),
        audio_codec,
        paused: mpv
            .get_property_string("pause")
            .unwrap_or_default()
            == "yes",
        speed: mpv
            .get_property_double("speed")
            .unwrap_or(1.0),
        volume: mpv
            .get_property_double("volume")
            .unwrap_or(100.0),
        file_size,
        audio_channels,
        audio_bitrate: if audio_disabled {
            0.0
        } else {
            let ab = mpv
                .get_property_double("audio-bitrate")
                .unwrap_or(0.0);
            if ab > 0.0 {
                ab
            } else {
                mpv.get_property_double(
                    "packet-audio-bitrate",
                )
                .unwrap_or(0.0)
            }
        },
        video_bitrate: {
            let current_vid = mpv
                .get_property_string("vid")
                .ok()
                .and_then(|s| s.trim().parse::<i64>().ok());
            live_bitrate
                .peek_cached_bitrate(&current_path, current_vid, position)
                .unwrap_or_else(|| {
                    let vb = mpv
                        .get_property_double("video-bitrate")
                        .unwrap_or(0.0);
                    if vb > 0.0 {
                        vb
                    } else {
                        mpv.get_property_double(
                            "packet-video-bitrate",
                        )
                        .unwrap_or(0.0)
                    }
                })
        },
        total_bitrate,
        hdr_info,
        dropped_frames: mpv
            .get_property_double(
                "vo-delayed-frame-count",
            )
            .unwrap_or(0.0) as i64,
        color_space,
        bit_depth,
        pixel_format,
    })
}

/// Lightweight retrieval of dynamic player state for frequent polling.
#[tauri::command]
pub fn get_playback_state(
    state: State<'_, PlayerState>,
    live_bitrate: State<'_, crate::commands::LiveVideoBitrateService>,
) -> Result<PlaybackState, String> {
    let mut snapshot = state.mpv.get_playback_state_snapshot()?;
    state.ebu128.observe(&state.mpv, &snapshot.path, &snapshot.current_aid);
    crate::analytics::observe_playback_tick(&state.mpv, &snapshot);
    let current_vid = snapshot.current_vid.trim().parse::<i64>().ok();
    if let Some(exact_bps) = live_bitrate.peek_cached_bitrate(
        &snapshot.path,
        current_vid,
        snapshot.position,
    ) {
        snapshot.video_bitrate = exact_bps;
    }
    Ok(snapshot)
}

/// Returns actual configured video output dimensions.
#[tauri::command]
pub fn get_video_dimensions(
    state: State<'_, PlayerState>,
) -> Result<(i64, i64), String> {
    let mpv = &state.mpv;
    let current_path =
        mpv.get_property_string("path").unwrap_or_default();
    let status = mpv.video_output_status_for(&current_path);
    if status.width > 0 && status.height > 0 {
        crate::window_aspect_ratio::set_current_aspect_ratio(
            status.width as f64 / status.height as f64,
        );
    } else if current_path.is_empty() {
        crate::window_aspect_ratio::reset_aspect_ratio();
    }
    Ok((status.width, status.height))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_hdr_info() {
        assert_eq!(resolve_hdr_info("pq", "bt.2020"), "HDR10");
        assert_eq!(resolve_hdr_info("smpte2084", "bt.2020"), "HDR10");
        assert_eq!(resolve_hdr_info("hlg", "bt.2020"), "HLG");
        assert_eq!(resolve_hdr_info("dovi", "bt.2020"), "Dolby Vision");
        assert_eq!(resolve_hdr_info("pq", "dolbyvision"), "Dolby Vision");
        assert_eq!(
            resolve_hdr_info_with_dovi("pq", "bt.2020-ncl", Some("7")),
            "Dolby Vision (P7)"
        );
        assert_eq!(
            resolve_hdr_info_with_dovi("pq", "dolbyvision", Some("5")),
            "Dolby Vision (P5)"
        );
        assert_eq!(
            resolve_hdr_info_with_dovi("pq", "bt.2020-ncl", Some("8")),
            "Dolby Vision (P8)"
        );
        assert_eq!(resolve_hdr_info("linear", "bt.2020"), "HDR (BT.2020)");
        assert_eq!(resolve_hdr_info("bt.1886", "bt.709"), "SDR");
        assert_eq!(resolve_hdr_info("", ""), "SDR");
    }

    #[test]
    fn test_resolve_color_space() {
        assert_eq!(resolve_color_space("bt.2020", "bt.2020"), "BT.2020");
        assert_eq!(resolve_color_space("bt.709", ""), "BT.709");
        assert_eq!(resolve_color_space("dci-p3", ""), "DCI-P3");
        assert_eq!(resolve_color_space("display-p3", ""), "DCI-P3");
        assert_eq!(resolve_color_space("smpte170m", ""), "BT.601");
        assert_eq!(resolve_color_space("bt.601", ""), "BT.601");
        assert_eq!(resolve_color_space("", "bt.709"), "BT.709");
        assert_eq!(resolve_color_space("adobe-rgb", ""), "ADOBE-RGB");
        assert_eq!(resolve_color_space("", ""), "—");
    }

    #[test]
    fn test_normalize_video_codec() {
        assert_eq!(
            normalize_video_codec("hevc - H.265 / HEVC"),
            "H265/HEVC"
        );
        assert_eq!(
            normalize_video_codec("h264 - H.264 / AVC / MPEG-4 AVC"),
            "H264/AVC"
        );
        assert_eq!(normalize_video_codec("av1"), "AV1");
        assert_eq!(normalize_video_codec("vp9"), "VP9");
        assert_eq!(normalize_video_codec("mpeg4"), "MPEG-4");
        assert_eq!(normalize_video_codec("mpeg2video"), "MPEG-2");
        assert_eq!(normalize_video_codec(""), "");
        // Unknown codec — uppercase short name without verbose description.
        assert_eq!(
            normalize_video_codec("svq3 - Sorenson Vector Quantizer 3"),
            "SVQ3"
        );
    }

    #[test]
    fn test_resolve_bit_depth() {
        let r = |plane: &str, fmts: &[&str]| resolve_bit_depth(plane, fmts);
        assert_eq!(r("10", &["yuv420p"]), "10-bit");
        assert_eq!(r("8", &["yuv420p"]), "8-bit");
        assert_eq!(r("0", &["yuv420p10le"]), "10-bit");
        assert_eq!(r("", &["p010"]), "10-bit");
        assert_eq!(r("", &["yuv420p12le"]), "12-bit");
        assert_eq!(r("", &["yuv420p16le"]), "16-bit");
        assert_eq!(r("", &["yuv420p"]), "8-bit");
        assert_eq!(r("", &["", ""]), "—");
        // Bug "reports 8 when actually 10": plane-depth is VO output after
        // dithering while source is 10-bit. Take the maximum.
        assert_eq!(r("8", &["yuv420p10le"]), "10-bit");
        assert_eq!(r("8", &["yuv420p12le"]), "12-bit");
        assert_eq!(r("8", &["yuv420p", "p010"]), "10-bit");
        assert_eq!(r("0", &["yuv420p", "p010"]), "10-bit");
        // `yuv410p`/`yuv411p` are 8-bit; digits in name are not bit depth.
        assert_eq!(r("", &["yuv410p"]), "8-bit");
        assert_eq!(r("", &["yuv411p"]), "8-bit");
    }
}
