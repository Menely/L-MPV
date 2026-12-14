//! Management of audio, video, and subtitle tracks.
//!
//! Includes deep scanning algorithms for external tracks
//! and subtitles, heuristic filename matching,
//! and track extraction via FFmpeg.

use super::dir_scan::{
    current_open_generation, dir_mtime, list_folder_while,
};
use super::subtitles::{
    MAX_SUBTITLE_STDOUT_BYTES, decode_subtitle_bytes,
    generate_subtitles_cache_key, is_bitmap_subtitle,
    parse_ass, parse_srt_or_vtt, read_subtitles_cache,
    resolve_external_subtitle_path, write_subtitles_cache,
};
use super::types::{
    escape_mpv_path, get_app_dir, get_data_dir,
    is_audio_extension, is_subtitle_extension, natural_cmp,
    AppSettings, PlayerState, SubtitleLineInfo, TrackInfo,
};
use crate::mpv_manager::MpvManager;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;
use tauri::State;

#[path = "subtitle_io.rs"]
mod subtitle_io;
static SUBTITLE_ANALYSIS_GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static SUBTITLE_ANALYSIS_LOCK: OnceLock<std::sync::Arc<tokio::sync::Mutex<()>>> = OnceLock::new();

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
    let mpv = &state.mpv;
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

/// Resolves path to the bundled or system FFmpeg executable.
fn resolve_ffmpeg_path() -> Result<PathBuf, String> {
    let exe_dir = get_app_dir()?;
    let candidates = [
        exe_dir.join("ffmpeg.exe"),
        exe_dir.join("binaries").join("ffmpeg.exe"),
        PathBuf::from("ffmpeg.exe"),
        PathBuf::from("src-tauri/binaries/ffmpeg.exe"),
        PathBuf::from("Portable-L-MPV/ffmpeg.exe"),
    ];
    for candidate in candidates {
        if candidate.exists() {
            return Ok(candidate);
        }
    }
    Ok(PathBuf::from("ffmpeg"))
}

// ─── Track Extraction via FFmpeg ─────────────────────────

/// Progress event payload for FFmpeg track extraction.
#[derive(Clone, serde::Serialize)]
pub struct TrackExtractProgress {
    /// Unique track key (`audio-<id>` or `sub-<id>`).
    pub track_key: String,
    /// Current progress percentage (0..100).
    pub progress: f64,
    /// Operation status (`running`, `completed`, `cancelled`, `error`).
    pub status: String,
}

/// Cancellation controller for an active track extraction process.
struct ActiveExtractControl {
    cancelled: std::sync::Arc<std::sync::atomic::AtomicBool>,
    abort_handle: Option<tokio::task::AbortHandle>,
}

/// Global registry of active track extraction tasks.
static ACTIVE_TRACK_EXTRACTS: OnceLock<
    std::sync::Mutex<std::collections::HashMap<String, ActiveExtractControl>>,
> = OnceLock::new();

/// RAII guard ensuring active extraction entry cleanup.
struct ExtractGuard {
    key: Option<String>,
}

impl Drop for ExtractGuard {
    fn drop(&mut self) {
        if let Some(ref k) = self.key {
            if let Some(map) = ACTIVE_TRACK_EXTRACTS.get() {
                if let Ok(mut guard) = map.lock() {
                    guard.remove(k);
                }
            }
        }
    }
}

/// Emits extraction progress event to the frontend.
fn emit_extract_progress(
    app: &tauri::AppHandle,
    track_key: Option<&String>,
    progress: f64,
    status: &str,
) {
    if let Some(key) = track_key {
        use tauri::Emitter;
        let _ = app.emit(
            "track-extract-progress",
            TrackExtractProgress {
                track_key: key.clone(),
                progress: progress.clamp(0.0, 100.0),
                status: status.to_string(),
            },
        );
    }
}

/// Parses current time position from FFmpeg `-progress pipe:1` output.
fn parse_ffmpeg_progress_secs(line: &str) -> Option<f64> {
    if let Some(val) = line.strip_prefix("out_time=") {
        let trimmed = val.trim();
        if trimmed == "N/A" || trimmed.starts_with('-') {
            return None;
        }
        let mut parts = trimmed.split(':');
        let h: f64 = parts.next()?.parse().ok()?;
        let m: f64 = parts.next()?.parse().ok()?;
        let s: f64 = parts.next()?.parse().ok()?;
        return Some(h * 3600.0 + m * 60.0 + s);
    }
    if let Some(val) = line.strip_prefix("out_time_us=") {
        let us: i64 = val.trim().parse().ok()?;
        if us >= 0 {
            return Some(us as f64 / 1_000_000.0);
        }
    }
    None
}

/// Stores `AbortHandle` of the current FFmpeg task in the global cancel registry.
fn set_active_extract_abort(
    track_key: Option<&String>,
    abort_handle: Option<tokio::task::AbortHandle>,
) {
    if let Some(key) = track_key {
        if let Some(map) = ACTIVE_TRACK_EXTRACTS.get() {
            if let Ok(mut guard) = map.lock() {
                if let Some(ctrl) = guard.get_mut(key) {
                    ctrl.abort_handle = abort_handle;
                }
            }
        }
    }
}

/// Runs FFmpeg asynchronously with progress reading and cancellation support.
#[allow(clippy::too_many_arguments)]
async fn run_ffmpeg_with_progress(
    ffmpeg_path: &Path,
    args: &[String],
    timeout_secs: u64,
    app: &tauri::AppHandle,
    track_key: Option<&String>,
    total_duration_secs: Option<f64>,
    cancel_flag: &std::sync::Arc<std::sync::atomic::AtomicBool>,
    target_path: &str,
) -> Result<(bool, String), String> {
    use std::sync::atomic::Ordering;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt};

    if cancel_flag.load(Ordering::SeqCst) {
        emit_extract_progress(app, track_key, 0.0, "cancelled");
        return Err("Извлечение дорожки отменено пользователем.".to_string());
    }

    let mut cmd = tokio::process::Command::new(ffmpeg_path);
    cmd.args(args);
    cmd.args(["-nostats", "-progress", "pipe:1"]);
    cmd.stdin(std::process::Stdio::null());
    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::piped());
    cmd.kill_on_drop(true);

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Не удалось запустить FFmpeg: {}", e))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let app_clone = app.clone();
    let key_clone = track_key.cloned();

    let task = tokio::spawn(async move {
        // Drain stderr in a separate task to prevent pipe buffer deadlock.
        let stderr_handle = tokio::spawn(async move {
            let mut buf = String::new();
            if let Some(mut err_pipe) = stderr {
                let _ = err_pipe.read_to_string(&mut buf).await;
            }
            buf
        });

        let mut last_emitted_pct = 0.0_f64;

        if let Some(out_pipe) = stdout {
            let mut lines = tokio::io::BufReader::new(out_pipe).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if let Some(secs) = parse_ffmpeg_progress_secs(&line) {
                    if let Some(dur) = total_duration_secs {
                        if dur > 0.1 {
                            let pct = ((secs / dur) * 100.0).clamp(1.0, 99.0);
                            if pct >= last_emitted_pct + 0.5 {
                                last_emitted_pct = pct;
                                emit_extract_progress(
                                    &app_clone,
                                    key_clone.as_ref(),
                                    pct,
                                    "running",
                                );
                            }
                        }
                    }
                }
            }
        }

        let status = child
            .wait()
            .await
            .map_err(|e| format!("Ошибка ожидания завершения FFmpeg: {}", e))?;
        let err_log = stderr_handle.await.unwrap_or_default();
        Ok::<(bool, String), String>((status.success(), err_log))
    });

    let abort_handle = task.abort_handle();
    set_active_extract_abort(track_key, Some(abort_handle.clone()));

    let outcome = tokio::time::timeout(
        std::time::Duration::from_secs(timeout_secs),
        task,
    )
    .await;

    set_active_extract_abort(track_key, None);

    match outcome {
        Err(_) => {
            abort_handle.abort();
            let _ = std::fs::remove_file(target_path);
            emit_extract_progress(app, track_key, 0.0, "error");
            Err(format!(
                "Время извлечения дорожки через FFmpeg истекло (таймаут {} сек). Процесс остановлен.",
                timeout_secs
            ))
        }
        Ok(Err(_join_err)) => {
            let _ = std::fs::remove_file(target_path);
            emit_extract_progress(app, track_key, 0.0, "cancelled");
            Err("Извлечение дорожки отменено пользователем.".to_string())
        }
        Ok(Ok(res)) => {
            if cancel_flag.load(Ordering::SeqCst) {
                let _ = std::fs::remove_file(target_path);
                emit_extract_progress(app, track_key, 0.0, "cancelled");
                return Err("Извлечение дорожки отменено пользователем.".to_string());
            }
            res
        }
    }
}

/// Cancels active track extraction by key.
#[tauri::command]
pub async fn cancel_track_extract(track_key: String) -> Result<bool, String> {
    if let Some(map) = ACTIVE_TRACK_EXTRACTS.get() {
        if let Ok(guard) = map.lock() {
            if let Some(ctrl) = guard.get(&track_key) {
                ctrl.cancelled
                    .store(true, std::sync::atomic::Ordering::SeqCst);
                if let Some(ref handle) = ctrl.abort_handle {
                    handle.abort();
                }
                return Ok(true);
            }
        }
    }
    Ok(false)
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
    // When extracting an .aac audio track, automatically mux into .m4a container
    let effective_target_path = if track_type == "audio"
        && target_path.to_lowercase().ends_with(".aac")
    {
        format!(
            "{}.m4a",
            &target_path[..target_path.len() - 4]
        )
    } else {
        target_path
    };

    let cancel_flag =
        std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));

    // Register task in global cancel registry
    if let Some(ref key) = track_key {
        let map = ACTIVE_TRACK_EXTRACTS.get_or_init(|| {
            std::sync::Mutex::new(std::collections::HashMap::new())
        });
        if let Ok(mut guard) = map.lock() {
            guard.insert(
                key.clone(),
                ActiveExtractControl {
                    cancelled: cancel_flag.clone(),
                    abort_handle: None,
                },
            );
        }
    }
    let _guard = ExtractGuard {
        key: track_key.clone(),
    };

    emit_extract_progress(&app, track_key.as_ref(), 0.0, "running");

    // Determine total duration for accurate progress percentage calculation
    let resolved_duration = match duration_sec {
        Some(d) if d.is_finite() && d > 0.1 => Some(d),
        _ => state
            .mpv
            .get_property_double("duration")
            .ok()
            .filter(|d| d.is_finite() && *d > 0.1),
    };

    // Resolve bundled ffmpeg executable path
    let ffmpeg_path = match resolve_ffmpeg_path() {
        Ok(p) => p,
        Err(e) => {
            emit_extract_progress(&app, track_key.as_ref(), 0.0, "error");
            return Err(e);
        }
    };

    // Create parent directory if missing
    if let Some(parent) =
        std::path::Path::new(&effective_target_path)
            .parent()
    {
        let _ = std::fs::create_dir_all(parent);
    }

    // 1. Check external file: if track already comes from an external file
    if let Some(ref ext_path) = external_filename {
        if !ext_path.is_empty() {
            let resolved = resolve_external_subtitle_path(ext_path, &video_path)
                .unwrap_or_else(|| std::path::PathBuf::from(ext_path));
            if resolved.exists() {
                let resolved_str = resolved.to_string_lossy().to_string();
                // If source file is aac and target container is m4a — remux via FFmpeg
                if resolved_str
                    .to_lowercase()
                    .ends_with(".aac")
                    && effective_target_path
                        .to_lowercase()
                        .ends_with(".m4a")
                {
                    let args = vec![
                        "-y".to_string(),
                        "-i".to_string(),
                        resolved_str.clone(),
                        "-c".to_string(),
                        "copy".to_string(),
                        effective_target_path.clone(),
                    ];
                    if let Ok((true, _)) = run_ffmpeg_with_progress(
                        &ffmpeg_path,
                        &args,
                        60,
                        &app,
                        track_key.as_ref(),
                        resolved_duration,
                        &cancel_flag,
                        &effective_target_path,
                    )
                    .await
                    {
                        emit_extract_progress(&app, track_key.as_ref(), 100.0, "completed");
                        return Ok(effective_target_path);
                    }
                    if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
                        return Err("Извлечение дорожки отменено пользователем.".to_string());
                    }
                }

                if let Err(e) = std::fs::copy(&resolved, &effective_target_path) {
                    emit_extract_progress(&app, track_key.as_ref(), 0.0, "error");
                    return Err(format!(
                        "Ошибка копирования внешнего файла: {}",
                        e
                    ));
                }
                emit_extract_progress(&app, track_key.as_ref(), 100.0, "completed");
                return Ok(effective_target_path);
            } else {
                emit_extract_progress(&app, track_key.as_ref(), 0.0, "error");
                return Err(format!(
                    "Файл внешней дорожки не найден: {}",
                    ext_path
                ));
            }
        }
    }

    // 2. Check local video file (unless it is an http/https network stream)
    let is_remote = video_path.starts_with("http://")
        || video_path.starts_with("https://");
    if !is_remote {
        let vpath = std::path::Path::new(&video_path);
        if !vpath.exists() {
            emit_extract_progress(&app, track_key.as_ref(), 0.0, "error");
            return Err(format!(
                "Исходный видеофайл не найден: {}",
                video_path
            ));
        }
    }

    // FFmpeg stream specifier: use exact ff_index (if available), otherwise type:index
    let stream_specifier = if let Some(ffi) = ff_index {
        if ffi > 0 || (ffi == 0 && track_type != "sub") {
            format!("0:{}", ffi)
        } else if track_type == "audio" {
            format!("0:a:{}", track_index.max(0))
        } else {
            format!("0:s:{}", track_index.max(0))
        }
    } else if track_type == "audio" {
        format!("0:a:{}", track_index.max(0))
    } else {
        format!("0:s:{}", track_index.max(0))
    };

    // Attempt 1: Direct stream copy (-c copy)
    let copy_args = vec![
        "-y".to_string(),
        "-i".to_string(),
        video_path.clone(),
        "-map".to_string(),
        stream_specifier.clone(),
        "-c".to_string(),
        "copy".to_string(),
        effective_target_path.clone(),
    ];

    let (mut success, mut err_log) = run_ffmpeg_with_progress(
        &ffmpeg_path,
        &copy_args,
        120,
        &app,
        track_key.as_ref(),
        resolved_duration,
        &cancel_flag,
        &effective_target_path,
    )
    .await?;

    // Attempt 2 (Fallback): If direct stream copy failed,
    // try extracting with automatic FFmpeg conversion
    if !success {
        let retry_args = vec![
            "-y".to_string(),
            "-i".to_string(),
            video_path.clone(),
            "-map".to_string(),
            stream_specifier,
            "-threads".to_string(),
            "0".to_string(),
            effective_target_path.clone(),
        ];
        match run_ffmpeg_with_progress(
            &ffmpeg_path,
            &retry_args,
            180,
            &app,
            track_key.as_ref(),
            resolved_duration,
            &cancel_flag,
            &effective_target_path,
        )
        .await
        {
            Ok((retry_success, retry_err)) => {
                success = retry_success;
                if !retry_err.is_empty() {
                    err_log = retry_err;
                }
            }
            Err(e) => return Err(e),
        }
    }

    if !success {
        emit_extract_progress(&app, track_key.as_ref(), 0.0, "error");
        let last_err = err_log
            .lines()
            .rev()
            .find(|l| {
                l.contains("Error")
                    || l.contains("error")
                    || l.contains("Invalid")
                    || l.contains("Could not")
            })
            .unwrap_or(
                "Неизвестная ошибка извлечения потока \
                 через FFmpeg",
            );
        return Err(format!("Ошибка FFmpeg: {}", last_err));
    }

    emit_extract_progress(&app, track_key.as_ref(), 100.0, "completed");
    Ok(effective_target_path)
}

// ─── Internal Track Detection Algorithms ──────────────────

/// Season and episode identifier for matching videos with external tracks.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
struct EpisodeKey {
    season: Option<u32>,
    episode: u32,
}

/// Extracts season and episode identifier from a filename.
/// Supports patterns: sXXeYY, sXX.eYY, XXxYY, epXX, eXX, and isolated episode numbers.
fn extract_episode_key(
    name: &str,
) -> Option<EpisodeKey> {
    let s = name.to_lowercase();
    let bytes = s.as_bytes();
    let len = bytes.len();

    // 1. Pattern sXXeYY / sXX.eYY / sXX_eYY
    let mut i = 0;
    while i < len {
        if bytes[i] == b's' {
            let mut j = i + 1;
            while j < len && bytes[j].is_ascii_digit() {
                j += 1;
            }
            let season_digits = &s[(i + 1)..j];
            if !season_digits.is_empty()
                && season_digits.len() <= 3
            {
                let mut k = j;
                if k < len
                    && matches!(
                        bytes[k],
                        b'.' | b'_' | b'-' | b' '
                    )
                {
                    k += 1;
                }
                if k < len && bytes[k] == b'e' {
                    let mut m = k + 1;
                    while m < len
                        && bytes[m].is_ascii_digit()
                    {
                        m += 1;
                    }
                    let ep_digits = &s[(k + 1)..m];
                    if !ep_digits.is_empty()
                        && ep_digits.len() <= 4
                    {
                        let boundary_ok = m == len
                            || !bytes[m]
                                .is_ascii_alphabetic();
                        if boundary_ok {
                            if let (
                                Ok(season),
                                Ok(episode),
                            ) = (
                                season_digits
                                    .parse::<u32>(),
                                ep_digits.parse::<u32>(),
                            ) {
                                return Some(EpisodeKey {
                                    season: Some(season),
                                    episode,
                                });
                            }
                        }
                    }
                }
            }
        }
        i += 1;
    }

    // 2. Pattern XXxYY (e.g., 01x05)
    i = 0;
    while i < len {
        if bytes[i] == b'x' && i > 0 {
            let mut j = i;
            while j > 0 && bytes[j - 1].is_ascii_digit()
            {
                j -= 1;
            }
            let season_digits = &s[j..i];
            if !season_digits.is_empty()
                && season_digits.len() <= 2
            {
                let mut k = i + 1;
                while k < len
                    && bytes[k].is_ascii_digit()
                {
                    k += 1;
                }
                let ep_digits = &s[(i + 1)..k];
                if !ep_digits.is_empty()
                    && ep_digits.len() <= 4
                {
                    let boundary_left = j == 0
                        || !bytes[j - 1]
                            .is_ascii_alphabetic();
                    let boundary_right = k == len
                        || !bytes[k].is_ascii_alphabetic();
                    if boundary_left && boundary_right {
                        if let (Ok(season), Ok(episode)) = (
                            season_digits.parse::<u32>(),
                            ep_digits.parse::<u32>(),
                        ) {
                            return Some(EpisodeKey {
                                season: Some(season),
                                episode,
                            });
                        }
                    }
                }
            }
        }
        i += 1;
    }

    // 3. Pattern epXX or eXX (e.g., ep05 or e05)
    i = 0;
    while i < len {
        let is_e = bytes[i] == b'e';
        let is_ep = bytes[i] == b'e'
            && i + 1 < len
            && bytes[i + 1] == b'p';
        if is_e || is_ep {
            let boundary_left = i == 0
                || !bytes[i - 1].is_ascii_alphanumeric();
            if boundary_left {
                let offset = if is_ep { 2 } else { 1 };
                let mut j = i + offset;
                while j < len
                    && bytes[j].is_ascii_digit()
                {
                    j += 1;
                }
                let ep_digits = &s[(i + offset)..j];
                if !ep_digits.is_empty()
                    && ep_digits.len() <= 4
                {
                    let boundary_right = j == len
                        || !bytes[j].is_ascii_alphabetic();
                    if boundary_right {
                        if let Ok(episode) =
                            ep_digits.parse::<u32>()
                        {
                            return Some(EpisodeKey {
                                season: None,
                                episode,
                            });
                        }
                    }
                }
            }
        }
        i += 1;
    }

    // 4. Pattern of isolated episode number in brackets [05] or spaces " - 05 "
    i = 0;
    while i < len {
        if (bytes[i] == b'['
            || (i > 0
                && bytes[i - 1] == b'-'
                && bytes[i] == b' '))
            && i + 1 < len
        {
            let start = i + 1;
            let mut j = start;
            while j < len && bytes[j].is_ascii_digit() {
                j += 1;
            }
            let digits = &s[start..j];
            if !digits.is_empty() && digits.len() <= 4 {
                let is_bracket = bytes[i] == b'['
                    && j < len
                    && bytes[j] == b']';
                let is_dash = bytes[i] == b' '
                    && j < len
                    && (bytes[j] == b' '
                        || bytes[j] == b'['
                        || bytes[j] == b'.');
                if is_bracket || is_dash {
                    if let Ok(episode) =
                        digits.parse::<u32>()
                    {
                        return Some(EpisodeKey {
                            season: None,
                            episode,
                        });
                    }
                }
            }
        }
        i += 1;
    }

    None
}

/// Matches a track name against the current video file.
/// Ensures strict episode binding: tracks from other episodes are rejected.
fn is_track_matching_video(
    video_stem: &str,
    track_stem: &str,
) -> bool {
    let v_lower = video_stem.to_lowercase();
    let t_lower = track_stem.to_lowercase();

    // Quick check: exact match or track starts with video name
    if t_lower == v_lower
        || t_lower.starts_with(&v_lower)
    {
        return true;
    }

    // Reverse check: video name starts with track name (if video has quality/rip tags appended)
    if v_lower.starts_with(&t_lower)
        && t_lower.len() >= 4
    {
        return true;
    }

    let v_ep = extract_episode_key(&v_lower);
    let t_ep = extract_episode_key(&t_lower);

    match (v_ep, t_ep) {
        (Some(ve), Some(te)) => {
            if let (Some(vs), Some(ts)) =
                (ve.season, te.season)
            {
                vs == ts && ve.episode == te.episode
            } else {
                ve.episode == te.episode
            }
        }
        (Some(_), None) => {
            t_lower.contains(&v_lower)
                || (v_lower.contains(&t_lower)
                    && t_lower.len() >= 4)
        }
        (None, Some(_)) => false,
        (None, None) => {
            t_lower.contains(&v_lower)
                || (v_lower.contains(&t_lower)
                    && t_lower.len() >= 4)
        }
    }
}

// ─── External Track Scan Cache ──────────────────────────

/// Scan result for a specific video, checking mtime of parent and direct subdirectories.
///
/// Lists are already filtered by video name; a sibling episode cannot reuse
/// this cache. Dependency checks run without holding the cache mutex.
#[derive(Clone)]
struct ExternalScanCache {
    video_path: PathBuf,
    dir: PathBuf,
    subdir_mtimes: Vec<(PathBuf, Option<SystemTime>)>,
    mtime: Option<SystemTime>,
    audio: Vec<PathBuf>,
    subtitles: Vec<PathBuf>,
}

static EXTERNAL_SCAN_CACHE: OnceLock<
    Mutex<Option<ExternalScanCache>>,
> = OnceLock::new();

/// Global serialization of the external track addition phase.
///
/// Background `open_file` task and `load_external_tracks_for_file` from
/// frontend can run in parallel for the same file. Without a mutex, both
/// sides would see an empty `track-list` and add duplicates.
/// Directory scanning does not hold the mutex (read-only).
static EXTERNAL_LOAD_LOCK: OnceLock<Mutex<()>> =
    OnceLock::new();

/// Forces reset of the external track scan cache (e.g., when enabling auto-load on the fly).
pub fn invalidate_external_scan_cache() {
    if let Some(lock) = EXTERNAL_SCAN_CACHE.get() {
        if let Ok(mut slot) = lock.lock() {
            *slot = None;
        }
    }
}

/// Only the loaded target may receive tracks, including post-load aid/sid restoration.
fn task_still_current(
    mpv: &MpvManager,
    video_path: &Path,
    _prev_path: &str,
    generation: Option<u64>,
) -> bool {
    if generation.is_some_and(|g| current_open_generation() != g) { return false; }
    let current = mpv.get_property_string("path").unwrap_or_default();
    !current.is_empty() && super::background_io::same_path(&current, &video_path.to_string_lossy())
}

/// External track scan with parent-directory mtime cache.
///
/// Cache miss — full scan; hit — clone of two vectors without a single
/// disk access other than one `metadata()` call to check mtime.
fn cached_scan_external_tracks(
    video_path: &Path,
    keep_reading: &mut impl FnMut() -> bool,
) -> Option<(Vec<PathBuf>, Vec<PathBuf>)> {
    let parent = match video_path.parent() {
        Some(p) => p.to_path_buf(),
        None => return Some((Vec::new(), Vec::new())),
    };
    let mtime = dir_mtime(&parent);
    let cache_lock = EXTERNAL_SCAN_CACHE
        .get_or_init(|| Mutex::new(None));
    let cached = cache_lock.lock().ok().and_then(|slot| slot.as_ref()
        .filter(|cache| cache.video_path == video_path && cache.dir == parent && cache.mtime == mtime)
        .cloned());
    if let Some(cache) = cached {
        let mut fresh = true;
        for (subdir, modified) in &cache.subdir_mtimes {
            if !keep_reading() { return None; }
            if dir_mtime(subdir) != *modified { fresh = false; break; }
        }
        if fresh { return Some((cache.audio, cache.subtitles)); }
    }
    let (audio, subtitles, subdir_mtimes) = scan_external_tracks(video_path, keep_reading)?;
    if let Ok(mut slot) = cache_lock.lock() {
        *slot = Some(ExternalScanCache {
            video_path: video_path.to_path_buf(),
            subdir_mtimes,
            dir: parent,
            mtime,
            audio: audio.clone(),
            subtitles: subtitles.clone(),
        });
    }
    Some((audio, subtitles))
}

type ExternalTrackScan = (Vec<PathBuf>, Vec<PathBuf>, Vec<(PathBuf, Option<SystemTime>)>);

fn scan_external_tracks(
    video_path: &std::path::Path,
    keep_reading: &mut impl FnMut() -> bool,
) -> Option<ExternalTrackScan> {
    let mut audio_files = Vec::new();
    let mut subtitle_files = Vec::new();
    let mut subdir_mtimes = Vec::new();

    let parent = match video_path.parent() {
        Some(p) => p,
        None => return Some((audio_files, subtitle_files, subdir_mtimes)),
    };

    // Lowercase video filename: same directory => matching
    // names uniquely identify the file without canonicalize on write.
    let video_file_lower = video_path
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let video_stem = match video_path
        .file_stem()
        .and_then(|s| s.to_str())
    {
        Some(s) => s,
        None => return Some((audio_files, subtitle_files, subdir_mtimes)),
    };

    // Single pass over directory instead of per-file stat syscalls.
    let listing = list_folder_while(parent, keep_reading)?;
    let mut direct_subdirs = Vec::new();

    // 1. Level 0: directory alongside the video file
    for entry in listing.entries.iter().filter(|e| e.is_file) {
        if !video_file_lower.is_empty()
            && entry.file_name_lower == video_file_lower
        {
            continue;
        }

        if let Some(ext) = entry.extension_lower.as_deref() {
            let track_stem = Path::new(&entry.file_name)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            if is_track_matching_video(
                video_stem, track_stem,
            ) {
                if is_audio_extension(ext) {
                    audio_files.push(entry.path.clone());
                } else if is_subtitle_extension(ext) {
                    subtitle_files.push(entry.path.clone());
                }
            }
        }
    }
    for entry in listing.entries.iter().filter(|e| e.is_dir) {
        direct_subdirs.push(entry.path.clone());
    }

    // 2. Level 1: direct subdirectories (e.g., Subs, Audio, Subtitles, etc.), no deeper recursion
    for subdir in direct_subdirs {
        if !keep_reading() { return None; }
        subdir_mtimes.push((subdir.clone(), dir_mtime(&subdir)));
        for entry in list_folder_while(&subdir, keep_reading)?
            .entries
            .iter()
            .filter(|e| e.is_file)
        {
            if let Some(ext) = entry.extension_lower.as_deref()
            {
                let track_stem = Path::new(&entry.file_name)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("");
                if is_track_matching_video(
                    video_stem, track_stem,
                ) {
                    if is_audio_extension(ext) {
                        audio_files.push(entry.path.clone());
                    } else if is_subtitle_extension(ext) {
                        subtitle_files.push(entry.path.clone());
                    }
                }
            }
        }
    }

    // Sort using natural order (Natural Sort)
    audio_files.sort_by(|a, b| {
        let na = a
            .file_name()
            .unwrap_or_default()
            .to_string_lossy();
        let nb = b
            .file_name()
            .unwrap_or_default()
            .to_string_lossy();
        natural_cmp(&na, &nb)
    });
    subtitle_files.sort_by(|a, b| {
        let na = a
            .file_name()
            .unwrap_or_default()
            .to_string_lossy();
        let nb = b
            .file_name()
            .unwrap_or_default()
            .to_string_lossy();
        natural_cmp(&na, &nb)
    });

    Some((audio_files, subtitle_files, subdir_mtimes))
}

/// Internal auto-load helper for external audio and subtitle tracks.
///
/// Accepts a ready `&MpvManager` (rather than full `PlayerState`) so it can be called
/// from the background file-open thread. Flags are read once by the caller;
/// directory scan comes from the mtime cache (`cached_scan_external_tracks`).
/// `generation` + `prev_path` guard against mixing tracks into the wrong file
/// (see `task_still_current`); addition phase is serialized by a global
/// mutex against duplicates on parallel calls.
pub fn load_external_tracks_internal(
    mpv: &Arc<MpvManager>,
    video_path: &std::path::Path,
    auto_select_audio: bool,
    generation: Option<u64>,
    prev_path: &str,
) -> Result<(), String> {
    if !task_still_current(mpv, video_path, prev_path, generation) {
        return Ok(());
    }
    let target = video_path.to_string_lossy();
    let mut scan_gate = generation.map(|g| super::background_io::ScanGate::new(mpv, &target, "", g));
    let mut keep_reading = || scan_gate.as_mut().is_none_or(|gate| gate.keep_reading());
    let Some((audio_files, subtitle_files)) =
        cached_scan_external_tracks(video_path, &mut keep_reading) else { return Ok(()); };

    if audio_files.is_empty()
        && subtitle_files.is_empty()
    {
        return Ok(());
    }

    let _guard = EXTERNAL_LOAD_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .ok();
    // Re-check under mutex: while waiting in queue,
    // the file may have already been switched.
    if !task_still_current(mpv, video_path, prev_path, generation) {
        return Ok(());
    }

    // Remember currently active audio and subtitle tracks before adding external files
    let original_aid = mpv
        .get_property_string("aid")
        .unwrap_or_default();
    let original_sid = mpv
        .get_property_string("sid")
        .unwrap_or_default();

    // Collect already loaded external files to prevent duplicate loading
    let track_count = mpv
        .get_property_double("track-list/count")
        .unwrap_or(0.0) as i64;
    let mut existing_external_files = HashSet::new();
    for i in 0..track_count {
        if let Ok(ext_fn) =
            mpv.get_property_string(&format!(
                "track-list/{}/external-filename",
                i
            ))
        {
            if !ext_fn.is_empty() {
                let norm = ext_fn
                    .replace('\\', "/")
                    .to_lowercase();
                existing_external_files.insert(norm);
            }
        }
    }

    let mut newly_added_audio = false;

    // Load discovered external audio tracks
    for audio_path in audio_files {
        if !keep_reading() { return Ok(()); }
        let _transition = super::dir_scan::lock_open_transition()?;
        if !task_still_current(mpv, video_path, prev_path, generation) { return Ok(()); }
        let path_str = audio_path.to_string_lossy();
        let safe_path = escape_mpv_path(&path_str);
        let norm_path = safe_path.to_lowercase();

        if !existing_external_files.contains(&norm_path) {
            let cmd = format!(
                "audio-add \"{}\" auto",
                safe_path
            );
            if let Err(e) = mpv.command(&cmd) {
                eprintln!(
                    "Не удалось подключить внешнюю \
                    аудиодорожку {}: {}",
                    path_str, e
                );
                crate::logging::log_warn(
                    "tracks",
                    &format!("Не удалось подключить внешнюю аудиодорожку {path_str}: {e}"),
                );
            } else {
                existing_external_files
                    .insert(norm_path);
                newly_added_audio = true;
            }
        }
    }

    // When an external audio track is loaded:
    // If auto-select is OFF (default), forcibly restore the original video's audio track.
    // If auto-select is ON, switch to the last external track.
    if newly_added_audio {
        let _transition = super::dir_scan::lock_open_transition()?;
        if !task_still_current(mpv, video_path, "", generation) { return Ok(()); }
        if !auto_select_audio {
            if !original_aid.is_empty() {
                if let Err(err) = mpv.set_aid_string_synced(&original_aid) {
                    crate::logging::log_warn(
                        "tracks",
                        &format!("Failed to restore original audio track '{original_aid}': {err}"),
                    );
                }
            }
        } else {
            // Switch to the loaded audio track (last added ID in track-list)
            let updated_count = mpv
                .get_property_double("track-list/count")
                .unwrap_or(0.0) as i64;
            for i in (0..updated_count).rev() {
                let t_type = mpv
                    .get_property_string(&format!(
                        "track-list/{}/type",
                        i
                    ))
                    .unwrap_or_default();
                if t_type == "audio" {
                    if let Ok(id) = mpv
                        .get_property_double(&format!(
                            "track-list/{}/id",
                            i
                        ))
                    {
                        if let Err(err) = mpv.set_audio_track_synced(id as i64) {
                            crate::logging::log_warn(
                                "tracks",
                                &format!("Failed to auto-select external audio track id={}: {err}", id as i64),
                            );
                        }
                        break;
                    }
                }
            }
        }
    }

    let mut newly_added_sub = false;

    // Load discovered external subtitles with "auto" flag (without forcing activation)
    for sub_path in subtitle_files {
        if !keep_reading() { return Ok(()); }
        let _transition = super::dir_scan::lock_open_transition()?;
        if !task_still_current(mpv, video_path, prev_path, generation) { return Ok(()); }
        let path_str = sub_path.to_string_lossy();
        let safe_path = escape_mpv_path(&path_str);
        let norm_path = safe_path.to_lowercase();

        if !existing_external_files.contains(&norm_path) {
            let cmd = format!(
                "sub-add \"{}\" auto",
                safe_path
            );
            if let Err(e) = mpv.command(&cmd) {
                eprintln!(
                    "Не удалось подключить внешние \
                    субтитры {}: {}",
                    path_str, e
                );
                crate::logging::log_warn(
                    "tracks",
                    &format!("Не удалось подключить внешние субтитры {path_str}: {e}"),
                );
            } else {
                existing_external_files
                    .insert(norm_path);
                newly_added_sub = true;
            }
        }
    }

    // Ensure loading external subtitles does not alter or force-enable subtitles:
    // preserve the original subtitle selection state (including "no").
    if newly_added_sub && !original_sid.is_empty() {
        let _transition = super::dir_scan::lock_open_transition()?;
        if !task_still_current(mpv, video_path, "", generation) { return Ok(()); }
        let current_sid = mpv
            .get_property_string("sid")
            .unwrap_or_default();
        if current_sid != original_sid {
            let _ = mpv.set_property_string(
                "sid",
                &original_sid,
            );
        }
    }

    Ok(())
}

// ─── Interactive Subtitle Search (Searchable Subtitles) ───
/// Chooses the optimal sequence of `(output_codec, muxer_format, parse_as_ass)` pairs
/// for extracting an embedded subtitle track via FFmpeg based on its codec.
fn subtitle_extraction_strategies(
    codec: &str,
    is_mkv_family: bool,
) -> Vec<(&'static str, &'static str, bool)> {
    let c = codec.to_ascii_lowercase();
    if c.contains("ass") || c.contains("ssa") {
        // Native ASS/SSA: fast copy with styles first, then rebuild.
        return vec![("copy", "ass", true), ("ass", "ass", true), ("srt", "srt", false)];
    }
    if c.contains("srt") || c.contains("subrip") {
        // Native SRT: copy first, then rebuild.
        return vec![("copy", "srt", false), ("srt", "srt", false), ("ass", "ass", true)];
    }
    if c.contains("webvtt") || c.contains("vtt") {
        // WebVTT (WebM / HLS / MP4): copy preserves <v Speaker> and tags, then SRT/ASS.
        return vec![("copy", "webvtt", false), ("srt", "srt", false), ("ass", "ass", true)];
    }
    if c.contains("mov_text")
        || c.contains("tx3g")
        || c.contains("ttml")
        || c.contains("sami")
        || c.contains("realtext")
        || c.contains("jacosub")
        || c.contains("subviewer")
    {
        // Container and rich text codecs (MP4/MOV/3GP, etc.): -c:s copy is incompatible
        // with ASS/SRT muxers, so transcode directly (ASS first to preserve tags).
        return vec![("ass", "ass", true), ("srt", "srt", false)];
    }
    if !c.is_empty() {
        // Other text/broadcast codecs (eia_608, dvb_teletext, microdvd, mpl2, text, arib, etc.):
        // direct conversion to SRT, then fallback to ASS.
        return vec![("srt", "srt", false), ("ass", "ass", true)];
    }
    if is_mkv_family {
        vec![("copy", "ass", true), ("copy", "srt", false), ("ass", "ass", true), ("srt", "srt", false)]
    } else {
        vec![("srt", "srt", false), ("ass", "ass", true), ("copy", "srt", false)]
    }
}

/// Launches bundled FFmpeg to extract or transcode subtitles to stdout.
async fn run_ffmpeg_subtitle_extract<F>(
    ffmpeg_path: &Path,
    input_path: &str,
    map_spec: Option<&str>,
    codec_opt: &str,
    fmt_opt: &str,
    parse_as_ass: bool,
    cancelled: &F,
    analysis_guard: std::sync::Arc<tokio::sync::OwnedMutexGuard<()>>,
) -> Result<Vec<SubtitleLineInfo>, String>
where
    F: Fn() -> bool,
{
    let mut cmd = tokio::process::Command::new(ffmpeg_path);
    cmd.args(["-y", "-loglevel", "error", "-i", input_path]);
    if let Some(spec) = map_spec {
        cmd.args(["-map", spec]);
    }
    cmd.args(["-vn", "-an", "-dn", "-c:s", codec_opt, "-f", fmt_opt, "-"]);
    cmd.kill_on_drop(true);
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = subtitle_io::output(
        &mut cmd,
        MAX_SUBTITLE_STDOUT_BYTES,
        std::time::Duration::from_secs(45),
        cancelled,
        analysis_guard,
    )
    .await?;

    if output.status.success() && !output.stdout.is_empty() {
        if output.stdout.len() > MAX_SUBTITLE_STDOUT_BYTES {
            eprintln!(
                "[L-MPV] Поток субтитров превышает лимит {} байт для формата {}",
                MAX_SUBTITLE_STDOUT_BYTES, fmt_opt
            );
            crate::logging::log_warn(
                "tracks",
                &format!(
                    "Поток субтитров превышает лимит {MAX_SUBTITLE_STDOUT_BYTES} байт для формата {fmt_opt}, дорожка пропущена"
                ),
            );
            return Ok(Vec::new());
        }
        let text = decode_subtitle_bytes(&output.stdout);
        let parsed = if parse_as_ass {
            parse_ass(&text)
        } else {
            parse_srt_or_vtt(&text)
        };
        return Ok(parsed);
    }

    if !output.status.success() {
        let err_msg = String::from_utf8_lossy(&output.stderr);
        if !err_msg.trim().is_empty() {
            eprintln!(
                "[L-MPV] FFmpeg вернул ошибку при извлечении субтитров ({} -c:s {}, map {:?}): {}",
                fmt_opt, codec_opt, map_spec, err_msg.trim()
            );
            crate::logging::log_warn(
                "tracks",
                &format!(
                    "FFmpeg вернул ошибку при извлечении субтитров ({fmt_opt} -c:s {codec_opt}): {}",
                    err_msg.trim()
                ),
            );
        } else {
            crate::logging::log_warn_throttled(
                "tracks",
                &format!(
                    "FFmpeg subtitle extract exited {:?} with empty stderr ({fmt_opt} -c:s {codec_opt})",
                    output.status.code(),
                ),
                300,
            );
        }
    }
    Ok(Vec::new())
}

// Parsing, decoding, and cleanup live in `super::subtitles`
// so the exact same logic serves both FFmpeg extraction
// and reading `sub-lines` from mpv memory without copy drift.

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
    let generation = SUBTITLE_ANALYSIS_GENERATION.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    // Only one resource budget is live at a time. A replacement request cancels
    // FFmpeg cooperatively; superseded queued requests never start extraction.
    let _analysis = std::sync::Arc::new(SUBTITLE_ANALYSIS_LOCK
        .get_or_init(|| std::sync::Arc::new(tokio::sync::Mutex::new(())))
        .clone().lock_owned().await);
    if SUBTITLE_ANALYSIS_GENERATION.load(std::sync::atomic::Ordering::SeqCst) != generation {
        return Err("Subtitle extraction cancelled".into());
    }
    // 1. Get media file path
    let video_path_str = state.mpv.get_property_string("path").unwrap_or_default();

    let cancelled = || SUBTITLE_ANALYSIS_GENERATION.load(std::sync::atomic::Ordering::SeqCst) != generation
        || !super::background_io::same_path(&state.mpv.get_property_string("path").unwrap_or_default(), &video_path_str);
    // 2. Get list of all tracks
    let all_tracks = get_tracks(state.clone())?;
    let sub_tracks: Vec<TrackInfo> = all_tracks.into_iter().filter(|t| t.track_type == "sub").collect();
    if sub_tracks.is_empty() {
        return Ok(Vec::new());
    }

    // 3. Determine target track
    let target_track = if let Some(tid) = track_id {
        sub_tracks.iter().find(|t| t.id == tid).cloned()
    } else {
        sub_tracks.iter().find(|t| t.selected).cloned().or_else(|| sub_tracks.first().cloned())
    };

    let target = match target_track {
        Some(t) => t,
        None => return Ok(Vec::new()),
    };

    // Disk cache of parsed subtitles (LRU up to 20 files)
    let cache_dir_opt = get_data_dir().ok().map(|d| d.join("cache").join("subtitles"));
    let target_file_path = if target.external && !target.external_filename.is_empty() {
        resolve_external_subtitle_path(&target.external_filename, &video_path_str)
            .unwrap_or_else(|| std::path::PathBuf::from(&target.external_filename))
    } else {
        std::path::PathBuf::from(&video_path_str)
    };

    let cache_key_opt = if target_file_path.is_file() {
        if let Ok(meta) = std::fs::metadata(&target_file_path) {
            let size = meta.len();
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            Some(generate_subtitles_cache_key(
                &target_file_path.to_string_lossy(),
                size,
                mtime,
                target.id,
            ))
        } else {
            None
        }
    } else {
        None
    };

    if let (Some(ref cache_dir), Some(ref key)) = (&cache_dir_opt, &cache_key_opt) {
        if let Some(cached_lines) = read_subtitles_cache(cache_dir, key) {
            // Guard against corrupted cache: if file is longer than 2 minutes, but cache has <= 10 cues,
            // treat cache as an incomplete playhead fragment and re-scan.
            let duration = state.mpv.get_property_double("duration").unwrap_or(0.0);
            if duration <= 120.0 || cached_lines.len() > 10 {
                return Ok(cached_lines);
            }
        }
    }

    // 4. If track is external — read file directly from disk.
    // Path from mpv may be relative: look alongside the video file.
    // Decode with encoding detection (UTF-8/UTF-16/windows-1251).
    if target.external {
        if target.external_filename.is_empty() {
            return Err("Файл внешних субтитров не указан".to_string());
        }
        let ext_path_opt = resolve_external_subtitle_path(
            &target.external_filename,
            &video_path_str,
        );
        // External track file disappeared from disk: cannot continue —
        // FFmpeg by index would pull cues from an unrelated embedded track.
        if ext_path_opt.is_none() {
            return Err(format!(
                "Файл внешних субтитров не найден: {}",
                target.external_filename
            ));
        }
        if let Some(ext_path) = ext_path_opt {
            let bytes = subtitle_io::read_file(&ext_path, MAX_SUBTITLE_STDOUT_BYTES).await?;
            if cancelled() { return Err("Subtitle extraction cancelled".into()); }
            let ext = ext_path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            if is_bitmap_subtitle(&target.codec, &ext) {
                return Err(
                    "Графические субтитры (PGS/VobSub/SUP): \
                     в них нет текстового слоя, распознавание \
                     (OCR) не поддерживается"
                        .to_string(),
                );
            }
            let content = decode_subtitle_bytes(&bytes);
            let mut parsed = if ext == "ass" || ext == "ssa" {
                parse_ass(&content)
            } else {
                parse_srt_or_vtt(&content)
            };
            // If extension is not ASS, but content has ASS/SSA markup — try parsing as ASS.
            if parsed.is_empty()
                && ext != "ass"
                && ext != "ssa"
                && (content.contains("[Script Info]") || content.contains("Dialogue:"))
            {
                parsed = parse_ass(&content);
            }
            // If external file is in a rare text format (.sub MicroDVD, .smi SAMI, .sbv, .stl, .rt, etc.),
            // convert it to standard SRT via bundled FFmpeg.
            if parsed.is_empty() {
                if let Ok(ffmpeg_path) = resolve_ffmpeg_path() {
                    let ext_str = ext_path.to_string_lossy().into_owned();
                    match run_ffmpeg_subtitle_extract(
                        &ffmpeg_path,
                        &ext_str,
                        None,
                        "srt",
                        "srt",
                        false,
                        &cancelled,
                        _analysis.clone(),
                    )
                    .await
                    {
                        Ok(converted) if !converted.is_empty() => parsed = converted,
                        Err(err)
                            if err == "Subtitle extraction cancelled"
                                || err == "Subtitle stream limit exceeded" =>
                        {
                            return Err(err);
                        }
                        Ok(_) => {}
                        Err(err) => {
                            crate::logging::log_warn_throttled(
                                "tracks",
                                &format!("rare subtitle format {ext_str} ffmpeg conversion failed: {err}"),
                                300,
                            );
                        }
                    }
                }
            }
            if !parsed.is_empty() {
                if let (Some(ref cache_dir), Some(ref key)) = (&cache_dir_opt, &cache_key_opt) {
                    write_subtitles_cache(cache_dir, key, &parsed);
                }
            }
            return Ok(parsed);
        }
    }

    // Image-based embedded tracks cannot be converted to text by FFmpeg —
    // skip heavy calls and go straight to the fallback source.
    let embedded_bitmap =
        !target.external && is_bitmap_subtitle(&target.codec, "");

    let vpath = std::path::Path::new(&video_path_str);

    // 5. Primary and ultra-fast source for MKV / WebM / MKA / MK3D:
    // direct lightweight Rust Matroska container parser (similar to Aegisub's algorithm).
    // Scans cluster headers and seeks past video frames,
    // extracting full subtitle text in ~50-150 ms even from 40-80 GB files.
    let lower_path = video_path_str.to_lowercase();
    let is_matroska_file = lower_path.ends_with(".mkv")
        || lower_path.ends_with(".webm")
        || lower_path.ends_with(".mka")
        || lower_path.ends_with(".mk3d");

    if !target.external && !embedded_bitmap && is_matroska_file && vpath.exists() && vpath.is_file() {
        let embedded_subs: Vec<&TrackInfo> =
            sub_tracks.iter().filter(|t| !t.external).collect();
        let embedded_sub_index = embedded_subs
            .iter()
            .position(|t| t.id == target.id)
            .unwrap_or(0);

        // Parsing runs in the blocking thread pool so disk I/O
        // does not occupy async runtime worker threads.
        let mkv_path = vpath.to_path_buf();
        let mkv_title = target.title.clone();
        let mkv_lang = target.lang.clone();
        let analysis = _analysis.clone();
        let mkv_result = tauri::async_runtime::spawn_blocking(move || {
            // A dropped IPC future must not admit another resource budget
            // while this non-abortable blocking parser is still running.
            let _analysis = analysis;
            let query = super::matroska::MatroskaTrackQuery {
                embedded_index: embedded_sub_index,
                title: &mkv_title,
                lang: &mkv_lang,
            };
            super::matroska::extract_matroska_subtitles(&mkv_path, &query)
        })
        .await
        .unwrap_or_else(|e| {
            Err(format!("Задача разбора Matroska аварийно завершилась: {}", e))
        });
        if cancelled() { return Err("Subtitle extraction cancelled".into()); }

        match mkv_result {
            Ok(lines) => {
                if !lines.is_empty() {
                    if let (Some(ref cache_dir), Some(ref key)) = (&cache_dir_opt, &cache_key_opt) {
                        write_subtitles_cache(cache_dir, key, &lines);
                    }
                    return Ok(lines);
                }
            }
            Err(err) => {
                eprintln!(
                    "[L-MPV MatroskaParser] Ошибка прямого извлечения MKV (fallback на FFmpeg): {}",
                    err
                );
                crate::logging::log_warn(
                    "tracks",
                    &format!("Ошибка прямого извлечения MKV, fallback на FFmpeg: {err}"),
                );
            }
        }
    }

    // 6. Universal FFmpeg source for all containers (MP4/MOV/M4V/AVI/TS/WMV/OGM/FLV, etc.)
    // or as fallback for non-standard MKV/WebM.
    if !target.external && !embedded_bitmap && vpath.exists() && vpath.is_file() {
        let ffmpeg_path = resolve_ffmpeg_path()?;

        // Index among embedded video file subtitles for the FFmpeg specifier
        let embedded_subs: Vec<&TrackInfo> =
            sub_tracks.iter().filter(|t| !t.external).collect();
        let embedded_sub_index = embedded_subs
            .iter()
            .position(|t| t.id == target.id)
            .unwrap_or(0);

        // Deduplicated list of specifiers:
        // 0:s:{embedded_sub_index} and exact 0:{ff_index} (when ff_index >= 0).
        let primary_spec = format!("0:s:{}", embedded_sub_index);
        let mut stream_specifiers = vec![primary_spec.clone()];
        if target.ff_index >= 0 {
            let exact_spec = format!("0:{}", target.ff_index);
            if exact_spec != primary_spec {
                stream_specifiers.push(exact_spec);
            }
        }

        let strategies = subtitle_extraction_strategies(&target.codec, is_matroska_file);
        for target_spec in &stream_specifiers {
            for &(codec_opt, fmt_opt, parse_as_ass) in &strategies {
                match run_ffmpeg_subtitle_extract(
                    &ffmpeg_path,
                    &video_path_str,
                    Some(target_spec),
                    codec_opt,
                    fmt_opt,
                    parse_as_ass,
                    &cancelled,
                    _analysis.clone(),
                )
                .await
                {
                    Ok(lines) if !lines.is_empty() => {
                        if let (Some(ref cache_dir), Some(ref key)) =
                            (&cache_dir_opt, &cache_key_opt)
                        {
                            write_subtitles_cache(cache_dir, key, &lines);
                        }
                        return Ok(lines);
                    }
                    Ok(_) => {}
                    Err(error)
                        if error == "Subtitle extraction cancelled"
                            || error == "Subtitle stream limit exceeded" =>
                    {
                        return Err(error);
                    }
                    Err(error) => {
                        // Keep trying strategies and specifiers; do not retry when limits are exceeded.
                        eprintln!(
                            "[L-MPV] Subtitle extraction ({fmt_opt} -c:s {codec_opt}, {target_spec}): {error}"
                        );
                        crate::logging::log_warn(
                            "tracks",
                            &format!(
                                "Subtitle extraction ({fmt_opt} -c:s {codec_opt}): {error}"
                            ),
                        );
                    }
                }
            }
        }
    }

    // 7. Fallback source: reading `sub-lines` from mpv memory (for streaming or network URLs).
    // Do not save this fragment to disk cache, since `sub-lines` contains
    // only cues around the current playback position.
    if let Ok(lines) = state.mpv.get_sub_lines("sub-lines") {
        if !lines.is_empty() {
            return Ok(lines);
        }
    }
    if let Ok(lines) = state.mpv.get_sub_lines("secondary-sub-lines") {
        if !lines.is_empty() {
            return Ok(lines);
        }
    }

    if is_bitmap_subtitle(&target.codec, "") {
        return Err(
            "Графические субтитры (PGS/VobSub/SUP): \
             в них нет текстового слоя, распознавание \
             (OCR) не поддерживается"
                .to_string(),
        );
    }

    crate::logging::log_warn(
        "tracks",
        &format!(
            "subtitle analysis yielded no cues (track id={} codec={} external={})",
            target.id, target.codec, target.external
        ),
    );
    Ok(Vec::new())
}

/// Returns parsed subtitle lines for the currently active track.
#[tauri::command]
pub async fn get_active_subtitle_lines(
    state: State<'_, PlayerState>,
) -> Result<Vec<SubtitleLineInfo>, String> {
    analyze_subtitle_track(state, None).await
}

#[cfg(test)]
mod external_cache_tests {
    use super::*;
    #[test]
    fn external_cache_is_scoped_to_video_and_invalidates_on_subfolder_changes() {
        let root = std::env::temp_dir().join(format!("lmpv-track-cache-{}", std::process::id()));
        let subs = root.join("Subs");
        std::fs::create_dir_all(&subs).unwrap();
        for name in ["Show.S01E01.mkv", "Show.S01E02.mkv", "Show.S01E01.aac", "Show.S01E02.aac"] {
            std::fs::write(root.join(name), []).unwrap();
        }
        std::fs::write(subs.join("Show.S01E01.srt"), []).unwrap();
        let first = root.join("Show.S01E01.mkv");
        let second = root.join("Show.S01E02.mkv");
        let (audio1, sub1) = cached_scan_external_tracks(&first, &mut || true).unwrap();
        let (audio2, sub2) = cached_scan_external_tracks(&second, &mut || true).unwrap();
        assert_eq!(audio1, vec![root.join("Show.S01E01.aac")]);
        assert_eq!(audio2, vec![root.join("Show.S01E02.aac")]);
        assert_eq!(sub1, vec![subs.join("Show.S01E01.srt")]);
        assert!(sub2.is_empty());
        cached_scan_external_tracks(&first, &mut || true).unwrap();
        let parent_mtime = dir_mtime(&root);
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::remove_file(subs.join("Show.S01E01.srt")).unwrap();
        std::fs::write(subs.join("Show.S01E01.vtt"), []).unwrap();
        assert_eq!(dir_mtime(&root), parent_mtime);
        let (_, subtitles) = cached_scan_external_tracks(&first, &mut || true).unwrap();
        std::fs::remove_dir_all(root).unwrap();
        assert_eq!(subtitles, vec![subs.join("Show.S01E01.vtt")]);
    }

    #[test]
    fn subtitle_strategies_cover_mp4_webm_ass_and_broadcast_codecs() {
        let mp4 = subtitle_extraction_strategies("mov_text", false);
        assert!(!mp4.iter().any(|&(c, _, _)| c == "copy"));
        assert_eq!(mp4[0], ("ass", "ass", true));
        assert_eq!(mp4[1], ("srt", "srt", false));

        let vtt = subtitle_extraction_strategies("webvtt", false);
        assert_eq!(vtt[0], ("copy", "webvtt", false));
        assert!(vtt.contains(&("srt", "srt", false)));

        let ass = subtitle_extraction_strategies("ass", true);
        assert_eq!(ass[0], ("copy", "ass", true));
        assert!(ass.contains(&("ass", "ass", true)));

        let srt = subtitle_extraction_strategies("subrip", true);
        assert_eq!(srt[0], ("copy", "srt", false));

        let cc = subtitle_extraction_strategies("eia_608", false);
        assert!(!cc.iter().any(|&(c, _, _)| c == "copy"));
        assert_eq!(cc[0], ("srt", "srt", false));
    }
}
