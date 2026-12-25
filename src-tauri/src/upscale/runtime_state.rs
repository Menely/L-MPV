//! Live runtime status, error classification, and diagnostic history for AI upscaling.

use serde::{Deserialize, Serialize};
use std::sync::{Mutex, OnceLock};

/// Maximum number of recent diagnostic lines retained in the UI snapshot.
const MAX_RECENT_ERRORS: usize = 10;

/// Maximum characters stored per individual diagnostic line in the snapshot.
const MAX_DIAGNOSTIC_LINE_CHARS: usize = 320;

/// Actual runtime lifecycle state of the `@aji` upscaling filter inside mpv.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpscaleRuntimePhase {
    Off,
    Starting,
    Idle,
    Active,
    Passthrough,
    BuildingEngine,
    Failed,
}

/// Structured classification of why upscaling failed to start or stopped.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpscaleFailureReason {
    CudaContextPoisoned,
    IllegalMemoryAccess,
    AllocationFailed,
    IncompatibleHwdec,
    ShaderOrKernelFailed,
    EngineLoadFailed,
    RuntimeMissing,
    RuntimeUpdateRequired,
    PlayerUpdateRequired,
    ModelMissing,
    ModelRebuildRequired,
    FilterAddFailed,
    FilterDisabledByMpv,
    Unknown,
}

impl UpscaleFailureReason {
    /// Returns the stable machine-readable code appended to `UPSCALE_FILTER_FAILED:<code>`.
    pub fn as_code(self) -> &'static str {
        match self {
            Self::CudaContextPoisoned => "cuda_context_poisoned",
            Self::IllegalMemoryAccess => "illegal_memory_access",
            Self::AllocationFailed => "allocation_failed",
            Self::IncompatibleHwdec => "incompatible_hwdec",
            Self::ShaderOrKernelFailed => "shader_or_kernel_failed",
            Self::EngineLoadFailed => "engine_load_failed",
            Self::RuntimeMissing => "runtime_missing",
            Self::RuntimeUpdateRequired => "runtime_update_required",
            Self::PlayerUpdateRequired => "player_update_required",
            Self::ModelMissing => "model_missing",
            Self::ModelRebuildRequired => "model_rebuild_required",
            Self::FilterAddFailed => "filter_add_failed",
            Self::FilterDisabledByMpv => "filter_disabled_by_mpv",
            Self::Unknown => "unknown",
        }
    }

    /// Priority used so root-cause failures are not replaced by cascading follow-up errors.
    fn priority(self) -> u8 {
        match self {
            Self::CudaContextPoisoned => 100,
            Self::IllegalMemoryAccess => 90,
            Self::IncompatibleHwdec => 85,
            Self::AllocationFailed => 80,
            Self::EngineLoadFailed => 75,
            Self::ShaderOrKernelFailed => 60,
            Self::PlayerUpdateRequired
            | Self::RuntimeUpdateRequired
            | Self::RuntimeMissing
            | Self::ModelMissing
            | Self::ModelRebuildRequired
            | Self::FilterAddFailed => 50,
            Self::FilterDisabledByMpv => 20,
            Self::Unknown => 10,
        }
    }
}

/// Origin of a state transition so the frontend avoids duplicate notifications.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpscaleStateOrigin {
    Controller,
    Monitor,
}

/// Snapshot emitted via Tauri event `"upscale-runtime-state"` and returned on demand.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpscaleRuntimeState {
    pub phase: UpscaleRuntimePhase,
    pub origin: UpscaleStateOrigin,
    pub backend: Option<String>,
    pub slot: Option<u32>,
    pub model_name: Option<String>,
    pub input_resolution: Option<String>,
    pub output_resolution: Option<String>,
    pub hwdec_format: Option<String>,
    pub aji_backend_label: Option<String>,
    pub failure_reason: Option<UpscaleFailureReason>,
    pub last_error: Option<String>,
    pub recent_errors: Vec<String>,
    pub restart_required: bool,
    /// True only on the transition into `failed` so global OSD notifications never spam
    /// as follow-up diagnostic lines arrive for the same failure episode.
    pub notify_failure: bool,
    pub seq: u64,
    pub updated_at: String,
    pub logs_dir: String,
}

impl Default for UpscaleRuntimeState {
    fn default() -> Self {
        Self {
            phase: UpscaleRuntimePhase::Off,
            origin: UpscaleStateOrigin::Controller,
            backend: None,
            slot: None,
            model_name: None,
            input_resolution: None,
            output_resolution: None,
            hwdec_format: None,
            aji_backend_label: None,
            failure_reason: None,
            last_error: None,
            recent_errors: Vec::new(),
            restart_required: false,
            notify_failure: false,
            seq: 0,
            updated_at: crate::logging::format_local_timestamp(),
            logs_dir: crate::logging::get_logs_dir().to_string_lossy().to_string(),
        }
    }
}

/// Parsed outcome of a single libmpv log event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClassifiedLogEvent {
    Ignore,
    InfoLine(String),
    FrameFormat {
        resolution: String,
        hwdec_format: String,
    },
    BackendLabel(String),
    BackgroundBuild,
    Passthrough,
    ConfiguredSlot {
        slot: u32,
        input_resolution: String,
        output_resolution: String,
    },
    Warning(String),
    /// Diagnostic error from a neighboring module (e.g., ffmpeg/vd/vo) that must be logged
    /// and retained for troubleshooting without prematurely declaring `@aji` dead.
    DiagnosticError {
        line: String,
    },
    Error {
        reason: UpscaleFailureReason,
        line: String,
        poisons_cuda: bool,
        disables_filter: bool,
    },
}

type StateListener = Box<dyn Fn(&UpscaleRuntimeState) + Send + Sync>;

#[derive(Default)]
struct TrackerInner {
    state: UpscaleRuntimeState,
    /// True once `@aji` was requested or observed active in the current playback session.
    filter_expected: bool,
}

static RUNTIME_STATE: OnceLock<Mutex<TrackerInner>> = OnceLock::new();
static STATE_LISTENER: OnceLock<Mutex<Option<StateListener>>> = OnceLock::new();

fn tracker() -> &'static Mutex<TrackerInner> {
    RUNTIME_STATE.get_or_init(|| Mutex::new(TrackerInner::default()))
}

fn listener_slot() -> &'static Mutex<Option<StateListener>> {
    STATE_LISTENER.get_or_init(|| Mutex::new(None))
}

/// Registers a callback invoked whenever the runtime snapshot changes.
pub fn set_state_listener<F>(callback: F)
where
    F: Fn(&UpscaleRuntimeState) + Send + Sync + 'static,
{
    if let Ok(mut guard) = listener_slot().lock() {
        *guard = Some(Box::new(callback));
    }
}

/// Returns the latest live upscaling runtime snapshot.
pub fn snapshot() -> UpscaleRuntimeState {
    let Ok(mut guard) = tracker().lock() else {
        return UpscaleRuntimeState::default();
    };
    guard.state.logs_dir = crate::logging::get_logs_dir().to_string_lossy().to_string();
    guard.state.clone()
}

fn emit_snapshot(snapshot: &UpscaleRuntimeState) {
    if let Ok(guard) = listener_slot().lock() {
        if let Some(ref callback) = *guard {
            callback(snapshot);
        }
    }
}

fn commit_locked(
    guard: &mut TrackerInner,
    origin: UpscaleStateOrigin,
    notify_failure: bool,
) -> UpscaleRuntimeState {
    guard.state.seq = guard.state.seq.saturating_add(1);
    guard.state.origin = origin;
    guard.state.notify_failure = notify_failure;
    guard.state.updated_at = crate::logging::format_local_timestamp();
    guard.state.logs_dir = crate::logging::get_logs_dir().to_string_lossy().to_string();
    guard.state.clone()
}

fn truncate_diagnostic(raw: &str) -> String {
    let cleaned = raw.replace(['\r', '\n'], " ");
    let trimmed = cleaned.trim();
    if trimmed.chars().count() <= MAX_DIAGNOSTIC_LINE_CHARS {
        return trimmed.to_string();
    }
    let prefix: String = trimmed.chars().take(MAX_DIAGNOSTIC_LINE_CHARS).collect();
    format!("{prefix}...")
}

fn push_recent_error(list: &mut Vec<String>, line: String) {
    if line.is_empty() || list.last().is_some_and(|prev| prev == &line) {
        return;
    }
    if list.len() >= MAX_RECENT_ERRORS {
        list.remove(0);
    }
    list.push(line);
}

fn is_cuda_poison_message(lower: &str) -> bool {
    lower.contains("cuda_error_illegal_address")
        || lower.contains("failed to retain primary cuda context")
        || lower.contains("illegal memory access")
        || lower.contains("cudaerror 700")
        || lower.contains("cuda error 700")
        || lower.contains("error 700 ")
}

/// Classifies a single failure message line into a structured reason.
pub fn classify_error_reason(text: &str) -> UpscaleFailureReason {
    let lower = text.to_ascii_lowercase();
    if lower.contains("cuda_error_illegal_address")
        || lower.contains("failed to retain primary cuda context")
        || lower.contains("cudaerror 700")
        || lower.contains("cuda error 700")
        || lower.contains("error 700 ")
    {
        UpscaleFailureReason::CudaContextPoisoned
    } else if lower.contains("illegal memory access") {
        UpscaleFailureReason::IllegalMemoryAccess
    } else if lower.contains("post plan allocation failed")
        || lower.contains("out of memory")
        || lower.contains("could not be allocated")
        || lower.contains("cudaerror 2")
        || lower.contains("cuda error 2")
    {
        UpscaleFailureReason::AllocationFailed
    } else if lower.contains("pre-kernel failed") || lower.contains("ticket event creation failed") {
        UpscaleFailureReason::ShaderOrKernelFailed
    } else if lower.contains("failed to create inference context")
        || lower.contains("failed to load engine")
        || lower.contains("deserializ")
        || lower.contains("invalid engine")
        || lower.contains("engine") && lower.contains("fail")
    {
        UpscaleFailureReason::EngineLoadFailed
    } else if lower.contains("disabling filter aji") {
        UpscaleFailureReason::FilterDisabledByMpv
    } else {
        UpscaleFailureReason::Unknown
    }
}

/// Maps preflight / IPC error strings (e.g. `UPSCALE_PLAYER_UPDATE`) to structured reasons.
pub fn classify_controller_error(error: &str) -> UpscaleFailureReason {
    if error.contains("UPSCALE_PLAYER_UPDATE") {
        UpscaleFailureReason::PlayerUpdateRequired
    } else if error.contains("UPSCALE_RUNTIME_UPDATE") {
        UpscaleFailureReason::RuntimeUpdateRequired
    } else if error.contains("UPSCALE_MODEL_REBUILD") {
        UpscaleFailureReason::ModelRebuildRequired
    } else if error.contains("UPSCALE_MODEL_MISSING") {
        UpscaleFailureReason::ModelMissing
    } else if error.to_ascii_lowercase().contains("not installed") {
        UpscaleFailureReason::RuntimeMissing
    } else if error.to_ascii_lowercase().contains("add upscaling filter")
        || error.to_ascii_lowercase().contains("switch upscaling slot")
    {
        UpscaleFailureReason::FilterAddFailed
    } else {
        classify_error_reason(error)
    }
}

fn is_upscale_relevant_prefix(prefix: &str) -> bool {
    matches!(
        prefix,
        "animejanai" | "aji" | "vf" | "ffmpeg" | "vo/gpu-next" | "vo/gpu-next/cuda" | "vd" | "hwupload"
    ) || prefix.starts_with("animejanai/")
        || prefix.starts_with("aji/")
}

fn is_cuda_or_hwdec_ffmpeg_line(lower: &str) -> bool {
    lower.contains("cuda")
        || lower.contains("nvdec")
        || lower.contains("d3d11")
        || lower.contains("hwctx")
        || lower.contains("hwaccel")
        || lower.contains("aji")
}

fn parse_frame_format_line(text: &str) -> Option<(String, String)> {
    // Example: "[animejanai] 1920x1080 cuda[nv12] bt.709/..."
    let rest = text.trim().strip_prefix("[animejanai]")?.trim();
    let mut parts = rest.split_whitespace();
    let resolution = parts.next()?;
    let hwdec_format = parts.next()?;
    if resolution.contains('x') && resolution.chars().next()?.is_ascii_digit() {
        Some((resolution.to_string(), hwdec_format.to_string()))
    } else {
        None
    }
}

fn parse_configured_slot_line(text: &str) -> Option<(u32, String, String)> {
    // Example: "Configured slot 1: 1920x1080 -> 3840x2160 (depth 3)"
    let rest = text.trim().strip_prefix("Configured slot ")?;
    let (slot_str, tail) = rest.split_once(':')?;
    let slot = slot_str.trim().parse::<u32>().ok()?;
    let (input_res, after_arrow) = tail.split_once("->")?;
    let output_res = after_arrow.split_whitespace().next()?;
    if input_res.trim().contains('x') && output_res.contains('x') {
        Some((slot, input_res.trim().to_string(), output_res.trim().to_string()))
    } else {
        None
    }
}

/// Parses a libmpv log event into a structured upscaling diagnostic action.
pub fn classify_mpv_log(prefix: &str, level: &str, text: &str) -> ClassifiedLogEvent {
    let trimmed = text.trim();
    if trimmed.is_empty() || !is_upscale_relevant_prefix(prefix) {
        return ClassifiedLogEvent::Ignore;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("drop pre-seek-target frame") {
        return ClassifiedLogEvent::Ignore;
    }

    let is_error = matches!(level, "fatal" | "error");
    let is_warn = level == "warn";
    let is_aji_source = prefix == "animejanai"
        || prefix == "aji"
        || prefix.starts_with("animejanai/")
        || prefix.starts_with("aji/");

    if is_error {
        // Benign on vo=gpu-next with gpu-api=d3d11: mpv automatically creates a standalone
        // CUDA device for nvdec right after this line, so it must NEVER fail TensorRT startup.
        if prefix.starts_with("vo/gpu-next")
            && lower.contains("cuda hwdec only works with opengl or vulkan backends")
        {
            return ClassifiedLogEvent::InfoLine(format!(
                "[{prefix}] {}",
                truncate_diagnostic(trimmed)
            ));
        }

        let disables_filter = lower.contains("disabling filter aji");
        let poisons_cuda = is_cuda_poison_message(&lower);
        let direct_filter_error = is_aji_source
            || disables_filter
            || (prefix == "vf" && (lower.contains("aji") || lower.contains("animejanai")))
            || poisons_cuda;
        if direct_filter_error {
            return ClassifiedLogEvent::Error {
                reason: classify_error_reason(trimmed),
                line: format!("[{prefix}] {}", truncate_diagnostic(trimmed)),
                poisons_cuda,
                disables_filter,
            };
        }

        let related_diag_error = (prefix == "ffmpeg" && is_cuda_or_hwdec_ffmpeg_line(&lower))
            || (prefix.starts_with("vo/gpu-next") && is_cuda_or_hwdec_ffmpeg_line(&lower))
            || (prefix == "vd" && is_cuda_or_hwdec_ffmpeg_line(&lower))
            || (prefix == "hwupload" && is_cuda_or_hwdec_ffmpeg_line(&lower));
        if related_diag_error {
            return ClassifiedLogEvent::DiagnosticError {
                line: format!("[{prefix}] {}", truncate_diagnostic(trimmed)),
            };
        }
        return ClassifiedLogEvent::Ignore;
    }

    if is_warn {
        let relevant_warn = is_aji_source
            || (prefix == "vf" && (lower.contains("aji") || lower.contains("animejanai")))
            || (prefix == "ffmpeg" && is_cuda_or_hwdec_ffmpeg_line(&lower));
        if !relevant_warn {
            return ClassifiedLogEvent::Ignore;
        }
        return ClassifiedLogEvent::Warning(format!("[{prefix}] {}", truncate_diagnostic(trimmed)));
    }

    if prefix == "vf" {
        if let Some((resolution, hwdec_format)) = parse_frame_format_line(trimmed) {
            return ClassifiedLogEvent::FrameFormat {
                resolution,
                hwdec_format,
            };
        }
        return ClassifiedLogEvent::Ignore;
    }

    if !is_aji_source {
        return ClassifiedLogEvent::Ignore;
    }

    if let Some((slot, input_resolution, output_resolution)) = parse_configured_slot_line(trimmed) {
        return ClassifiedLogEvent::ConfiguredSlot {
            slot,
            input_resolution,
            output_resolution,
        };
    }
    if let Some(label) = trimmed.strip_prefix("[aji] backend:") {
        return ClassifiedLogEvent::BackendLabel(label.trim().to_string());
    }
    if lower.contains("background engine build:") {
        return ClassifiedLogEvent::BackgroundBuild;
    }
    if lower.contains("no chain active") && lower.contains("passthrough") {
        return ClassifiedLogEvent::Passthrough;
    }
    if lower.contains("loaded inference shim:")
        || lower.contains("loaded engine size:")
        || lower.starts_with("stream:")
    {
        return ClassifiedLogEvent::InfoLine(format!("[{prefix}] {}", truncate_diagnostic(trimmed)));
    }

    ClassifiedLogEvent::Ignore
}

/// Records the start of an explicit activation attempt.
pub fn begin_activation(backend: &str, slot: u32, model_name: Option<String>, media_active: bool) {
    let emitted = {
        let Ok(mut guard) = tracker().lock() else {
            return;
        };
        guard.filter_expected = true;
        guard.state.phase = if media_active {
            UpscaleRuntimePhase::Starting
        } else {
            UpscaleRuntimePhase::Idle
        };
        guard.state.backend = Some(backend.to_owned());
        guard.state.slot = Some(slot);
        guard.state.model_name = model_name;
        guard.state.input_resolution = None;
        guard.state.output_resolution = None;
        guard.state.hwdec_format = None;
        guard.state.aji_backend_label = None;
        guard.state.failure_reason = None;
        guard.state.last_error = None;
        guard.state.recent_errors.clear();
        commit_locked(&mut guard, UpscaleStateOrigin::Controller, false)
    };
    emit_snapshot(&emitted);
}

/// Marks the filter as intentionally disabled without erasing a preceding failure diagnosis.
pub fn mark_off(preserve_failure: bool) {
    let emitted = {
        let Ok(mut guard) = tracker().lock() else {
            return;
        };
        guard.filter_expected = false;
        if preserve_failure && guard.state.phase == UpscaleRuntimePhase::Failed {
            return;
        }
        guard.state.phase = UpscaleRuntimePhase::Off;
        guard.state.input_resolution = None;
        guard.state.output_resolution = None;
        guard.state.hwdec_format = None;
        guard.state.aji_backend_label = None;
        guard.state.failure_reason = None;
        guard.state.last_error = None;
        guard.state.recent_errors.clear();
        commit_locked(&mut guard, UpscaleStateOrigin::Controller, false)
    };
    emit_snapshot(&emitted);
}

fn record_failure_inner(
    reason: UpscaleFailureReason,
    detail: &str,
    backend: Option<&str>,
    slot: Option<u32>,
    model_name: Option<String>,
    origin: UpscaleStateOrigin,
) {
    let clean = truncate_diagnostic(detail);
    crate::logging::log_error("upscale", &format!("[{}] {}", reason.as_code(), clean));
    let emitted = {
        let Ok(mut guard) = tracker().lock() else {
            return;
        };
        guard.filter_expected = false;
        let was_failed = guard.state.phase == UpscaleRuntimePhase::Failed;
        if let Some(b) = backend {
            guard.state.backend = Some(b.to_owned());
        }
        if let Some(s) = slot {
            guard.state.slot = Some(s);
        }
        if model_name.is_some() {
            guard.state.model_name = model_name;
        }
        let poisoned =
            guard.state.restart_required || is_cuda_poison_message(&clean.to_ascii_lowercase());
        guard.state.restart_required = poisoned;
        let current_prio = guard
            .state
            .failure_reason
            .map(UpscaleFailureReason::priority)
            .unwrap_or(0);
        if !was_failed || reason.priority() > current_prio {
            guard.state.failure_reason = Some(reason);
            guard.state.last_error = Some(clean.clone());
        }
        push_recent_error(&mut guard.state.recent_errors, clean);
        guard.state.phase = UpscaleRuntimePhase::Failed;
        commit_locked(&mut guard, origin, origin == UpscaleStateOrigin::Monitor && !was_failed)
    };
    emit_snapshot(&emitted);
}

/// Marks an explicit controller/preflight/activation failure and writes it to `error.log`.
pub fn record_controller_failure(
    reason: UpscaleFailureReason,
    detail: &str,
    backend: Option<&str>,
    slot: Option<u32>,
    model_name: Option<String>,
) {
    record_failure_inner(
        reason,
        detail,
        backend,
        slot,
        model_name,
        UpscaleStateOrigin::Controller,
    );
}

/// Marks an asynchronous/background failure (e.g., post-compile restore) so the UI notifies immediately.
pub fn record_background_failure(
    reason: UpscaleFailureReason,
    detail: &str,
    backend: Option<&str>,
    slot: Option<u32>,
    model_name: Option<String>,
) {
    record_failure_inner(
        reason,
        detail,
        backend,
        slot,
        model_name,
        UpscaleStateOrigin::Monitor,
    );
}

/// Returns the best failure reason recorded so far for the current activation attempt.
pub fn current_failure_reason() -> Option<UpscaleFailureReason> {
    tracker().lock().ok().and_then(|g| g.state.failure_reason)
}

/// Returns whether the live monitor has already marked the current activation as failed.
pub fn is_failed() -> bool {
    tracker()
        .lock()
        .ok()
        .is_some_and(|g| g.state.phase == UpscaleRuntimePhase::Failed)
}

/// Applies a single classified libmpv log event, logs diagnostics to `error.log`,
/// and emits `"upscale-runtime-state"` when the user-visible state changes.
pub fn handle_mpv_log(prefix: &str, level: &str, text: &str) {
    let event = classify_mpv_log(prefix, level, text);
    let mut should_emit = None;
    let mut should_clear_active = false;

    match event {
        ClassifiedLogEvent::Ignore => return,
        ClassifiedLogEvent::InfoLine(line) => {
            crate::logging::log_info("upscale/mpv", &line);
            return;
        }
        ClassifiedLogEvent::Warning(line) => {
            crate::logging::log_warn_throttled("upscale/mpv", &line, 30);
            return;
        }
        ClassifiedLogEvent::FrameFormat {
            resolution,
            hwdec_format,
        } => {
            let mut incompatible_msg = None;
            if let Ok(mut guard) = tracker().lock() {
                if !guard.filter_expected {
                    return;
                }
                guard.state.input_resolution = Some(resolution.clone());
                guard.state.hwdec_format = Some(hwdec_format.clone());
                if guard
                    .state
                    .backend
                    .as_deref()
                    .is_some_and(|b| b.eq_ignore_ascii_case("TensorRT"))
                    && !hwdec_format.starts_with("cuda")
                {
                    incompatible_msg = Some(format!(
                        "TensorRT filter received incompatible hwdec format '{hwdec_format}' for {resolution} (expected cuda[...])"
                    ));
                }
                should_emit = Some(commit_locked(&mut guard, UpscaleStateOrigin::Monitor, false));
            }
            if let Some(msg) = incompatible_msg {
                crate::logging::log_warn_throttled("upscale/hwdec", &msg, 15);
            } else {
                crate::logging::log_info(
                    "upscale/mpv",
                    &format!("Filter input stream: {resolution} {hwdec_format}"),
                );
            }
        }
        ClassifiedLogEvent::BackendLabel(label) => {
            crate::logging::log_info("upscale/mpv", &format!("Backend loaded: {label}"));
            if let Ok(mut guard) = tracker().lock() {
                if !guard.filter_expected {
                    return;
                }
                guard.state.aji_backend_label = Some(label);
                should_emit = Some(commit_locked(&mut guard, UpscaleStateOrigin::Monitor, false));
            }
        }
        ClassifiedLogEvent::BackgroundBuild => {
            crate::logging::log_info(
                "upscale/mpv",
                &format!("[{prefix}] {}", truncate_diagnostic(text)),
            );
            if let Ok(mut guard) = tracker().lock() {
                if guard.filter_expected && guard.state.phase != UpscaleRuntimePhase::Failed {
                    guard.state.phase = UpscaleRuntimePhase::BuildingEngine;
                    should_emit = Some(commit_locked(&mut guard, UpscaleStateOrigin::Monitor, false));
                }
            }
        }
        ClassifiedLogEvent::Passthrough => {
            crate::logging::log_warn_throttled(
                "upscale/mpv",
                &format!("[{prefix}] {}", truncate_diagnostic(text)),
                15,
            );
            if let Ok(mut guard) = tracker().lock() {
                if guard.filter_expected
                    && !matches!(
                        guard.state.phase,
                        UpscaleRuntimePhase::BuildingEngine | UpscaleRuntimePhase::Failed
                    )
                {
                    guard.state.phase = UpscaleRuntimePhase::Passthrough;
                    should_emit = Some(commit_locked(&mut guard, UpscaleStateOrigin::Monitor, false));
                }
            }
        }
        ClassifiedLogEvent::ConfiguredSlot {
            slot,
            input_resolution,
            output_resolution,
        } => {
            crate::logging::log_info(
                "upscale/mpv",
                &format!("Configured slot {slot}: {input_resolution} -> {output_resolution}"),
            );
            if let Ok(mut guard) = tracker().lock() {
                if !guard.filter_expected || guard.state.phase == UpscaleRuntimePhase::Failed {
                    return;
                }
                guard.state.slot = Some(slot);
                guard.state.input_resolution = Some(input_resolution);
                guard.state.output_resolution = Some(output_resolution);
                guard.state.phase = UpscaleRuntimePhase::Active;
                should_emit = Some(commit_locked(&mut guard, UpscaleStateOrigin::Monitor, false));
            }
        }
        ClassifiedLogEvent::DiagnosticError { line } => {
            crate::logging::log_error_throttled("upscale/mpv", &line, 10);
            if let Ok(mut guard) = tracker().lock() {
                let prev_len = guard.state.recent_errors.len();
                let prev_last = guard.state.recent_errors.last().cloned();
                push_recent_error(&mut guard.state.recent_errors, line);
                let appended_new = guard.state.recent_errors.len() != prev_len
                    || guard.state.recent_errors.last() != prev_last.as_ref();
                if guard.state.phase == UpscaleRuntimePhase::Failed && appended_new {
                    should_emit = Some(commit_locked(&mut guard, UpscaleStateOrigin::Monitor, false));
                }
            }
        }
        ClassifiedLogEvent::Error {
            reason,
            line,
            poisons_cuda,
            disables_filter,
        } => {
            crate::logging::log_error_throttled("upscale/mpv", &line, 10);
            if let Ok(mut guard) = tracker().lock() {
                let effective_reason = if reason == UpscaleFailureReason::AllocationFailed
                    && guard
                        .state
                        .backend
                        .as_deref()
                        .is_some_and(|b| b.eq_ignore_ascii_case("TensorRT"))
                    && guard
                        .state
                        .hwdec_format
                        .as_deref()
                        .is_some_and(|f| !f.starts_with("cuda"))
                {
                    UpscaleFailureReason::IncompatibleHwdec
                } else {
                    reason
                };

                if poisons_cuda {
                    guard.state.restart_required = true;
                }
                // Record error details even if `filter_expected` was already cleared during cleanup.
                let prev_len = guard.state.recent_errors.len();
                let prev_last = guard.state.recent_errors.last().cloned();
                push_recent_error(&mut guard.state.recent_errors, line.clone());
                let appended_new = guard.state.recent_errors.len() != prev_len
                    || guard.state.recent_errors.last() != prev_last.as_ref();

                let current_prio = guard
                    .state
                    .failure_reason
                    .map(UpscaleFailureReason::priority)
                    .unwrap_or(0);
                if guard.state.last_error.is_none() || effective_reason.priority() > current_prio {
                    guard.state.failure_reason = Some(effective_reason);
                    guard.state.last_error = Some(line);
                }

                if guard.filter_expected || disables_filter {
                    let was_failed = guard.state.phase == UpscaleRuntimePhase::Failed;
                    guard.state.phase = UpscaleRuntimePhase::Failed;
                    if disables_filter {
                        guard.filter_expected = false;
                        should_clear_active = true;
                    }
                    if !was_failed || effective_reason.priority() > current_prio || appended_new {
                        should_emit = Some(commit_locked(
                            &mut guard,
                            UpscaleStateOrigin::Monitor,
                            !was_failed,
                        ));
                    }
                }
            }
        }
    }

    if should_clear_active {
        super::controller::clear_applied_state();
    }
    if let Some(snapshot) = should_emit {
        emit_snapshot(&snapshot);
    }
}

/// Observes live changes to mpv's `vf` property so external/silent filter disables
/// are surfaced immediately even without a matching log line.
pub fn handle_vf_property_change(state: crate::mpv_manager::AjiFilterState) {
    if state != crate::mpv_manager::AjiFilterState::Disabled {
        return;
    }
    let emitted = {
        let Ok(mut guard) = tracker().lock() else {
            return;
        };
        if !guard.filter_expected {
            return;
        }
        guard.filter_expected = false;
        let was_failed = guard.state.phase == UpscaleRuntimePhase::Failed;
        guard.state.phase = UpscaleRuntimePhase::Failed;
        if guard.state.failure_reason.is_none() {
            guard.state.failure_reason = Some(UpscaleFailureReason::FilterDisabledByMpv);
        }
        if guard.state.last_error.is_none() {
            guard.state.last_error = Some("Filter @aji was disabled by mpv".to_string());
        }
        commit_locked(&mut guard, UpscaleStateOrigin::Monitor, !was_failed)
    };
    crate::logging::log_error("upscale/vf", "Filter @aji transitioned to disabled state in mpv");
    super::controller::clear_applied_state();
    emit_snapshot(&emitted);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_mpv_log_handles_real_tensorrt_failure_sequence() {
        assert_eq!(
            classify_mpv_log(
                "vf",
                "v",
                "[animejanai] 1920x1080 d3d11[nv12] bt.709/bt.709/bt.1886/limited/display",
            ),
            ClassifiedLogEvent::FrameFormat {
                resolution: "1920x1080".into(),
                hwdec_format: "d3d11[nv12]".into(),
            }
        );
        assert_eq!(
            classify_mpv_log(
                "animejanai",
                "v",
                "Configured slot 1: 1920x1080 -> 3840x2160 (depth 3)",
            ),
            ClassifiedLogEvent::ConfiguredSlot {
                slot: 1,
                input_resolution: "1920x1080".into(),
                output_resolution: "3840x2160".into(),
            }
        );
        assert!(matches!(
            classify_mpv_log("animejanai", "error", "[aji] post plan allocation failed"),
            ClassifiedLogEvent::Error {
                reason: UpscaleFailureReason::AllocationFailed,
                poisons_cuda: false,
                disables_filter: false,
                ..
            }
        ));
        assert!(matches!(
            classify_mpv_log(
                "ffmpeg",
                "error",
                "CUDA: cuCtxCreate failed -> CUDA_ERROR_ILLEGAL_ADDRESS: an illegal memory access was encountered",
            ),
            ClassifiedLogEvent::Error {
                reason: UpscaleFailureReason::CudaContextPoisoned,
                poisons_cuda: true,
                ..
            }
        ));
        assert!(matches!(
            classify_mpv_log("vf", "error", "Disabling filter aji because it has failed."),
            ClassifiedLogEvent::Error {
                reason: UpscaleFailureReason::FilterDisabledByMpv,
                disables_filter: true,
                ..
            }
        ));
        assert!(matches!(
            classify_mpv_log("animejanai", "error", "Failed to create inference context"),
            ClassifiedLogEvent::Error {
                reason: UpscaleFailureReason::EngineLoadFailed,
                ..
            }
        ));
        assert!(matches!(
            classify_mpv_log(
                "animejanai",
                "error",
                "[aji] Myelin ([impl.cpp:820: unload_cuda] Error 700 destroying event; CUDA error 700 when unloading module.)",
            ),
            ClassifiedLogEvent::Error {
                reason: UpscaleFailureReason::CudaContextPoisoned,
                poisons_cuda: true,
                ..
            }
        ));
        assert_eq!(
            classify_mpv_log("animejanai", "v", "drop pre-seek-target frame pts=254.125"),
            ClassifiedLogEvent::Ignore
        );
        assert_eq!(
            classify_mpv_log("sub", "error", "something unrelated"),
            ClassifiedLogEvent::Ignore
        );
    }

    #[test]
    fn classify_mpv_log_detects_background_build_and_passthrough() {
        assert_eq!(
            classify_mpv_log("animejanai", "v", "[aji] background engine build: trtexec.exe ..."),
            ClassifiedLogEvent::BackgroundBuild
        );
        assert_eq!(
            classify_mpv_log(
                "animejanai",
                "v",
                "No chain active for 1920x1080@24.000 slot 1 (passthrough)",
            ),
            ClassifiedLogEvent::Passthrough
        );
        assert_eq!(
            classify_mpv_log("animejanai", "v", "[aji] backend: TensorRT (aji_trt)"),
            ClassifiedLogEvent::BackendLabel("TensorRT (aji_trt)".into())
        );
    }

    #[test]
    fn failure_priority_preserves_root_cause_over_disable_message() {
        begin_activation("TensorRT", 1, Some("demo.onnx".into()), true);
        // Benign d3d11/cuda interop notice from vo/gpu-next must NOT fail healthy TensorRT.
        handle_mpv_log(
            "vo/gpu-next/cuda",
            "error",
            "CUDA hwdec only works with OpenGL or Vulkan backends.",
        );
        assert_eq!(snapshot().phase, UpscaleRuntimePhase::Starting);

        // Non-fatal ffmpeg diagnostic error must NOT prematurely flip Starting to Failed.
        handle_mpv_log("ffmpeg", "error", "d3d11va frame conversion fallback");
        assert_eq!(snapshot().phase, UpscaleRuntimePhase::Starting);

        handle_mpv_log(
            "vf",
            "v",
            "[animejanai] 1920x1080 d3d11[nv12] bt.709/bt.709",
        );
        handle_mpv_log("animejanai", "error", "[aji] post plan allocation failed");
        handle_mpv_log("animejanai", "error", "[aji] ticket event creation failed");
        handle_mpv_log("vf", "error", "Disabling filter aji because it has failed.");

        // Same-priority wrapper error must keep the verbatim root cause in `last_error`.
        record_background_failure(
            UpscaleFailureReason::IncompatibleHwdec,
            "Failed to restore filter after compilation: UPSCALE_FILTER_FAILED:incompatible_hwdec",
            Some("TensorRT"),
            Some(1),
            Some("demo.onnx".into()),
        );

        let snap = snapshot();
        assert_eq!(snap.phase, UpscaleRuntimePhase::Failed);
        assert_eq!(snap.failure_reason, Some(UpscaleFailureReason::IncompatibleHwdec));
        assert!(snap.last_error.unwrap_or_default().contains("post plan allocation failed"));
        assert!(snap.recent_errors.len() >= 4);

        // Stale disabled `vf` event after explicit Off must NOT flip Off back to Failed.
        mark_off(false);
        handle_vf_property_change(crate::mpv_manager::AjiFilterState::Disabled);
        assert_eq!(snapshot().phase, UpscaleRuntimePhase::Off);
    }
}
