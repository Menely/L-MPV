//! Подсистема динамических расцветок иконки L-MPV.
//!
//! Отвечает за:
//! - Предоставление 10 градиентных расцветок логотипа `assets/app-icon-svg.svg`.
//! - Мгновенное обновление системной иконки окон (`ICON_BIG` для панели задач Windows / Alt+Tab и `ICON_SMALL`).
//! - Атомарное обновление PE-иконки самого файла `l-mpv.exe` на диске с оповещением Проводника.

pub mod presets;
pub mod win_exe_resource;
pub mod win_window_icon;

pub use presets::{normalize_variant_id, DEFAULT_APP_ICON_VARIANT};
pub use win_exe_resource::cleanup_stale_exe_icon_backups;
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

/// IPC-команда мгновенной смены расцветки иконки приложения (панель задач, окна и `.exe` на диске).
#[tauri::command]
pub fn set_app_icon_variant(app: AppHandle, variant: String) -> Result<String, String> {
    let normalized = normalize_variant_id(&variant);

    // 1. Мгновенно обновляем системную иконку всех открытых окон (Панель задач Windows + Alt+Tab)
    apply_app_icon_to_all_windows(&app, normalized);

    // 2. Сохраняем выбор в портативный config/settings.json
    crate::commands::types::AppSettings::update_portable(|settings| {
        settings.ui.app_icon_variant = Some(normalized.to_string());
    })?;

    // 3. В фоне безопасно обновляем PE-ресурс самого exe-файла на диске для Проводника
    win_exe_resource::schedule_exe_icon_update(normalized);

    Ok(normalized.to_string())
}
