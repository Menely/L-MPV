//! Opt-in startup phase profiler for measuring cold and warm launch timings.
//!
//! Profiling is disabled by default (a single relaxed atomic load per mark,
//! zero allocations, zero disk I/O). Enable via `--startup-profile` or
//! `LMPV_STARTUP_PROFILE=1`, and optionally write raw JSONL directly to a file
//! with `LMPV_STARTUP_PROFILE_OUT=<path>`.

use crate::logging;
use serde::{Deserialize, Serialize};
use std::fs::OpenOptions;
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const MAX_MARKS: usize = 48;
const MAX_SPANS: usize = 48;
const ENABLE_FLAG: &str = "--startup-profile";

static ENABLED: AtomicBool = AtomicBool::new(false);
static FLUSHED: AtomicBool = AtomicBool::new(false);
static PROFILER: OnceLock<ProfilerState> = OnceLock::new();

#[derive(Debug, Clone, Serialize)]
pub struct TimingEntry {
    pub name: String,
    pub ms: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ResourceTimingSample {
    pub name: String,
    pub initiator_type: String,
    pub duration_ms: f64,
    pub transfer_size: u64,
    pub decoded_body_size: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct FrontendStartupMetrics {
    pub mode: String,
    pub report_sent_perf_ms: f64,
    pub nav_response_end_ms: Option<f64>,
    pub nav_dom_interactive_ms: Option<f64>,
    pub nav_dom_content_loaded_ms: Option<f64>,
    pub nav_load_event_end_ms: Option<f64>,
    pub main_module_ms: Option<f64>,
    pub visual_settings_ms: Option<f64>,
    pub react_root_render_ms: Option<f64>,
    pub reveal_ipc_resolved_ms: Option<f64>,
    pub resize_start_ms: Option<f64>,
    pub resize_done_ms: Option<f64>,
    pub window_shown_ms: Option<f64>,
    pub playback_released_ms: Option<f64>,
    pub top_resources: Vec<ResourceTimingSample>,
}

#[derive(Debug, Serialize)]
struct StartupProfileReport {
    launch_mode: String,
    backend_report_received_ms: f64,
    estimated_window_shown_from_run_ms: Option<f64>,
    estimated_playback_released_from_run_ms: Option<f64>,
    estimated_main_module_from_run_ms: Option<f64>,
    backend_marks_ms: Vec<TimingEntry>,
    backend_spans_ms: Vec<TimingEntry>,
    frontend: FrontendStartupMetrics,
}

struct ProfilerData {
    launch_mode: &'static str,
    marks: Vec<TimingEntry>,
    spans: Vec<TimingEntry>,
}

struct ProfilerState {
    start: Instant,
    data: Mutex<ProfilerData>,
}

/// Checks whether startup profiling is requested via CLI flag or environment variable.
pub fn should_enable(raw_args: &[String], env_value: Option<&str>) -> bool {
    let cli_flag = raw_args
        .iter()
        .skip(1)
        .any(|arg| arg.eq_ignore_ascii_case(ENABLE_FLAG));
    let env_flag = env_value.is_some_and(|val| {
        let trimmed = val.trim();
        trimmed == "1" || trimmed.eq_ignore_ascii_case("true")
    });
    cli_flag || env_flag
}

/// Initializes the monotonic startup clock at process entry.
pub fn init(raw_args: &[String]) {
    let env_value = std::env::var("LMPV_STARTUP_PROFILE").ok();
    let active = should_enable(raw_args, env_value.as_deref());
    ENABLED.store(active, Ordering::Relaxed);
    if !active {
        return;
    }
    let _ = PROFILER.set(ProfilerState {
        start: Instant::now(),
        data: Mutex::new(ProfilerData {
            launch_mode: "unknown",
            marks: Vec::with_capacity(MAX_MARKS),
            spans: Vec::with_capacity(MAX_SPANS),
        }),
    });
}

/// Returns whether startup profiling is currently active for this launch.
pub fn is_enabled() -> bool {
    ENABLED.load(Ordering::Relaxed)
}

/// Sets the high-level launch classification (`empty`, `media`, `mediainfo`, `update-resume`).
pub fn set_launch_mode(mode: &'static str) {
    if !is_enabled() {
        return;
    }
    if let Some(state) = PROFILER.get() {
        let mut data = state.data.lock().unwrap_or_else(|p| p.into_inner());
        data.launch_mode = mode;
    }
}

/// Records an absolute milestone in milliseconds since `run()` started.
pub fn mark(name: &'static str) {
    if !is_enabled() {
        return;
    }
    let Some(state) = PROFILER.get() else {
        return;
    };
    let ms = round_ms(state.start.elapsed());
    let mut data = state.data.lock().unwrap_or_else(|p| p.into_inner());
    if data.marks.len() < MAX_MARKS {
        data.marks.push(TimingEntry {
            name: name.to_string(),
            ms,
        });
    }
}

/// Records an isolated duration span in milliseconds.
pub fn span(name: &'static str, duration: Duration) {
    if !is_enabled() {
        return;
    }
    let Some(state) = PROFILER.get() else {
        return;
    };
    let ms = round_ms(duration);
    let mut data = state.data.lock().unwrap_or_else(|p| p.into_inner());
    if data.spans.len() < MAX_SPANS {
        data.spans.push(TimingEntry {
            name: name.to_string(),
            ms,
        });
    }
}

/// Runs `f` and records its wall-clock duration when profiling is active.
pub fn measure<T, F: FnOnce() -> T>(name: &'static str, f: F) -> T {
    if !is_enabled() {
        return f();
    }
    let started = Instant::now();
    let result = f();
    span(name, started.elapsed());
    result
}

fn round_ms(duration: Duration) -> f64 {
    (duration.as_secs_f64() * 1000.0 * 100.0).round() / 100.0
}

fn align_perf_ms(
    backend_received_ms: f64,
    report_sent_perf_ms: f64,
    event_perf_ms: Option<f64>,
) -> Option<f64> {
    let perf_ms = event_perf_ms?;
    let aligned = backend_received_ms - (report_sent_perf_ms - perf_ms);
    Some((aligned * 100.0).round() / 100.0)
}

fn write_profile_line(line: &str) {
    if let Ok(out_path) = std::env::var("LMPV_STARTUP_PROFILE_OUT") {
        let trimmed = out_path.trim();
        if !trimmed.is_empty() {
            match OpenOptions::new().create(true).append(true).open(trimmed) {
                Ok(mut file) => {
                    if let Err(err) = writeln!(file, "{line}") {
                        logging::log_warn(
                            "startup-profile",
                            &format!("Failed to write profile output file: {err}"),
                        );
                    }
                    return;
                }
                Err(err) => {
                    logging::log_warn(
                        "startup-profile",
                        &format!("Failed to open profile output file: {err}"),
                    );
                }
            }
        }
    }
    println!("[StartupProfile] {line}");
    logging::log_info("startup-profile", line);
}

/// Receives frontend startup timings and emits a single aligned JSONL report once per launch.
#[tauri::command]
pub fn report_startup_profile(frontend: FrontendStartupMetrics) {
    if !is_enabled() || FLUSHED.swap(true, Ordering::SeqCst) {
        return;
    }
    let Some(state) = PROFILER.get() else {
        return;
    };
    let received_ms = round_ms(state.start.elapsed());
    let (launch_mode, backend_marks_ms, backend_spans_ms) = {
        let data = state.data.lock().unwrap_or_else(|p| p.into_inner());
        (data.launch_mode.to_string(), data.marks.clone(), data.spans.clone())
    };
    let report = StartupProfileReport {
        launch_mode,
        backend_report_received_ms: received_ms,
        estimated_window_shown_from_run_ms: align_perf_ms(
            received_ms,
            frontend.report_sent_perf_ms,
            frontend.window_shown_ms,
        ),
        estimated_playback_released_from_run_ms: align_perf_ms(
            received_ms,
            frontend.report_sent_perf_ms,
            frontend.playback_released_ms,
        ),
        estimated_main_module_from_run_ms: align_perf_ms(
            received_ms,
            frontend.report_sent_perf_ms,
            frontend.main_module_ms,
        ),
        backend_marks_ms,
        backend_spans_ms,
        frontend,
    };
    match serde_json::to_string(&report) {
        Ok(json) => write_profile_line(&json),
        Err(err) => logging::log_warn(
            "startup-profile",
            &format!("Failed to serialize startup profile: {err}"),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::{align_perf_ms, should_enable};

    #[test]
    fn should_enable_matches_cli_flag_or_env_var() {
        let plain = vec!["l-mpv.exe".to_string()];
        let flagged = vec!["l-mpv.exe".to_string(), "--startup-profile".to_string()];
        assert!(!should_enable(&plain, None));
        assert!(!should_enable(&plain, Some("0")));
        assert!(should_enable(&plain, Some("1")));
        assert!(should_enable(&plain, Some("true")));
        assert!(should_enable(&flagged, None));
    }

    #[test]
    fn align_perf_ms_maps_frontend_events_onto_backend_clock() {
        assert_eq!(align_perf_ms(900.0, 500.0, Some(320.0)), Some(720.0));
        assert_eq!(align_perf_ms(900.0, 500.0, None), None);
    }
}
