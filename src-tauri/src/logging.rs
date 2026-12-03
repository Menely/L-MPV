//! Модуль централизованного логирования, ротации и обработки аварийных сбоев плеера L-MPV.

use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

/// Синхронизация потоков при записи и ротации `logs/error.log`.
static LOG_WRITE_LOCK: Mutex<()> = Mutex::new(());

/// Последовательный счётчик для исключения коллизий тестовых файлов при многопоточной проверке прав записи.
static TEST_FILE_SEQ: AtomicU64 = AtomicU64::new(0);

/// Максимальная длина одной диагностической записи в символах.
const MAX_LOG_DETAILS_CHARS: usize = 2000;

/// Максимальный размер файла лога ошибок перед ротацией (2 МБ).
pub const MAX_ERROR_LOG_SIZE: u64 = 2 * 1024 * 1024;

/// Максимальный размер лог-файла MPV перед ротацией (2 МБ).
pub const MAX_MPV_LOG_SIZE: u64 = 2 * 1024 * 1024;

/// Максимальное количество сохраняемых логов компиляции TensorRT.
pub const MAX_TRT_BUILD_LOGS: usize = 3;

/// Публичный снимок текущего состояния подсистемы логирования для интерфейса настроек.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct LoggingStatus {
    /// Фактический рабочий каталог, куда сейчас пишутся logs/error.log и mpv.log.
    pub active_directory: String,
    /// Настроенный пользователем режим ("portable" | "appdata" | "custom").
    pub configured_mode: String,
    /// Настроенный пользовательский путь (если mode == "custom").
    pub configured_custom_path: Option<String>,
    /// Целевой путь, выбранный пользователем (до проверки прав).
    pub target_directory: String,
    /// Доступен ли целевой каталог для записи без ошибок.
    pub is_target_writable: bool,
    /// Активирован ли аварийный fallback (если в целевой каталог записать не удалось).
    pub is_fallback_active: bool,
    /// Понятная причина ошибки на русском языке (если запись в целевую папку не удалась).
    pub error_reason: Option<String>,
    /// Конкретная инструкция/рекомендация для пользователя, что нужно сделать.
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

/// Преобразует число дней от Unix epoch в календарную дату `(year, month, day)`.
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

/// Преобразует календарную дату `(year, month, day)` в число дней от Unix epoch.
pub fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u32;
    let m_adj = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * m_adj + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe as i64 - 719468
}

/// Возвращает текущие локальные `(year, month, day, hour)` системы.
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

/// Получение текущего локального времени системы в читаемом формате: "YYYY-MM-DD HH:MM:SS.mmm".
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

/// Выполняет ротацию лог-файла, если его текущий размер превышает `max_bytes`.
///
/// Исходный файл перемещается в `<имя_файла>.old` (предыдущий `.old` удаляется).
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

/// Каталог логов в портативном режиме (подкаталог logs рядом с исполняемым файлом).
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

/// Базовый пользовательский каталог данных приложения (%LOCALAPPDATA%\L-MPV).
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

/// Системный каталог логов пользователя (%LOCALAPPDATA%\L-MPV\logs).
pub fn get_appdata_logs_dir() -> PathBuf {
    get_appdata_root_dir().join("logs")
}

/// Разрешает гарантированно доступный каталог для профиля WebView2
/// (портативный `data/webview` с автоматическим фоллбэком в AppData / TEMP).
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

/// Аварийный каталог логов во временной директории ОС (%TEMP%\L-MPV\logs).
pub fn get_temp_fallback_logs_dir() -> PathBuf {
    std::env::temp_dir().join("L-MPV").join("logs")
}

/// Человекочитаемое объяснение ошибки доступа к каталогу с практическими рекомендациями.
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

/// Проверяет каталог на возможность создания директории и тестовой записи/удаления файла.
/// Последовательный атомарный суффикс исключает гонки при одновременных вызовах из разных потоков.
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

/// Подбирает первый гарантированно доступный на запись резервный каталог логов.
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

/// Разрешает целевой и активный каталоги сохранения логов на основе настроек и фактических прав записи.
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

/// Инициализация конфигурации логирования при старте плеера.
/// Возвращает активный рабочий каталог для логов.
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
            "[L-MPV LOGGING WARN] Целевой каталог логов недоступен ({}). Активирован fallback: {}",
            state.target_directory.display(),
            active_dir.display()
        );
    }

    let mut guard = RUNTIME_LOGGING_STATE.lock().unwrap_or_else(|p| p.into_inner());
    *guard = Some(state);
    drop(guard);

    active_dir
}

/// Получение актуального публичного статуса логирования для UI настроек.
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

/// Переключение режима сохранения логов пользователем с проверкой прав и сохранением в settings.json.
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

    // Обновляем активное состояние в памяти сразу, даже если config/settings.json доступен только для чтения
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
                "Каталог логов переключен для текущей сессии, но не удалось записать settings.json: {save_err}"
            ),
        );
    }

    log_info(
        "logging",
        &format!(
            "Каталог сохранения логов переключен на: {} (режим: {})",
            status.active_directory, status.configured_mode
        ),
    );

    Ok(status)
}

/// Получение актуального абсолютного пути к рабочему каталогу logs/.
pub fn get_logs_dir() -> PathBuf {
    let guard = RUNTIME_LOGGING_STATE.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(ref state) = *guard {
        return state.active_directory.clone();
    }
    get_default_portable_logs_dir(None)
}

/// Нормализация текста сообщения в одну строку с ограничением длины.
fn sanitize_log_fragment(text: &str, max_chars: usize) -> String {
    let normalized = text.replace(['\r', '\n'], " ");
    let trimmed = normalized.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let truncated: String = trimmed.chars().take(max_chars).collect();
    format!("{truncated}...")
}

/// Запись сообщения произвольного уровня (`ERROR`, `WARN`, `INFO`) в `error.log`.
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
        // Аварийный fallback во временный файл ОС, если даже в выбранный лог-каталог запись сорвалась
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

/// Запись системной ошибки бэкенда в файл `logs/error.log` с проверкой ротации.
pub fn log_error(context: &str, error_details: &str) {
    log_message("ERROR", context, error_details);
}

/// Запись предупреждения о деградации функции по умолчанию в `logs/error.log`.
pub fn log_warn(context: &str, details: &str) {
    log_message("WARN", context, details);
}

/// Запись диагностического события уровня INFO (например, восстановление подсистемы).
pub fn log_info(context: &str, details: &str) {
    log_message("INFO", context, details);
}

/// Безопасная запись отчёта о панике с каскадным резервированием путей без паник и без записи в CWD.
pub fn write_panic_report(logs_dir: &Path, location: &str, payload: &str) {
    let timestamp = format_local_timestamp();
    let report_line = format!(
        "[{}] [CRASH/PANIC] Локация: {}, Ошибка: {}",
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

/// Установка глобального перехватчика паник Rust для фиксации критических сбоев в `logs/error.log`.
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
            .unwrap_or("Критический сбой выполнения (Box<dyn Any>)");

        let location = panic_info
            .location()
            .map(|l| format!("{}:{}", l.file(), l.line()))
            .unwrap_or_else(|| "неизвестный модуль".to_string());

        write_panic_report(&logs_dir_owned, &location, payload);
    }));
}

/// Очистка и ротация устаревших логов при старте плеера.
///
/// 1. Ротирует `logs/mpv.log`, если он превышает 2 МБ.
/// 2. Ротирует `logs/error.log`, если он превышает 2 МБ.
/// 3. Ограничивает количество логов компиляции TensorRT (`compile_*.log`) до `MAX_TRT_BUILD_LOGS`.
pub fn cleanup_logs_on_startup(logs_dir: &Path) {
    prepare_session_logs(logs_dir);
    prune_build_logs(logs_dir);
}

pub fn prepare_session_logs(logs_dir: &Path) {
    let _ = fs::create_dir_all(logs_dir);

    // Ротация mpv.log
    let mpv_log = logs_dir.join("mpv.log");
    rotate_log_file(&mpv_log, MAX_MPV_LOG_SIZE);

    // Ротация error.log
    let error_log = logs_dir.join("error.log");
    rotate_log_file(&error_log, MAX_ERROR_LOG_SIZE);
}

pub fn prune_build_logs(logs_dir: &Path) {
    // Очистка старых логов сборки TensorRT (compile_*.log)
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
    fn тест_форматирования_времени() {
        let ts = format_local_timestamp();
        assert!(!ts.is_empty());
        // Должен содержать дефисы даты и двоеточия времени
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

        // Записываем 100 байт
        fs::write(&log_file, vec![b'a'; 100]).unwrap();
        // Ротация при пороге 50 байт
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

        // Создаём файл на месте каталога logs, чтобы открытие logs/error.log гарантированно не удалось
        let blocked_logs_dir = temp_dir.join("logs");
        fs::write(&blocked_logs_dir, b"blocked").unwrap();

        let cwd_fallback = PathBuf::from("fallback_error.log");
        let existed_in_cwd = cwd_fallback.exists();

        write_panic_report(&blocked_logs_dir, "src/logging.rs:999", "Тестовый сбой");

        if !existed_in_cwd {
            assert!(
                !cwd_fallback.exists(),
                "Файл fallback_error.log не должен создаваться в CWD"
            );
        }

        let parent_fallback = temp_dir.join("fallback_error.log");
        assert!(
            parent_fallback.exists(),
            "Резервный лог должен быть создан в родительском каталоге рядом с logs/"
        );
        let content = fs::read_to_string(&parent_fallback).unwrap();
        assert!(content.contains("[CRASH/PANIC]"));
        assert!(content.contains("Тестовый сбой"));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn тест_проверки_доступности_каталога_на_запись() {
        let temp_dir = std::env::temp_dir().join(format!(
            "l_mpv_writable_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&temp_dir);

        // Каталог ещё не существует — check_directory_writable должен создать и успешно проверить
        assert!(check_directory_writable(&temp_dir).is_ok());

        // Создаём файл на месте подпапки — проверка должна вернуть понятную ошибку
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

        // Режим portable
        let state_portable = resolve_logging_state(&temp_dir, "portable", None);
        assert_eq!(state_portable.configured_mode, "portable");
        assert_eq!(state_portable.target_directory, temp_dir.join("logs"));
        assert!(state_portable.is_target_writable);
        assert!(!state_portable.is_fallback_active);

        // Режим custom с заблокированным каталогом (файл на пути)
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
        // Должен переключиться на доступный fallback (appdata или temp)
        assert_ne!(state_blocked.active_directory, blocked_custom);

        let _ = fs::remove_dir_all(&temp_dir);
    }
}
