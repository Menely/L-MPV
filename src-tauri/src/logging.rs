//! Centralized logging, rotation, and crash-handling module for L-MPV.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::Instant;

/// Thread synchronization for writing and rotating `logs/error.log`.
static LOG_WRITE_LOCK: Mutex<()> = Mutex::new(());

/// Last-write timestamps for throttled warnings, keyed by message hash.
static THROTTLE_STATE: LazyLock<Mutex<HashMap<u64, Instant>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Maximum number of tracked throttle keys before evicting an arbitrary old one.
const THROTTLE_MAX_ENTRIES: usize = 512;

/// Sequential counter to prevent test file collisions during concurrent writability checks.
static TEST_FILE_SEQ: AtomicU64 = AtomicU64::new(0);

/// Maximum length of a single diagnostic entry in characters.
const MAX_LOG_DETAILS_CHARS: usize = 2000;

/// Maximum error log file size before rotation (2 MB).
pub const MAX_ERROR_LOG_SIZE: u64 = 2 * 1024 * 1024;

/// Maximum MPV log file size before rotation (2 MB).
pub const MAX_MPV_LOG_SIZE: u64 = 2 * 1024 * 1024;

/// Maximum number of retained TensorRT compilation logs.
pub const MAX_TRT_BUILD_LOGS: usize = 3;

/// Public snapshot of the current logging subsystem state for the settings UI.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct LoggingStatus {
    /// Actual working directory where logs/error.log and mpv.log are currently written.
    pub active_directory: String,
    /// User-configured mode ("portable" | "appdata" | "custom").
    pub configured_mode: String,
    /// User-configured custom path (when mode == "custom").
    pub configured_custom_path: Option<String>,
    /// Target path chosen by user (before permission check).
    pub target_directory: String,
    /// Whether the target directory is writable without errors.
    pub is_target_writable: bool,
    /// Whether emergency fallback is active (if writing to target directory failed).
    pub is_fallback_active: bool,
    /// Human-readable error reason (if writing to target folder failed).
    pub error_reason: Option<String>,
    /// Specific action/recommendation for the user.
    pub recommended_action: Option<String>,
}

#[derive(Debug, Clone)]
struct LoggingStateInternal {
    exe_dir: PathBuf,
    configured_mode: String,
    configured_custom_path: Option<String>,
    target_directory: PathBuf,
    active_directory: PathBuf,
    is_target_writable: bool,
    is_fallback_active: bool,
    error_reason: Option<String>,
    recommended_action: Option<String>,
}

impl LoggingStateInternal {
    fn to_status(&self) -> LoggingStatus {
        LoggingStatus {
            active_directory: self.active_directory.to_string_lossy().to_string(),
            configured_mode: self.configured_mode.clone(),
            configured_custom_path: self.configured_custom_path.clone(),
            target_directory: self.target_directory.to_string_lossy().to_string(),
            is_target_writable: self.is_target_writable,
            is_fallback_active: self.is_fallback_active,
            error_reason: self.error_reason.clone(),
            recommended_action: self.recommended_action.clone(),
        }
    }
}

static RUNTIME_LOGGING_STATE: Mutex<Option<LoggingStateInternal>> = Mutex::new(None);

/// Converts days since Unix epoch to calendar date `(year, month, day)`.
pub fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (y, m, d)
}

/// Converts calendar date `(year, month, day)` to days since Unix epoch.
pub fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u32;
    let m_adj = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * m_adj + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe as i64 - 719468
}

/// Returns current local `(year, month, day, hour)` of the system.
pub fn current_local_date_parts() -> (i64, u32, u32, usize) {
    #[cfg(windows)]
    {
        #[repr(C)]
        struct SystemTimeWin {
            year: u16,
            month: u16,
            day_of_week: u16,
            day: u16,
            hour: u16,
            minute: u16,
            second: u16,
            milliseconds: u16,
        }
        extern "system" {
            fn GetLocalTime(lpSystemTime: *mut SystemTimeWin);
        }
        let mut st = SystemTimeWin {
            year: 0,
            month: 0,
            day_of_week: 0,
            day: 0,
            hour: 0,
            minute: 0,
            second: 0,
            milliseconds: 0,
        };
        unsafe { GetLocalTime(&mut st) };
        (st.year as i64, st.month as u32, st.day as u32, (st.hour as usize).min(23))
    }
    #[cfg(not(windows))]
    {
        let duration = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default();
        let total_secs = duration.as_secs();
        let hour = ((total_secs % 86400) / 3600) as usize;
        let (y, m, d) = civil_from_days((total_secs / 86400) as i64);
        (y, m, d, hour.min(23))
    }
}

/// Returns the current local system time in a readable format: "YYYY-MM-DD HH:MM:SS.mmm".
pub fn format_local_timestamp() -> String {
    #[cfg(windows)]
    {
        #[repr(C)]
        struct SystemTimeWin {
            year: u16,
            month: u16,
            day_of_week: u16,
            day: u16,
            hour: u16,
            minute: u16,
            second: u16,
            milliseconds: u16,
        }
        extern "system" {
            fn GetLocalTime(lpSystemTime: *mut SystemTimeWin);
        }
        let mut st = SystemTimeWin {
            year: 0,
            month: 0,
            day_of_week: 0,
            day: 0,
            hour: 0,
            minute: 0,
            second: 0,
            milliseconds: 0,
        };
        unsafe { GetLocalTime(&mut st) };
        format!(
            "{:04}-{:02}-{:02} {:02}:{:02}:{:02}.{:03}",
            st.year, st.month, st.day, st.hour, st.minute, st.second, st.milliseconds
        )
    }
    #[cfg(not(windows))]
    {
        let now = std::time::SystemTime::now();
        let duration = now.duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
        let total_secs = duration.as_secs();
        let millis = duration.subsec_millis();

        let day_secs = total_secs % 86400;
        let hours = day_secs / 3600;
        let minutes = (day_secs % 3600) / 60;
        let seconds = day_secs % 60;
        let (y, m, d) = civil_from_days((total_secs / 86400) as i64);

        format!(
            "{:04}-{:02}-{:02} {:02}:{:02}:{:02}.{:03} UTC",
            y, m, d, hours, minutes, seconds, millis
        )
    }
}

/// Rotates a log file if its current size exceeds `max_bytes`.
///
/// The original file is moved to `<filename>.old` (the previous `.old` is removed).
pub fn rotate_log_file(log_path: &Path, max_bytes: u64) {
    if let Ok(meta) = fs::metadata(log_path) {
        if meta.len() >= max_bytes {
            let mut old_path = log_path.to_path_buf();
            let old_name = format!(
                "{}.old",
                log_path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("log")
            );
            old_path.set_file_name(old_name);
            let _ = fs::remove_file(&old_path);
            let _ = fs::rename(log_path, &old_path);
        }
    }
}

/// Logs directory in portable mode (logs subdirectory next to the executable).
pub fn get_default_portable_logs_dir(exe_dir: Option<&Path>) -> PathBuf {
    exe_dir
        .map(|p| p.to_path_buf())
        .or_else(|| {
            std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|p| p.to_path_buf()))
        })
        .unwrap_or_else(|| PathBuf::from("."))
        .join("logs")
}

/// Base user application data directory (%LOCALAPPDATA%\L-MPV).
fn get_appdata_root_dir() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(local_appdata) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(local_appdata).join("L-MPV");
        }
        if let Ok(appdata) = std::env::var("APPDATA") {
            return PathBuf::from(appdata).join("L-MPV");
        }
    }
    #[cfg(not(windows))]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            return PathBuf::from(xdg).join("l-mpv");
        }
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join(".local/share/l-mpv");
        }
    }
    std::env::temp_dir().join("L-MPV")
}

/// User system logs directory (%LOCALAPPDATA%\L-MPV\logs).
pub fn get_appdata_logs_dir() -> PathBuf {
    get_appdata_root_dir().join("logs")
}

/// Resolves a guaranteed writable directory for the WebView2 profile
/// (portable `data/webview` with automatic fallback to AppData / TEMP).
pub fn resolve_webview_data_dir(exe_dir: &Path) -> PathBuf {
    let portable = exe_dir.join("data").join("webview");
    if check_directory_writable(&portable).is_ok() {
        return portable;
    }
    let appdata = get_appdata_root_dir().join("webview");
    if check_directory_writable(&appdata).is_ok() {
        return appdata;
    }
    let temp = std::env::temp_dir().join("L-MPV").join("webview");
    let _ = fs::create_dir_all(&temp);
    temp
}

/// Emergency logs directory in OS temp folder (%TEMP%\L-MPV\logs).
pub fn get_temp_fallback_logs_dir() -> PathBuf {
    std::env::temp_dir().join("L-MPV").join("logs")
}

/// Human-readable explanation of directory access error with practical recommendations.
fn explain_io_error(error: &std::io::Error, dir: &Path) -> (String, String) {
    let path_str = dir.to_string_lossy();
    match error.kind() {
        std::io::ErrorKind::PermissionDenied => (
            format!(
                "Отказано в доступе к каталогу «{path_str}». Папка защищена операционной системой Windows (UAC) или требует прав администратора."
            ),
            "Рекомендуется: 1) Переключить сохранение логов на «В системной папке пользователя (AppData)»; 2) Либо запустить плеер от имени администратора; 3) Либо переместить плеер из защищённой папки (например, Program Files) в обычный каталог (C:\\L-MPV или D:\\).".to_string(),
        ),
        std::io::ErrorKind::ReadOnlyFilesystem => (
            format!(
                "Накопитель или файловая система с каталогом «{path_str}» защищена от записи (Read-Only)."
            ),
            "Снимите аппаратную или программную защиту от записи с накопителя, либо переключите логи на системную папку AppData.".to_string(),
        ),
        _ => (
            format!("Не удалось получить доступ к каталогу «{path_str}»: {error}"),
            "Проверьте правильность пути, наличие свободного места на накопителе и права текущего пользователя Windows.".to_string(),
        ),
    }
}

/// Checks whether a directory can be created and a test file written and deleted.
/// A sequential atomic suffix prevents races during concurrent calls from multiple threads.
pub fn check_directory_writable(dir: &Path) -> Result<(), (String, String)> {
    if let Err(e) = fs::create_dir_all(dir) {
        return Err(explain_io_error(&e, dir));
    }
    let seq = TEST_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
    let test_file = dir.join(format!(".write_test_{}_{}", std::process::id(), seq));
    match OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&test_file)
    {
        Ok(mut f) => {
            let write_res = f.write_all(b"test");
            drop(f);
            let _ = fs::remove_file(&test_file);
            if let Err(e) = write_res {
                return Err(explain_io_error(&e, dir));
            }
            Ok(())
        }
        Err(e) => Err(explain_io_error(&e, dir)),
    }
}

/// Picks the first guaranteed-writable fallback logs directory.
fn select_fallback_directory(failed_target: &Path) -> PathBuf {
    let fallback_appdata = get_appdata_logs_dir();
    if failed_target != fallback_appdata && check_directory_writable(&fallback_appdata).is_ok() {
        return fallback_appdata;
    }
    let temp_logs = get_temp_fallback_logs_dir();
    if check_directory_writable(&temp_logs).is_ok() {
        return temp_logs;
    }
    std::env::temp_dir()
}

/// Resolves target and active log directories based on settings and actual write permissions.
fn resolve_logging_state(
    exe_dir: &Path,
    mode: &str,
    custom_path: Option<&str>,
) -> LoggingStateInternal {
    let normalized_mode = match mode.trim().to_ascii_lowercase().as_str() {
        "appdata" => "appdata",
        "custom" => "custom",
        _ => "portable",
    };

    let sanitized_custom = custom_path
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(str::to_string);

    let target_directory = match normalized_mode {
        "appdata" => get_appdata_logs_dir(),
        "custom" => sanitized_custom
            .as_deref()
            .map(PathBuf::from)
            .unwrap_or_else(|| get_default_portable_logs_dir(Some(exe_dir))),
        _ => get_default_portable_logs_dir(Some(exe_dir)),
    };

    match check_directory_writable(&target_directory) {
        Ok(()) => LoggingStateInternal {
            exe_dir: exe_dir.to_path_buf(),
            configured_mode: normalized_mode.to_string(),
            configured_custom_path: sanitized_custom,
            target_directory: target_directory.clone(),
            active_directory: target_directory,
            is_target_writable: true,
            is_fallback_active: false,
            error_reason: None,
            recommended_action: None,
        },
        Err((reason, action)) => LoggingStateInternal {
            exe_dir: exe_dir.to_path_buf(),
            configured_mode: normalized_mode.to_string(),
            configured_custom_path: sanitized_custom,
            active_directory: select_fallback_directory(&target_directory),
            target_directory,
            is_target_writable: false,
            is_fallback_active: true,
            error_reason: Some(reason),
            recommended_action: Some(action),
        },
    }
}

/// Initializes logging configuration on player startup.
/// Returns the active working directory for logs.
pub fn init_logging_config(
    exe_dir: &Path,
    settings: &crate::commands::AppSettings,
) -> PathBuf {
    let mode = settings
        .logging_directory_mode
        .as_deref()
        .unwrap_or("portable");
    let custom = settings.logging_custom_path.as_deref();
    let state = resolve_logging_state(exe_dir, mode, custom);
    let active_dir = state.active_directory.clone();

    if state.is_fallback_active {
        eprintln!(
            "[L-MPV LOGGING WARN] Log directory unavailable ({}); using {}",
            state.target_directory.display(),
            active_dir.display()
        );
    }

    let mut guard = RUNTIME_LOGGING_STATE.lock().unwrap_or_else(|p| p.into_inner());
    *guard = Some(state);
    drop(guard);

    active_dir
}

/// Returns current public logging status for the settings UI.
pub fn get_logging_status() -> LoggingStatus {
    let mut guard = RUNTIME_LOGGING_STATE.lock().unwrap_or_else(|p| p.into_inner());
    if guard.is_none() {
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|p| p.to_path_buf()))
            .unwrap_or_else(|| PathBuf::from("."));
        let settings = crate::commands::AppSettings::load_portable();
        let state = resolve_logging_state(
            &exe_dir,
            settings
                .logging_directory_mode
                .as_deref()
                .unwrap_or("portable"),
            settings.logging_custom_path.as_deref(),
        );
        *guard = Some(state);
    }

    let state = guard.as_mut().unwrap();
    match check_directory_writable(&state.target_directory) {
        Ok(()) if state.is_fallback_active => {
            state.active_directory = state.target_directory.clone();
            state.is_target_writable = true;
            state.is_fallback_active = false;
            state.error_reason = None;
            state.recommended_action = None;
        }
        Err((reason, action)) if !state.is_fallback_active => {
            state.is_target_writable = false;
            state.is_fallback_active = true;
            state.error_reason = Some(reason);
            state.recommended_action = Some(action);
            state.active_directory = select_fallback_directory(&state.target_directory);
        }
        _ => {}
    }

    state.to_status()
}

/// Switches user log storage mode with permission check and persists to settings.json.
pub fn set_logging_config(
    mode: &str,
    custom_path: Option<&str>,
) -> Result<LoggingStatus, String> {
    if mode.trim().eq_ignore_ascii_case("custom")
        && custom_path.map(str::trim).unwrap_or("").is_empty()
    {
        return Err("Не указан путь к пользовательскому каталогу логов.".to_string());
    }

    let exe_dir = {
        let guard = RUNTIME_LOGGING_STATE.lock().unwrap_or_else(|p| p.into_inner());
        guard.as_ref().map(|s| s.exe_dir.clone()).unwrap_or_else(|| {
            std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|p| p.to_path_buf()))
                .unwrap_or_else(|| PathBuf::from("."))
        })
    };

    let new_state = resolve_logging_state(&exe_dir, mode, custom_path);
    prepare_session_logs(&new_state.active_directory);

    let mode_str = new_state.configured_mode.clone();
    let custom_str = new_state.configured_custom_path.clone();
    let status = new_state.to_status();

    // Update active state in memory immediately, even if config/settings.json is read-only
    {
        let mut guard = RUNTIME_LOGGING_STATE.lock().unwrap_or_else(|p| p.into_inner());
        *guard = Some(new_state);
    }

    if let Err(save_err) = crate::commands::AppSettings::update_portable(|s| {
        s.logging_directory_mode = Some(mode_str);
        s.logging_custom_path = custom_str;
    }) {
        log_warn(
            "logging",
            &format!(
                "Log directory changed for this session, but settings.json could not be saved: {save_err}"
            ),
        );
    }

    log_info(
        "logging",
        &format!(
            "Log directory changed to {} (mode: {})",
            status.active_directory, status.configured_mode
        ),
    );

    Ok(status)
}

/// Returns the current absolute path to the working logs/ directory.
pub fn get_logs_dir() -> PathBuf {
    let guard = RUNTIME_LOGGING_STATE.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(ref state) = *guard {
        return state.active_directory.clone();
    }
    get_default_portable_logs_dir(None)
}

/// Normalizes message text onto a single line with length limit.
fn sanitize_log_fragment(text: &str, max_chars: usize) -> String {
    let normalized = text.replace(['\r', '\n'], " ");
    let trimmed = normalized.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let truncated: String = trimmed.chars().take(max_chars).collect();
    format!("{truncated}...")
}

/// Writes a message of arbitrary level (`ERROR`, `WARN`, `INFO`) into `error.log`.
pub fn log_message(level: &str, context: &str, details: &str) {
    let normalized_level = match level.trim().to_ascii_uppercase().as_str() {
        "ERROR" => "ERROR",
        "WARN" | "WARNING" => "WARN",
        "INFO" => "INFO",
        _ => "WARN",
    };
    let clean_context = sanitize_log_fragment(context, 96);
    let clean_details = sanitize_log_fragment(details, MAX_LOG_DETAILS_CHARS);

    let _guard = LOG_WRITE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let logs_dir = get_logs_dir();
    let _ = fs::create_dir_all(&logs_dir);
    let error_log_path = logs_dir.join("error.log");

    rotate_log_file(&error_log_path, MAX_ERROR_LOG_SIZE);

    let write_res = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&error_log_path)
        .and_then(|mut file| {
            let timestamp = format_local_timestamp();
            writeln!(
                file,
                "[{}] [{}] [{}] {}",
                timestamp, normalized_level, clean_context, clean_details
            )
        });

    if let Err(write_err) = write_res {
        // Emergency fallback to OS temp file if writing to the chosen log dir also failed
        let emergency_dir = get_temp_fallback_logs_dir();
        let _ = fs::create_dir_all(&emergency_dir);
        let emergency_path = emergency_dir.join("emergency_error.log");
        if let Ok(mut ef) = OpenOptions::new().create(true).append(true).open(&emergency_path) {
            let timestamp = format_local_timestamp();
            let _ = writeln!(
                ef,
                "[{}] [{}] [{}] {} (Write error: {})",
                timestamp, normalized_level, clean_context, clean_details, write_err
            );
        }
        let timestamp = format_local_timestamp();
        eprintln!(
            "[{}] [{}] [{}] {} (File write failed: {})",
            timestamp, normalized_level, clean_context, clean_details, write_err
        );
    }
}

/// Writes a backend system error to `logs/error.log` with rotation check.
pub fn log_error(context: &str, error_details: &str) {
    log_message("ERROR", context, error_details);
}

/// Writes a default-degradation warning to `logs/error.log`.
pub fn log_warn(context: &str, details: &str) {
    log_message("WARN", context, details);
}

/// Decides whether a throttled warning may be emitted: always true on first
/// sight, then at most once per `window_secs` for the identical message.
pub(crate) fn should_emit_throttled(key: u64, window_secs: u64) -> bool {
    let now = Instant::now();
    let mut guard = THROTTLE_STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    match guard.get(&key) {
        Some(&last) if now.duration_since(last).as_secs() < window_secs => false,
        _ => {
            guard.insert(key, now);
            if guard.len() > THROTTLE_MAX_ENTRIES {
                // Evict an arbitrary old key (never the one just inserted)
                // to bound memory without losing the current decision.
                if let Some(&victim) = guard.keys().find(|&&k| k != key) {
                    guard.remove(&victim);
                }
            }
            true
        }
    }
}

fn throttle_key(context: &str, details: &str) -> u64 {
    use std::collections::hash_map::DefaultHasher;
    let mut hasher = DefaultHasher::new();
    context.hash(&mut hasher);
    details.hash(&mut hasher);
    hasher.finish()
}

/// Warns at most once per `window_secs` for an identical message; the first
/// occurrence always passes. Use for hot paths (per-frame/per-file fallbacks)
/// where an unthrottled warn would flood `logs/error.log`.
pub fn log_warn_throttled(context: &str, details: &str, window_secs: u64) {
    if should_emit_throttled(throttle_key(context, details), window_secs) {
        log_warn(context, details);
    }
}

/// Logs an error at most once per `window_secs` for an identical message; the
/// first occurrence always passes. Prevents repeating native filter errors
/// from flooding `logs/error.log` while preserving every distinct failure line.
pub fn log_error_throttled(context: &str, details: &str, window_secs: u64) {
    if should_emit_throttled(throttle_key(context, details), window_secs) {
        log_error(context, details);
    }
}

/// Writes an INFO diagnostic event (e.g., subsystem recovery).
pub fn log_info(context: &str, details: &str) {
    log_message("INFO", context, details);
}

/// Safely writes a panic report with cascading path fallbacks without panicking or writing to CWD.
pub fn write_panic_report(logs_dir: &Path, location: &str, payload: &str) {
    let timestamp = format_local_timestamp();
    let report_line = format!(
        "[{}] [CRASH/PANIC] Location: {}, Error: {}",
        timestamp, location, payload
    );

    let _ = fs::create_dir_all(logs_dir);
    let error_log_path = logs_dir.join("error.log");
    rotate_log_file(&error_log_path, MAX_ERROR_LOG_SIZE);

    let mut candidate_paths = Vec::with_capacity(3);
    candidate_paths.push(error_log_path);
    if let Some(parent) = logs_dir.parent() {
        if !parent.as_os_str().is_empty() {
            candidate_paths.push(parent.join("fallback_error.log"));
            candidate_paths.push(parent.join("data").join("fallback_error.log"));
        }
    }

    for path in candidate_paths {
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
            if writeln!(file, "{}", report_line).is_ok() {
                return;
            }
        }
    }

    let _ = writeln!(std::io::stderr(), "{}", report_line);
}

fn panic_logs_dir(state: &Mutex<Option<LoggingStateInternal>>, startup_dir: &Path) -> PathBuf {
    let guard = match state.try_lock() {
        Ok(guard) => guard,
        Err(std::sync::TryLockError::Poisoned(error)) => error.into_inner(),
        // A panic can happen while this same thread is changing the log directory.
        Err(std::sync::TryLockError::WouldBlock) => return startup_dir.to_path_buf(),
    };
    guard
        .as_ref()
        .map(|state| state.active_directory.clone())
        .unwrap_or_else(|| startup_dir.to_path_buf())
}

/// Installs the global Rust panic hook to record critical failures into `logs/error.log`.
pub fn setup_panic_hook(logs_dir: &Path) {
    let logs_dir_owned = logs_dir.to_path_buf();
    std::panic::set_hook(Box::new(move |panic_info| {
        let payload = panic_info
            .payload()
            .downcast_ref::<&str>()
            .cloned()
            .or_else(|| {
                panic_info
                    .payload()
                    .downcast_ref::<String>()
                    .map(|s| s.as_str())
            })
            .unwrap_or("Panic with a non-string payload");

        let location = panic_info
            .location()
            .map(|l| format!("{}:{}", l.file(), l.line()))
            .unwrap_or_else(|| "unknown location".to_string());

        let current_dir = panic_logs_dir(&RUNTIME_LOGGING_STATE, &logs_dir_owned);
        write_panic_report(&current_dir, &location, payload);
    }));
}

/// Cleans up and rotates old logs on player startup.
///
/// 1. Rotates `logs/mpv.log` if it exceeds 2 MB.
/// 2. Rotates `logs/error.log` if it exceeds 2 MB.
/// 3. Caps TensorRT compilation logs (`compile_*.log`) at `MAX_TRT_BUILD_LOGS`.
pub fn cleanup_logs_on_startup(logs_dir: &Path) {
    prepare_session_logs(logs_dir);
    prune_build_logs(logs_dir);
}

pub fn prepare_session_logs(logs_dir: &Path) {
    let _ = fs::create_dir_all(logs_dir);

    // Rotate mpv.log
    let mpv_log = logs_dir.join("mpv.log");
    rotate_log_file(&mpv_log, MAX_MPV_LOG_SIZE);

    // Rotate error.log
    let error_log = logs_dir.join("error.log");
    rotate_log_file(&error_log, MAX_ERROR_LOG_SIZE);
}

pub fn prune_build_logs(logs_dir: &Path) {
    // Clean up old TensorRT build logs (compile_*.log)
    if let Ok(entries) = fs::read_dir(logs_dir) {
        let mut compile_logs: Vec<PathBuf> = entries
            .flatten()
            .filter_map(|e| {
                let p = e.path();
                if p.is_file() {
                    let name = p.file_name()?.to_str()?;
                    if name.starts_with("compile_") && name.ends_with(".log") {
                        return Some(p);
                    }
                }
                None
            })
            .collect();

        if compile_logs.len() > MAX_TRT_BUILD_LOGS {
            compile_logs.sort_by_key(|p| {
                p.metadata()
                    .and_then(|m| m.modified())
                    .unwrap_or(std::time::SystemTime::UNIX_EPOCH)
            });

            for old in compile_logs.iter().take(compile_logs.len() - MAX_TRT_BUILD_LOGS) {
                let _ = fs::remove_file(old);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn panic_report_uses_the_current_log_directory_without_waiting_for_its_lock() {
        let startup = Path::new("startup-logs");
        let active = PathBuf::from("active-logs");
        let state = Mutex::new(Some(LoggingStateInternal {
            exe_dir: PathBuf::new(),
            configured_mode: "custom".into(),
            configured_custom_path: None,
            target_directory: active.clone(),
            active_directory: active.clone(),
            is_target_writable: true,
            is_fallback_active: false,
            error_reason: None,
            recommended_action: None,
        }));
        assert_eq!(panic_logs_dir(&state, startup), active);

        let _busy = state.lock().unwrap();
        assert_eq!(panic_logs_dir(&state, startup), startup);
    }

    #[test]
    fn тест_форматирования_времени() {
        let ts = format_local_timestamp();
        assert!(!ts.is_empty());
        // Must contain date hyphens and time colons
        assert!(ts.contains('-'));
        assert!(ts.contains(':'));
        assert!(ts.len() >= 19);
    }

    #[test]
    fn тест_ротации_лога() {
        let temp_dir = std::env::temp_dir().join(format!("l_mpv_log_test_{}", std::process::id()));
        let _ = fs::create_dir_all(&temp_dir);
        let log_file = temp_dir.join("test.log");
        let old_file = temp_dir.join("test.log.old");

        // Write 100 bytes
        fs::write(&log_file, vec![b'a'; 100]).unwrap();
        // Rotate at 50-byte threshold
        rotate_log_file(&log_file, 50);

        assert!(!log_file.exists());
        assert!(old_file.exists());
        assert_eq!(fs::metadata(&old_file).unwrap().len(), 100);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn тест_резервной_записи_паники_без_загрязнения_cwd() {
        let temp_dir = std::env::temp_dir().join(format!(
            "l_mpv_panic_fallback_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&temp_dir);
        fs::create_dir_all(&temp_dir).unwrap();

        // Create a file in place of the logs directory so opening logs/error.log is guaranteed to fail
        let blocked_logs_dir = temp_dir.join("logs");
        fs::write(&blocked_logs_dir, b"blocked").unwrap();

        let cwd_fallback = PathBuf::from("fallback_error.log");
        let existed_in_cwd = cwd_fallback.exists();

        write_panic_report(&blocked_logs_dir, "src/logging.rs:999", "Test panic");

        if !existed_in_cwd {
            assert!(
                !cwd_fallback.exists(),
                "fallback_error.log should stay out of the working directory"
            );
        }

        let parent_fallback = temp_dir.join("fallback_error.log");
        assert!(
            parent_fallback.exists(),
            "The fallback log should be written beside the logs directory"
        );
        let content = fs::read_to_string(&parent_fallback).unwrap();
        assert!(content.contains("[CRASH/PANIC]"));
        assert!(content.contains("Location: src/logging.rs:999, Error: Test panic"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn тест_проверки_доступности_каталога_на_запись() {
        let temp_dir = std::env::temp_dir().join(format!(
            "l_mpv_writable_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&temp_dir);

        // Directory doesn't exist yet — check_directory_writable must create and pass check
        assert!(check_directory_writable(&temp_dir).is_ok());

        // Create a file in place of subfolder — check must return a clear error
        let blocked = temp_dir.join("blocked_dir");
        fs::write(&blocked, b"file").unwrap();
        let check_res = check_directory_writable(&blocked);
        assert!(check_res.is_err());
        let (reason, action) = check_res.unwrap_err();
        assert!(!reason.is_empty());
        assert!(!action.is_empty());

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn тест_каскадного_разрешения_путей_логирования() {
        let temp_dir = std::env::temp_dir().join(format!(
            "l_mpv_resolve_state_test_{}",
            std::process::id()
        ));
        let _ = fs::create_dir_all(&temp_dir);

        // Portable mode
        let state_portable = resolve_logging_state(&temp_dir, "portable", None);
        assert_eq!(state_portable.configured_mode, "portable");
        assert_eq!(state_portable.target_directory, temp_dir.join("logs"));
        assert!(state_portable.is_target_writable);
        assert!(!state_portable.is_fallback_active);

        // Custom mode with blocked directory (file in path)
        let blocked_file = temp_dir.join("file_block");
        fs::write(&blocked_file, b"block").unwrap();
        let blocked_custom = blocked_file.join("sub_logs");

        let state_blocked = resolve_logging_state(
            &temp_dir,
            "custom",
            Some(blocked_custom.to_str().unwrap()),
        );
        assert_eq!(state_blocked.configured_mode, "custom");
        assert!(!state_blocked.is_target_writable);
        assert!(state_blocked.is_fallback_active);
        assert!(state_blocked.error_reason.is_some());
        assert!(state_blocked.recommended_action.is_some());
        // Must switch to an available fallback (appdata or temp)
        assert_ne!(state_blocked.active_directory, blocked_custom);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn тест_троттлинга_повторных_предупреждений() {
        // Unique key per run: the throttle map is process-global.
        let key = 0x9E37_79B9_7F4A_7C15u64 ^ (std::process::id() as u64);
        // First sight always passes.
        assert!(should_emit_throttled(key, 3600));
        // Immediate repeat within the window is suppressed.
        assert!(!should_emit_throttled(key, 3600));
        // A different message is not affected.
        assert!(should_emit_throttled(key.wrapping_add(1), 3600));
        // Zero window never suppresses.
        assert!(should_emit_throttled(key, 0));
    }
}
