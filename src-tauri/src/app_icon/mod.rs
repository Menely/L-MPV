//! Dynamic L-MPV app icon colorway subsystem.
//!
//! Responsible for:
//! - Providing 20 colorways of `assets/app-icon-svg.svg` (10 gradient and 10 solid).
//! - Updating system window icons (`WM_SETICON` and `GCLP_HICON`/`GCLP_HICONSM`) for Taskbar and Alt+Tab.
//! - Updating `.ico` icons for registered Windows Explorer video and audio file associations.
//! - Atomically updating the PE icon of `l-mpv.exe` (on the fly or on player exit).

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

/// Applies the selected colorway to all open application windows (`main`, `mediainfo`).
pub fn apply_app_icon_to_all_windows(app: &AppHandle, variant_id: &str) {
    let normalized = normalize_variant_id(variant_id);
    for label in ["main", "mediainfo"] {
        if let Some(win) = app.get_webview_window(label) {
            apply_app_icon_to_window(&win, normalized);
        }
    }
}

/// Returns the icon colorway identifier saved in `config/settings.json`.
pub fn get_saved_app_icon_variant() -> &'static str {
    let settings = crate::commands::types::AppSettings::load_portable();
    match settings.ui.app_icon_variant.as_deref() {
        Some(raw) => normalize_variant_id(raw),
        None => DEFAULT_APP_ICON_VARIANT,
    }
}

/// Synchronizes file-association `.ico` files and `.exe` state on a background thread at startup.
pub fn sync_icon_assets_on_startup(variant_id: &'static str) {
    std::thread::Builder::new()
        .name("lmpv-icon-startup-sync".to_string())
        .spawn(move || {
            win_assoc_icon::update_registered_file_associations_icon(variant_id);
            win_exe_resource::ensure_exe_icon_matches_saved(variant_id);
        })
        .ok();
}

/// Reapplies the saved colorway to all open windows (e.g., right after `ShowWindow`).
#[tauri::command]
pub fn sync_window_app_icon(app: AppHandle) -> String {
    let saved = get_saved_app_icon_variant();
    apply_app_icon_to_all_windows(&app, saved);
    saved.to_string()
}

/// IPC command to change the application icon colorway (windows, taskbar, file associations, and `.exe`).
#[tauri::command]
pub fn set_app_icon_variant(app: AppHandle, variant: String) -> Result<String, String> {
    let normalized = normalize_variant_id(&variant);

    // 1. Update the system icon of all open windows (Windows Taskbar + Alt+Tab)
    apply_app_icon_to_all_windows(&app, normalized);

    // 2. Save selection to portable config/settings.json
    crate::commands::types::AppSettings::update_portable(|settings| {
        settings.ui.app_icon_variant = Some(normalized.to_string());
    })?;

    // 3. In the background, update video/audio association .ico files and the exe PE resource on disk
    std::thread::Builder::new()
        .name("lmpv-assoc-icon".to_string())
        .spawn(move || {
            win_assoc_icon::update_registered_file_associations_icon(normalized);
        })
        .ok();
    win_exe_resource::schedule_exe_icon_update(normalized);

    Ok(normalized.to_string())
}
