//! Main window setup: size, icon, mpv HWND binding, aspect-ratio subclass,
//! ambient backlight and SMTC initialization.
//!
//! Moved out of `lib.rs` without behavior changes.

use crate::app_icon;
use crate::commands::PlayerState;
use crate::logging;
use crate::window_aspect_ratio;
use tauri::Manager;

/// Sizes the window, applies the saved icon, binds the HWND to mpv and
/// initializes ambient blur plus SMTC. Mirrors the former `setup` prefix.
pub fn apply_window_setup(app: &tauri::AppHandle) {
    app_icon::cleanup_stale_exe_icon_backups();
    let window = app.get_webview_window("main").unwrap();
    let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize {
        width: 1280.0,
        height: 720.0,
    }));

    // Explicitly set the main window icon before attaching mpv and before showing the window,
    // so Windows Shell is guaranteed to receive the HICON without racing with D3D11/WebView2.
    let initial_icon_variant = app_icon::get_saved_app_icon_variant();
    app_icon::apply_app_icon_to_window(&window, initial_icon_variant);
    app_icon::sync_icon_assets_on_startup(initial_icon_variant);


    #[cfg(target_os = "windows")]
    {
        let hwnd = window.hwnd().unwrap();
        println!("[L-MPV] HWND получен: {:?}", hwnd);

        // Obtain access to mpv from Tauri State
        let state = app.state::<PlayerState>();

        // Bind HWND to mpv (Window ID)
        let hwnd_value = hwnd.0 as isize;
        if let Err(e) = state.mpv.set_property_string("wid", &hwnd_value.to_string()) {
            let msg = format!("Ошибка привязки HWND к mpv: {}", e);
            println!("[L-MPV] {msg}");
            logging::log_error("mpv-init", &msg);
        } else {
            println!("[L-MPV] Успешно привязан HWND к mpv: {}", hwnd_value);
            #[cfg(windows)]
            unsafe {
                use windows::Win32::UI::Shell::DragAcceptFiles;
                use windows::Win32::Foundation::HWND;
                // Disable native WM_DROPFILES because libmpv intercepts it and ignores input-drag-and-drop=no
                // Tauri WebView2 has its own OLE IDropTarget, so Drag & Drop in React will keep working.
                DragAcceptFiles(HWND(hwnd.0 as _), false);
            }

            // Install Win32 Subclassing for proportional resizing (Aspect Ratio Lock)
            if window_aspect_ratio::install_aspect_ratio_subclass(hwnd_value) {
                println!("[L-MPV] Win32 сабкласс пропорционального масштабирования успешно установлен");
            } else {
                let msg = "Не удалось установить сабкласс пропорционального масштабирования".to_string();
                eprintln!("[L-MPV] {msg}");
                logging::log_warn("window-aspect", &msg);
            }
        }

        // Apply saved Ambient Light (Blur) settings
        let saved_ambient = state.ambient_controller.get_settings();
        if let Err(e) = state.ambient_controller.apply(&saved_ambient) {
            let msg = format!("Ошибка инициализации Blur: {}", e);
            println!("[L-MPV] {msg}");
            logging::log_warn("ambient-blur", &msg);
        } else {
            println!("[L-MPV] Режим Blur инициализирован: {:?}", saved_ambient.mode);
        }

        // Initialize Windows System Media Transport Controls (SMTC)
        let smtc_handle = app.state::<crate::smtc::SmtcHandle>();
        match crate::smtc::SmtcService::new(hwnd_value, app.clone()) {
            Ok(smtc) => {
                if let Ok(mut lock) = smtc_handle.0.lock() {
                    *lock = Some(smtc);
                }
            }
            Err(err) => {
                logging::log_error("smtc-init", &format!("Не удалось инициализировать SMTC: {err}"));
            }
        }
    }
}
