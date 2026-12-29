//! FFmpeg track export, progress reporting and cancellation.

use super::super::subtitles::resolve_external_subtitle_path;
use super::super::types::get_app_dir;
use crate::mpv_manager::MpvManager;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// Resolves path to the bundled or system FFmpeg executable.
pub(super) fn resolve_ffmpeg_path() -> Result<PathBuf, String> {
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
        if let Err(err) = app.emit(
            "track-extract-progress",
            TrackExtractProgress {
                track_key: key.clone(),
                progress: progress.clamp(0.0, 100.0),
                status: status.to_string(),
            },
        ) {
            crate::logging::log_warn(
                "tracks::extraction",
                &format!(
                    "Failed to emit track-extract-progress for '{}' ({}): {}",
                    key, status, err
                ),
            );
        }
    }
}

/// Removes an incomplete output file on timeout or cancellation, ignoring missing files.
fn cleanup_partial_target(target_path: &str) {
    if let Err(err) = std::fs::remove_file(target_path) {
        if err.kind() != std::io::ErrorKind::NotFound {
            crate::logging::log_warn(
                "tracks::extraction",
                &format!(
                    "Failed to remove partial extracted track '{}': {}",
                    target_path, err
                ),
            );
        }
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
        // Drain stderr as raw bytes in a separate task so non-UTF-8 FFmpeg diagnostics
        // never abort pipe draining or risk a buffer deadlock.
        let stderr_handle = tokio::spawn(async move {
            let mut raw = Vec::new();
            if let Some(mut err_pipe) = stderr {
                if let Err(err) = err_pipe.read_to_end(&mut raw).await {
                    crate::logging::log_warn(
                        "tracks::extraction",
                        &format!("Failed to read FFmpeg stderr stream: {}", err),
                    );
                }
            }
            String::from_utf8_lossy(&raw).into_owned()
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

    let outcome = tokio::time::timeout(std::time::Duration::from_secs(timeout_secs), task).await;

    set_active_extract_abort(track_key, None);

    match outcome {
        Err(_) => {
            abort_handle.abort();
            cleanup_partial_target(target_path);
            emit_extract_progress(app, track_key, 0.0, "error");
            Err(format!(
                "Время извлечения дорожки через FFmpeg истекло (таймаут {} сек). Процесс остановлен.",
                timeout_secs
            ))
        }
        Ok(Err(_join_err)) => {
            cleanup_partial_target(target_path);
            emit_extract_progress(app, track_key, 0.0, "cancelled");
            Err("Извлечение дорожки отменено пользователем.".to_string())
        }
        Ok(Ok(res)) => {
            if cancel_flag.load(Ordering::SeqCst) {
                cleanup_partial_target(target_path);
                emit_extract_progress(app, track_key, 0.0, "cancelled");
                return Err("Извлечение дорожки отменено пользователем.".to_string());
            }
            res
        }
    }
}

/// Cancels active track extraction by key.
pub(super) fn cancel(track_key: &str) -> Result<bool, String> {
    if let Some(map) = ACTIVE_TRACK_EXTRACTS.get() {
        if let Ok(guard) = map.lock() {
            if let Some(ctrl) = guard.get(track_key) {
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

pub(super) struct ExtractionRequest {
    pub video_path: String,
    pub track_type: String,
    pub track_index: i64,
    pub ff_index: Option<i64>,
    pub external_filename: Option<String>,
    pub target_path: String,
    pub track_key: Option<String>,
    pub duration_sec: Option<f64>,
}

/// Extracts an audio or subtitle track to a separate file using bundled FFmpeg.
pub(super) async fn extract(
    app: tauri::AppHandle,
    mpv: &MpvManager,
    request: ExtractionRequest,
) -> Result<String, String> {
    let ExtractionRequest {
        video_path,
        track_type,
        track_index,
        ff_index,
        external_filename,
        target_path,
        track_key,
        duration_sec,
    } = request;
    // When extracting an .aac audio track, automatically mux into .m4a container
    let effective_target_path =
        if track_type == "audio" && target_path.to_lowercase().ends_with(".aac") {
            format!("{}.m4a", &target_path[..target_path.len() - 4])
        } else {
            target_path
        };

    let cancel_flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));

    // Register task in global cancel registry
    if let Some(ref key) = track_key {
        let map = ACTIVE_TRACK_EXTRACTS
            .get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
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
        _ => mpv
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
    if let Some(parent) = std::path::Path::new(&effective_target_path).parent() {
        if !parent.as_os_str().is_empty() {
            if let Err(err) = std::fs::create_dir_all(parent) {
                crate::logging::log_warn(
                    "tracks::extraction",
                    &format!(
                        "Failed to create target directory '{}': {}",
                        parent.display(),
                        err
                    ),
                );
                emit_extract_progress(&app, track_key.as_ref(), 0.0, "error");
                return Err(format!(
                    "Не удалось создать целевой каталог '{}': {}",
                    parent.display(),
                    err
                ));
            }
        }
    }

    // 1. Check external file: if track already comes from an external file
    if let Some(ref ext_path) = external_filename {
        if !ext_path.is_empty() {
            let resolved = resolve_external_subtitle_path(ext_path, &video_path)
                .unwrap_or_else(|| std::path::PathBuf::from(ext_path));
            if resolved.exists() {
                let resolved_str = resolved.to_string_lossy().to_string();
                // If source file is aac and target container is m4a — remux via FFmpeg
                if resolved_str.to_lowercase().ends_with(".aac")
                    && effective_target_path.to_lowercase().ends_with(".m4a")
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
                    return Err(format!("Ошибка копирования внешнего файла: {}", e));
                }
                emit_extract_progress(&app, track_key.as_ref(), 100.0, "completed");
                return Ok(effective_target_path);
            } else {
                emit_extract_progress(&app, track_key.as_ref(), 0.0, "error");
                return Err(format!("Файл внешней дорожки не найден: {}", ext_path));
            }
        }
    }

    // 2. Check local video file (unless it is an http/https network stream)
    let is_remote = video_path.starts_with("http://") || video_path.starts_with("https://");
    if !is_remote {
        let vpath = std::path::Path::new(&video_path);
        if !vpath.exists() {
            emit_extract_progress(&app, track_key.as_ref(), 0.0, "error");
            return Err(format!("Исходный видеофайл не найден: {}", video_path));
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
