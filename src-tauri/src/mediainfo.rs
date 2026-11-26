//! Модуль интеграции с нативной библиотекой MediaInfo.dll.
//!
//! Обеспечивает динамическую загрузку C-API библиотеки MediaInfo через libloading,
//! извлечение исчерпывающего текстового и JSON-отчёта обо всех потоках и метаданных
//! медиаконтейнера (видео, аудиодорожки, субтитры, кодеки, параметры кодирования).

use std::os::raw::c_void;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use libloading::{Library, Symbol};
use serde::{Deserialize, Serialize};
use tauri::State;
use crate::commands::PlayerState;

/// Результат детального анализа медиафайла библиотекой MediaInfo.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetailedMediaInfo {
    /// Полный структурированный текстовый отчёт (аналог вкладки MediaInfo в MPC-HC/BE).
    pub text: String,
    /// Полный отчёт в формате JSON для программного парсинга и отображения деревьев свойств.
    pub json: String,
}

static MEDIAINFO_API: OnceLock<Result<MediaInfoApi, String>> = OnceLock::new();
static REPORT_CACHE: OnceLock<std::sync::Mutex<crate::media_report_cache::ReportCache<DetailedMediaInfo>>> = OnceLock::new();

/// Символ строк C-API: в Windows `MediaInfo_*` принимает UTF-16 `wchar_t`, в Linux
/// `wchar_t` 32-битный, поэтому используется `MediaInfoA_*` с UTF-8 `char`.
#[cfg(windows)]
type MiChar = u16;
#[cfg(not(windows))]
type MiChar = u8;

#[cfg(windows)]
const SYMBOL_PREFIX: &str = "MediaInfo_";
#[cfg(not(windows))]
const SYMBOL_PREFIX: &str = "MediaInfoA_";

/// Набор динамически загружаемых символов C-API MediaInfo.
struct MediaInfoApi {
    _lib: &'static Library,
    new_fn: Symbol<'static, unsafe extern "C" fn() -> *mut c_void>,
    delete_fn: Symbol<'static, unsafe extern "C" fn(*mut c_void)>,
    open_fn: Symbol<'static, unsafe extern "C" fn(*mut c_void, *const MiChar) -> usize>,
    close_fn: Symbol<'static, unsafe extern "C" fn(*mut c_void)>,
    inform_fn: Symbol<'static, unsafe extern "C" fn(*mut c_void, usize) -> *const MiChar>,
    #[allow(dead_code)]
    option_fn: Symbol<'static, unsafe extern "C" fn(*mut c_void, *const MiChar, *const MiChar) -> *const MiChar>,
}

unsafe impl Send for MediaInfoApi {}
unsafe impl Sync for MediaInfoApi {}

impl MediaInfoApi {
    /// Получение синглтона API библиотеки (ленивая инициализация один раз).
    pub fn get() -> Result<&'static Self, String> {
        MEDIAINFO_API
            .get_or_init(Self::load)
            .as_ref()
            .map_err(|e| e.clone())
    }

    /// Загрузка библиотеки mediainfo.dll и связывание требуемых функций.
    fn load() -> Result<Self, String> {
        let dll_path = find_mediainfo_dll()?;
        
        unsafe {
            let lib = Library::new(&dll_path).map_err(|e| {
                format!(
                    "Не удалось динамически загрузить mediainfo.dll по пути '{}': {}",
                    dll_path.display(),
                    e
                )
            })?;

            // Продлеваем время жизни указателей символов до статической
            let static_lib: &'static Library = Box::leak(Box::new(lib));

            let new_fn = static_lib
                .get(format!("{SYMBOL_PREFIX}New\0").as_bytes())
                .map_err(|e| format!("Не найдена функция {SYMBOL_PREFIX}New: {e}"))?;
            let delete_fn = static_lib
                .get(format!("{SYMBOL_PREFIX}Delete\0").as_bytes())
                .map_err(|e| format!("Не найдена функция {SYMBOL_PREFIX}Delete: {e}"))?;
            let open_fn = static_lib
                .get(format!("{SYMBOL_PREFIX}Open\0").as_bytes())
                .map_err(|e| format!("Не найдена функция {SYMBOL_PREFIX}Open: {e}"))?;
            let close_fn = static_lib
                .get(format!("{SYMBOL_PREFIX}Close\0").as_bytes())
                .map_err(|e| format!("Не найдена функция {SYMBOL_PREFIX}Close: {e}"))?;
            let inform_fn = static_lib
                .get(format!("{SYMBOL_PREFIX}Inform\0").as_bytes())
                .map_err(|e| format!("Не найдена функция {SYMBOL_PREFIX}Inform: {e}"))?;
            let option_fn = static_lib
                .get(format!("{SYMBOL_PREFIX}Option\0").as_bytes())
                .map_err(|e| format!("Не найдена функция {SYMBOL_PREFIX}Option: {e}"))?;

            Ok(Self {
                _lib: static_lib,
                new_fn,
                delete_fn,
                open_fn,
                close_fn,
                inform_fn,
                option_fn,
            })
        }
    }
}

/// Поиск пути к файлу библиотеки mediainfo.dll по списку стандартных кандидатов.
pub fn find_mediainfo_dll() -> Result<PathBuf, String> {
    let mut candidates = Vec::new();

    // 1. Каталог исполняемого файла процесса
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join("mediainfo.dll"));
            candidates.push(exe_dir.join("resources").join("mediainfo.dll"));
        }
    }

    // 2. Относительные пути рабочей директории
    candidates.push(PathBuf::from("mediainfo.dll"));
    candidates.push(PathBuf::from("src-tauri").join("binaries").join("mediainfo.dll"));
    // Legacy-путь до реорганизации (src-tauri/mediainfo.dll) — оставлен для совместимости.
    candidates.push(PathBuf::from("src-tauri").join("mediainfo.dll"));
    candidates.push(PathBuf::from("Portable-L-MPV").join("mediainfo.dll"));

    for candidate in &candidates {
        if candidate.exists() {
            return Ok(candidate.clone());
        }
    }

    // В Linux библиотека приходит пакетом дистрибутива (libmediainfo) и ищется загрузчиком по soname.
    #[cfg(not(windows))]
    return Ok(PathBuf::from("libmediainfo.so.0"));

    #[cfg(windows)]
    Err(format!(
        "Файл библиотеки mediainfo.dll не найден. Проверенные пути: {:?}",
        candidates
    ))
}

/// Получение версии библиотеки MediaInfo через вызов C-API функции Option("Info_Version").
pub fn get_mediainfo_version() -> Result<String, String> {
    let api = MediaInfoApi::get()?;
    let option = to_wide("Info_Version");
    let empty = to_wide("");
    unsafe {
        let ptr = (api.option_fn)(std::ptr::null_mut(), option.as_ptr(), empty.as_ptr());
        let ver = from_wide_ptr(ptr);
        let trimmed = ver.trim();
        if trimmed.is_empty() {
            Ok("MediaInfo (версия не определена)".to_string())
        } else {
            Ok(trimmed.to_string())
        }
    }
}

/// Конвертация строкового среза в нуль-терминированный буфер строк C-API MediaInfo.
fn to_wide(s: &str) -> Vec<MiChar> {
    #[cfg(windows)]
    return s.encode_utf16().chain(std::iter::once(0)).collect();
    #[cfg(not(windows))]
    s.bytes().filter(|&b| b != 0).chain(std::iter::once(0)).collect()
}

/// Чтение нуль-терминированной строки C-API MediaInfo из нативного указателя.
unsafe fn from_wide_ptr(ptr: *const MiChar) -> String {
    if ptr.is_null() {
        return String::new();
    }
    let mut len = 0;
    while *ptr.add(len) != 0 {
        len += 1;
    }
    let slice = std::slice::from_raw_parts(ptr, len);
    #[cfg(windows)]
    return String::from_utf16_lossy(slice);
    #[cfg(not(windows))]
    String::from_utf8_lossy(slice).into_owned()
}

/// Проведение технического анализа медиафайла через библиотеку MediaInfo.dll.
///
/// Метод открывает указанный файл через MediaInfoLib в стандартном компактном режиме
/// и извлекает исчерпывающий текстовый отчёт обо всех потоках и метаданных.
pub fn analyze_media_file<P: AsRef<Path>>(path: P) -> Result<DetailedMediaInfo, String> {
    let path_ref = path.as_ref();
    let path_str = path_ref.to_string_lossy();
    let is_network_url = path_str.starts_with("http://")
        || path_str.starts_with("https://")
        || path_str.starts_with("rtmp://")
        || path_str.starts_with("mms://");

    if !is_network_url && !path_ref.exists() {
        return Err(format!(
            "Указанный файл для анализа не существует: {}",
            path_ref.display()
        ));
    }

    let api = MediaInfoApi::get()?;
    let wide_path = to_wide(&path_str);

    unsafe {
        let handle = (api.new_fn)();
        if handle.is_null() {
            return Err("Не удалось инициализировать дескриптор MediaInfo".to_string());
        }

        // Открываем медиафайл для анализа
        let open_res = (api.open_fn)(handle, wide_path.as_ptr());
        if open_res == 0 {
            (api.delete_fn)(handle);
            return Err(format!(
                "Библиотека MediaInfo не смогла открыть файл: {}",
                path_str
            ));
        }

        // Получение чистого классического текстового отчёта
        let text_ptr = (api.inform_fn)(handle, 0);
        let text_report = from_wide_ptr(text_ptr);

        // Закрываем файл и освобождаем дескриптор библиотеки
        (api.close_fn)(handle);
        (api.delete_fn)(handle);

        Ok(DetailedMediaInfo {
            text: text_report,
            json: String::new(),
        })
    }
}

/// Получение полного детального отчёта MediaInfo через библиотеку MediaInfo.dll.
#[tauri::command]
pub async fn get_detailed_media_info(
    path: Option<String>,
    state: State<'_, PlayerState>,
) -> Result<DetailedMediaInfo, String> {
    let file_path = match path {
        Some(p) if !p.trim().is_empty() => p,
        _ => {
            let current = state.mpv.get_property_string("path").unwrap_or_default();
            if current.trim().is_empty() {
                return Err("Файл не воспроизводится и путь к медиа не указан".to_string());
            }
            current
        }
    };
    // MediaInfo.dll анализирует файлы; страницу сайта (YouTube и т.п.) он не откроет.
    if crate::commands::streaming::is_remote_source(&file_path) {
        return Err("STREAM_NOT_SUPPORTED".to_string());
    }

    tokio::task::spawn_blocking(move || {
        REPORT_CACHE.get_or_init(|| std::sync::Mutex::new(crate::media_report_cache::ReportCache::new()))
            .lock().map_err(|e| e.to_string())?
            .get_or_load(Path::new(&file_path), || analyze_media_file(&file_path))
    })
    .await
    .map_err(|e| format!("Ошибка задачи асинхронного анализа MediaInfo: {e}"))?
}

/// Проверка, было ли приложение запущено исключительно для показа MediaInfo.
#[tauri::command]
pub fn is_standalone_mode(state: State<'_, PlayerState>) -> bool {
    state.startup_open_mediainfo.load(std::sync::atomic::Ordering::Relaxed)
}

static STANDALONE_PATH: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// Сохранение пути к файлу для автономного окна MediaInfo.
pub fn set_standalone_target_path(path: &str) {
    if let Ok(mut lock) = STANDALONE_PATH.lock() {
        *lock = Some(path.to_string());
    }
}

/// Получение сохраненного пути к файлу для автономного окна MediaInfo.
#[tauri::command]
pub fn get_standalone_mediainfo_path() -> Option<String> {
    STANDALONE_PATH.lock().ok().and_then(|lock| lock.clone())
}

/// Create the window on first use, then retain/reuse it on subsequent opens.
/// Call from setup or an async command, never a synchronous Windows event handler.
pub fn open_or_update_mediainfo_window(app: &tauri::AppHandle, path: &str) -> Result<(), String> {
    use tauri::{Emitter, Manager};
    set_standalone_target_path(path);

    let win = if let Some(win) = app.get_webview_window("mediainfo") {
        win
    } else {
        let config = app
            .config()
            .app
            .windows
            .iter()
            .find(|config| config.label == "mediainfo")
            .ok_or_else(|| "Окно 'mediainfo' не найдено в конфигурации приложения".to_string())?;
        let created = tauri::WebviewWindowBuilder::from_config(app, config)
            .map_err(|e| e.to_string())?
            .build()
            .map_err(|e| e.to_string())?;
        let _ = created.set_always_on_top(true);
        created
    };
    let _ = win.show();
    let _ = win.unminimize();
    let _ = win.set_focus();
    let _ = win.emit("load-mediainfo-path", path);
    let _ = app.emit("mediainfo-window-opened", ());
    Ok(())
}

static MEDIAINFO_OPEN_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Команда открытия автономного окна MediaInfo из интерфейса плеера.
#[tauri::command]
pub async fn open_mediainfo_window(
    app: tauri::AppHandle,
    path: Option<String>,
    state: State<'_, PlayerState>,
) -> Result<(), String> {
    let _opening = MEDIAINFO_OPEN_LOCK.lock().await;
    let file_path = match path {
        Some(p) if !p.trim().is_empty() => p,
        _ => {
            let current = state.mpv.get_property_string("path").unwrap_or_default();
            if current.trim().is_empty() {
                return Err("Файл не воспроизводится и путь к медиа не указан".to_string());
            }
            current
        }
    };
    open_or_update_mediainfo_window(&app, &file_path)
}

/// Команда переключения (показать/скрыть) независимого окна MediaInfo.
#[tauri::command]
pub async fn toggle_mediainfo_window(
    app: tauri::AppHandle,
    path: Option<String>,
    state: State<'_, PlayerState>,
) -> Result<(), String> {
    let _opening = MEDIAINFO_OPEN_LOCK.lock().await;
    use tauri::{Emitter, Manager};

    let file_path = match path {
        Some(p) if !p.trim().is_empty() => p,
        _ => state.mpv.get_property_string("path").unwrap_or_default(),
    };

    if let Some(win) = app.get_webview_window("mediainfo") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
            let _ = app.emit("mediainfo-window-closed", ());
            return Ok(());
        }
    }

    if file_path.trim().is_empty() {
        return Err("Файл не воспроизводится и путь к медиафайлу не передан".to_string());
    }

    open_or_update_mediainfo_window(&app, &file_path)
}
