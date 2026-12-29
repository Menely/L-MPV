//! FFmpeg track export, progress reporting and cancellation.

use super::super::subtitles::resolve_external_subtitle_path;
use super::super::types::get_app_dir;
use crate::mpv_manager::MpvManager;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt};
use tokio::sync::Notify;

mod output;
use output::{ffmpeg_extension, read_stderr_tail, StagedOutput};

const CANCELLED_MESSAGE: &str = "Извлечение дорожки отменено пользователем.";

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

const RUNNING: u8 = 0;
const CANCELLED: u8 = 1;
const COMMITTING: u8 = 2;

#[derive(Default)]
struct ExtractControl {
    state: AtomicU8,
    cancelled: Notify,
}

impl ExtractControl {
    fn is_cancelled(&self) -> bool {
        self.state.load(Ordering::Acquire) == CANCELLED
    }

    fn cancel(&self) -> bool {
        if self
            .state
            .compare_exchange(RUNNING, CANCELLED, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return false;
        }
        self.cancelled.notify_one();
        true
    }

    fn begin_commit(&self) -> Result<(), String> {
        self.state
            .compare_exchange(RUNNING, COMMITTING, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| ())
            .map_err(|_| CANCELLED_MESSAGE.to_string())
    }
}

static ACTIVE_TRACK_EXTRACTS: OnceLock<Mutex<HashMap<String, Arc<ExtractControl>>>> =
    OnceLock::new();

struct ExtractGuard<'a>(Option<&'a str>);

impl<'a> ExtractGuard<'a> {
    fn register(key: Option<&'a str>, control: &Arc<ExtractControl>) -> Result<Self, String> {
        if let Some(key) = key {
            let map = ACTIVE_TRACK_EXTRACTS.get_or_init(|| Mutex::new(HashMap::new()));
            let mut active = map
                .lock()
                .map_err(|_| "Track extraction registry is unavailable")?;
            match active.entry(key.to_string()) {
                std::collections::hash_map::Entry::Vacant(slot) => {
                    slot.insert(control.clone());
                }
                std::collections::hash_map::Entry::Occupied(_) => {
                    return Err("Track extraction is already running".into())
                }
            }
        }
        Ok(Self(key))
    }
}

impl Drop for ExtractGuard<'_> {
    fn drop(&mut self) {
        if let Some(key) = self.0 {
            if let Some(map) = ACTIVE_TRACK_EXTRACTS.get() {
                if let Ok(mut active) = map.lock() {
                    active.remove(key);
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

/// Runs FFmpeg with bounded diagnostics. Cancellation waits for the child to
/// exit before its staged output can be removed, including on Windows.
#[allow(clippy::too_many_arguments)]
async fn run_ffmpeg_with_progress(
    ffmpeg_path: &Path,
    args: &[String],
    timeout_secs: u64,
    app: &tauri::AppHandle,
    track_key: Option<&String>,
    duration: Option<f64>,
    control: &ExtractControl,
    output: &Path,
) -> Result<(bool, String), String> {
    if control.is_cancelled() {
        return Err(CANCELLED_MESSAGE.into());
    }
    let mut cmd = tokio::process::Command::new(ffmpeg_path);
    cmd.args(["-nostats", "-progress", "pipe:1"]);
    cmd.args(args).arg(output);
    cmd.stdin(std::process::Stdio::null());
    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::piped());
    cmd.kill_on_drop(true);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start FFmpeg: {e}"))?;
    let stdout = child.stdout.take().ok_or("Missing FFmpeg progress pipe")?;
    let stderr = child
        .stderr
        .take()
        .ok_or("Missing FFmpeg diagnostics pipe")?;
    let mut pipe_tasks = tokio::task::JoinSet::new();
    pipe_tasks.spawn(async move { Some(read_stderr_tail(stderr).await) });
    let event_app = app.clone();
    let event_key = track_key.cloned();
    pipe_tasks.spawn(async move {
        let mut lines = tokio::io::BufReader::new(stdout).lines();
        let mut last_pct = 0.0;
        loop {
            let line = match lines.next_line().await {
                Ok(Some(line)) => line,
                Ok(None) => break,
                Err(error) => {
                    crate::logging::log_warn(
                        "tracks::extraction",
                        &format!("Failed to read progress: {error}"),
                    );
                    break;
                }
            };
            if let Some((secs, total)) = parse_ffmpeg_progress_secs(&line).zip(duration) {
                let pct = ((secs / total) * 100.0).clamp(1.0, 99.0);
                if pct >= last_pct + 0.5 {
                    last_pct = pct;
                    emit_extract_progress(&event_app, event_key.as_ref(), pct, "running");
                }
            }
        }
        None
    });

    use std::future::{poll_fn, Future};
    use std::pin::pin;
    use std::task::Poll;

    let outcome = {
        let run = async {
            let status = child
                .wait()
                .await
                .map_err(|e| format!("Failed to wait for FFmpeg: {e}"))?;
            let mut diagnostic = String::new();
            while let Some(joined) = pipe_tasks.join_next().await {
                if let Ok(Some(message)) = joined {
                    diagnostic = message;
                }
            }
            Ok((status.success(), diagnostic))
        };
        let mut run = pin!(tokio::time::timeout(Duration::from_secs(timeout_secs), run));
        let mut cancelled = pin!(control.cancelled.notified());
        poll_fn(|cx| {
            if cancelled.as_mut().poll(cx).is_ready() {
                return Poll::Ready(Err(CANCELLED_MESSAGE.into()));
            }
            run.as_mut().poll(cx).map(|result| {
                result.unwrap_or_else(|_| {
                    Err(format!(
                        "FFmpeg extraction timed out after {timeout_secs} seconds"
                    ))
                })
            })
        })
        .await
    };
    if outcome.is_err() {
        // Stop progress delivery and close the pipes, then reap the child before file cleanup.
        pipe_tasks.shutdown().await;
        let _ = child.kill().await;
    }
    outcome
}

pub(super) fn cancel(track_key: &str) -> Result<bool, String> {
    let Some(map) = ACTIVE_TRACK_EXTRACTS.get() else {
        return Ok(false);
    };
    let active = map
        .lock()
        .map_err(|_| "Track extraction registry is unavailable")?;
    Ok(active
        .get(track_key)
        .is_some_and(|control| control.cancel()))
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
    let mut request = request;
    if request.track_type == "audio" && request.target_path.to_ascii_lowercase().ends_with(".aac") {
        request.target_path.truncate(request.target_path.len() - 4);
        request.target_path.push_str(".m4a");
    }
    let control = Arc::new(ExtractControl::default());
    let key = request.track_key.as_ref();
    let _guard = ExtractGuard::register(key.map(String::as_str), &control)?;
    emit_extract_progress(&app, key, 0.0, "running");

    let target = Path::new(&request.target_path);
    let result = async {
        let staged = StagedOutput::create(target)
            .map_err(|error| format!("Failed to prepare output '{}': {error}", target.display()))?;
        extract_to_staging(&app, mpv, &request, &control, staged.path()).await?;
        control.begin_commit()?;
        staged.commit(target)
    }
    .await;

    match result {
        Ok(()) => {
            emit_extract_progress(&app, key, 100.0, "completed");
            Ok(request.target_path.clone())
        }
        Err(_) if control.is_cancelled() => {
            emit_extract_progress(&app, key, 0.0, "cancelled");
            Err(CANCELLED_MESSAGE.into())
        }
        Err(error) => {
            emit_extract_progress(&app, key, 0.0, "error");
            Err(error)
        }
    }
}

async fn extract_to_staging(
    app: &tauri::AppHandle,
    mpv: &MpvManager,
    request: &ExtractionRequest,
    control: &ExtractControl,
    output: &Path,
) -> Result<(), String> {
    let key = request.track_key.as_ref();
    let duration = request
        .duration_sec
        .filter(|d| d.is_finite() && *d > 0.1)
        .or_else(|| {
            mpv.get_property_double("duration")
                .ok()
                .filter(|d| d.is_finite() && *d > 0.1)
        });

    if let Some(external) = request
        .external_filename
        .as_deref()
        .filter(|path| !path.is_empty())
    {
        let source = resolve_external_subtitle_path(external, &request.video_path)
            .unwrap_or_else(|| PathBuf::from(external));
        if !source.is_file() {
            return Err(format!("Файл внешней дорожки не найден: {external}"));
        }
        if has_extension(&source, "aac") && has_extension(output, "m4a") {
            let args = ["-y", "-i", &source.to_string_lossy(), "-c", "copy"].map(str::to_string);
            let (success, diagnostic) = run_ffmpeg_with_progress(
                &resolve_ffmpeg_path()?,
                &args,
                60,
                app,
                key,
                duration,
                control,
                output,
            )
            .await?;
            return if success {
                Ok(())
            } else {
                Err(ffmpeg_error(&diagnostic))
            };
        }
        copy_external_track(&source, output, control)
            .await
            .map_err(|error| format!("Ошибка копирования внешнего файла: {error}"))?;
        return Ok(());
    }

    let video_path = &request.video_path;
    if !video_path.starts_with("http://")
        && !video_path.starts_with("https://")
        && !Path::new(video_path).exists()
    {
        return Err(format!("Исходный видеофайл не найден: {video_path}"));
    }

    let stream = match request.ff_index {
        Some(index) if index > 0 || (index == 0 && request.track_type != "sub") => {
            format!("0:{index}")
        }
        _ => {
            let kind = if request.track_type == "audio" {
                "a"
            } else {
                "s"
            };
            format!("0:{kind}:{}", request.track_index.max(0))
        }
    };
    let ffmpeg_path = resolve_ffmpeg_path()?;
    let mut args = ["-y", "-i", video_path, "-map", &stream, "-c", "copy"].map(str::to_string);
    let (success, diagnostic) = run_ffmpeg_with_progress(
        &ffmpeg_path,
        &args,
        120,
        app,
        key,
        duration,
        control,
        output,
    )
    .await?;
    if success {
        return Ok(());
    }
    args[5] = "-threads".into();
    args[6] = "0".into();
    let (success, retry_diagnostic) = run_ffmpeg_with_progress(
        &ffmpeg_path,
        &args,
        180,
        app,
        key,
        duration,
        control,
        output,
    )
    .await?;
    if success {
        return Ok(());
    }
    Err(ffmpeg_error(if retry_diagnostic.is_empty() {
        &diagnostic
    } else {
        &retry_diagnostic
    }))
}

fn has_extension(path: &Path, extension: &str) -> bool {
    ffmpeg_extension(path)
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case(extension))
}

async fn copy_external_track(
    source: &Path,
    output: &Path,
    control: &ExtractControl,
) -> std::io::Result<()> {
    let mut source = tokio::fs::File::open(source).await?;
    let mut output = tokio::fs::File::create(output).await?;
    let mut buffer = vec![0; 64 * 1024];
    let result = async {
        while !control.is_cancelled() {
            let size = source.read(&mut buffer).await?;
            if size == 0 {
                break;
            }
            output.write_all(&buffer[..size]).await?;
        }
        Ok(())
    }
    .await;
    // Await the last queued write before the caller can clean up or rename on Windows.
    result.and(output.flush().await)
}

fn ffmpeg_error(diagnostic: &str) -> String {
    let last = diagnostic
        .lines()
        .rev()
        .find(|line| {
            ["Error", "error", "Invalid", "Could not"]
                .iter()
                .any(|tag| line.contains(tag))
        })
        .unwrap_or("Неизвестная ошибка извлечения потока через FFmpeg");
    format!("Ошибка FFmpeg: {last}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_and_commit_are_mutually_exclusive() {
        let cancelled = ExtractControl::default();
        assert!(cancelled.cancel());
        assert!(cancelled.begin_commit().is_err());

        let committing = ExtractControl::default();
        assert!(committing.begin_commit().is_ok());
        assert!(!committing.cancel());
    }
}
