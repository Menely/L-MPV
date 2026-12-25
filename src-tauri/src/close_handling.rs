//! Window close handling: mediainfo hide-vs-exit, main-window shutdown
//! sequence and process-exit cleanup.
//!
//! Moved out of `lib.rs` without behavior changes; both close paths and the
//! `ExitRequested` handler share the same ordered steps as before.

use crate::analytics;
use crate::app_icon;
use crate::commands::{self, PlayerState};
use crate::logging;
use crate::{updater, upscale};
use tauri::Manager;

/// MediaInfo window: prevent destruction and hide for instant reopening;
/// terminate the process when the main window is hidden (standalone mode).
pub fn handle_mediainfo_close(window: &tauri::Window, api: &tauri::CloseRequestApi) {
    use tauri::Emitter;
    // Prevent window destruction — hide it for instant reopening
    api.prevent_close();
    let _ = window.hide();
    // Notify the main window that MediaInfo closed to reset button highlight
    let _ = window.app_handle().emit("mediainfo-window-closed", ());
    // If the main player window is hidden (app launched only for MediaInfo), terminate the process
    if let Some(main_win) = window.app_handle().get_webview_window("main") {
        if !main_win.is_visible().unwrap_or(false) {
            upscale::shutdown_active_processes();
            window.app_handle().exit(0);
        }
    }
}

fn shutdown_background_services(app_handle: &tauri::AppHandle) {
    if let Some(thumbs) = app_handle.try_state::<commands::ThumbnailService>() {
        thumbs.shutdown();
    }
    if let Some(bitrate) = app_handle.try_state::<commands::LiveVideoBitrateService>() {
        bitrate.shutdown();
    }
    if let Some(heatmap) = app_handle.try_state::<commands::HeatmapTaskManager>() {
        heatmap.shutdown();
    }
}

/// Main window: stop services, persist position/history/analytics, apply a
/// staged update or pending icon change, then terminate the process.
pub fn handle_main_close(window: &tauri::Window) {
    if let Some(smtc_handle) = window.try_state::<crate::smtc::SmtcHandle>() {
        if let Ok(mut lock) = smtc_handle.0.lock() {
            if let Some(ref mut smtc) = *lock {
                let _ = smtc.clear();
            }
        }
    }
    shutdown_background_services(window.app_handle());
    let state = window.state::<PlayerState>();
    commands::save_current_playback_position(&state);
    commands::save_history_to_disk();
    commands::flush_screenshots_manifest();
    analytics::flush_to_disk();
    upscale::shutdown_active_processes();
    let staged_applied = match updater::apply_staged_update_on_exit() {
        Ok(applied) => applied,
        Err(err) => {
            let msg = format!("Ошибка отложенного применения обновления при выходе: {err}");
            eprintln!("[L-MPV] {msg}");
            logging::log_error("updater", &msg);
            false
        }
    };
    app_icon::cleanup_window_icons();
    app_icon::cleanup_stale_exe_icon_backups();
    if !staged_applied {
        app_icon::apply_pending_exe_icon_on_exit();
    }
    // Closing the main player window must completely terminate the application process
    window.app_handle().exit(0);
}

/// Process exit: stop background workers, persist position and history,
/// then apply a staged update or pending icon change.
pub fn handle_exit_requested(app_handle: &tauri::AppHandle) {
    shutdown_background_services(app_handle);
    let state = app_handle.state::<PlayerState>();
    commands::save_current_playback_position(&state);
    commands::save_history_to_disk();
    commands::flush_screenshots_manifest();
    upscale::shutdown_active_processes();
    let staged_applied = updater::apply_staged_update_on_exit().unwrap_or(false);
    if !staged_applied {
        app_icon::apply_pending_exe_icon_on_exit();
    }
}
