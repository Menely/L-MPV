//! Подсистема динамических расцветок иконки L-MPV.
//!
//! Отвечает за:
//! - Предоставление 20 расцветок логотипа `assets/app-icon-svg.svg` (10 градиентных и 10 однотонных).
//! - Обновление системной иконки окон (`WM_SETICON` и `GCLP_HICON`/`GCLP_HICONSM`) для Панели задач и Alt+Tab.
//! - Обновление `.ico`-значков зарегистрированных видео- и аудиоассоциаций Windows Explorer.
//! - Атомарное обновление PE-иконки файла `l-mpv.exe` (на лету или при закрытии плеера).

pub mod presets;
pub mod win_assoc_icon;
pub mod win_exe_resource;
pub mod win_window_icon;

pub use presets::{normalize_variant_id, DEFAULT_APP_ICON_VARIANT};
pub use win_assoc_icon::{resolve_assoc_icon_spec, update_registered_file_associations_icon};
pub use win_exe_resource::{
    apply_pending_exe_icon_on_exit, cleanup_stale_exe_icon_backups, ensure_exe_icon_matches_saved,
};
pub use win_window_icon::{apply_window_icon as apply_app_icon_to_window, cleanup_window_icons};

use tauri::{AppHandle, Manager};

/// Применяет выбранную расцветку ко всем открытым окнам приложения (`main`, `mediainfo`).
pub fn apply_app_icon_to_all_windows(app: &AppHandle, variant_id: &str) {
    let normalized = normalize_variant_id(variant_id);
    for label in ["main", "mediainfo"] {
        if let Some(win) = app.get_webview_window(label) {
            apply_app_icon_to_window(&win, normalized);
        }
    }
}

/// Возвращает сохранённый в `config/settings.json` идентификатор расцветки иконки.
pub fn get_saved_app_icon_variant() -> &'static str {
    let settings = crate::commands::types::AppSettings::load_portable();
    match settings.ui.app_icon_variant.as_deref() {
        Some(raw) => normalize_variant_id(raw),
        None => DEFAULT_APP_ICON_VARIANT,
    }
}

/// В фоновом потоке синхронизирует `.ico` ассоциаций файлов и состояние `.exe` при запуске плеера.
pub fn sync_icon_assets_on_startup(variant_id: &'static str) {
    std::thread::Builder::new()
        .name("lmpv-icon-startup-sync".to_string())
        .spawn(move || {
            win_assoc_icon::update_registered_file_associations_icon(variant_id);
            win_exe_resource::ensure_exe_icon_matches_saved(variant_id);
        })
        .ok();
}

/// Повторно применяет сохранённую расцветку ко всем открытым окнам (например, сразу после `ShowWindow`).
#[tauri::command]
pub fn sync_window_app_icon(app: AppHandle) -> String {
    let saved = get_saved_app_icon_variant();
    apply_app_icon_to_all_windows(&app, saved);
    saved.to_string()
}

/// IPC-команда смены расцветки иконки приложения (окна, панель задач, ассоциации файлов и `.exe`).
#[tauri::command]
pub fn set_app_icon_variant(app: AppHandle, variant: String) -> Result<String, String> {
    let normalized = normalize_variant_id(&variant);

    // 1. Обновляем системную иконку всех открытых окон (Панель задач Windows + Alt+Tab)
    apply_app_icon_to_all_windows(&app, normalized);

    // 2. Сохраняем выбор в портативный config/settings.json
    crate::commands::types::AppSettings::update_portable(|settings| {
        settings.ui.app_icon_variant = Some(normalized.to_string());
    })?;

    // 3. В фоне обновляем .ico ассоциаций видео/аудио файлов и PE-ресурс самого exe на диске
    std::thread::Builder::new()
        .name("lmpv-assoc-icon".to_string())
        .spawn(move || {
            win_assoc_icon::update_registered_file_associations_icon(normalized);
        })
        .ok();
    win_exe_resource::schedule_exe_icon_update(normalized);

    Ok(normalized.to_string())
}
