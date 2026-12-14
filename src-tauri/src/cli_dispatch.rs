//! CLI dispatch: secondary-instance forwarding and post-setup startup routing.
//!
//! Moved out of `lib.rs` without behavior changes; `run()` keeps builder
//! wiring and delegates here for window lifecycle decisions.

use crate::app_icon;
use crate::commands::{self, PlayerState};
use crate::liquid_glass;
use crate::logging;
use crate::mediainfo;
use crate::updater;
use crate::analytics;
use tauri::Manager;

/// Result of parsing command-line arguments on launch or secondary invocation.
#[derive(Debug, Clone, Default)]
pub struct ParsedCliArgs {
    /// Path to the media file, if provided in the arguments.
    pub file_path: Option<String>,
    /// Flag to open the MediaInfo window (`--mediainfo`, `-mediainfo`, `/mediainfo`).
    pub open_mediainfo: bool,
}

/// Universal command-line argument parser.
pub fn parse_cli_args<I: IntoIterator<Item = String>>(args: I) -> ParsedCliArgs {
    let mut file_path = None;
    let mut open_mediainfo = false;

    for arg in args.into_iter().skip(1) {
        let lower = arg.to_lowercase();
        if lower == "--mediainfo" || lower == "-mediainfo" || lower == "/mediainfo" {
            open_mediainfo = true;
        } else if !arg.starts_with('-') && !arg.starts_with('/') && file_path.is_none() {
            file_path = Some(arg);
        }
    }

    ParsedCliArgs {
        file_path,
        open_mediainfo,
    }
}

/// Handles `--register-context-menu` / `--unregister-context-menu` early exits.
/// Returns true when a flag matched and the process should exit.
pub fn run_context_menu_cli_command(raw_args: &[String]) -> bool {
    use crate::system_integration;
    if raw_args.iter().any(|a| a == "--register-context-menu") {
        match system_integration::register_explorer_context_menu(None) {
            Ok(logs) => {
                for log in logs {
                    println!("{}", log);
                }
            }
            Err(e) => eprintln!("[ERROR] {}", e),
        }
        return true;
    }
    if raw_args.iter().any(|a| a == "--unregister-context-menu") {
        match system_integration::unregister_explorer_context_menu(None) {
            Ok(logs) => {
                for log in logs {
                    println!("{}", log);
                }
            }
            Err(e) => eprintln!("[ERROR] {}", e),
        }
        return true;
    }
    false
}

/// Forwards secondary launches to the running instance (single-instance mode).
pub fn handle_secondary_instance(
    app: &tauri::AppHandle,
    args: Vec<String>,
    _cwd: String,
) {
    use tauri::Emitter;
    use tauri::Manager;
    let cli = parse_cli_args(args);
    if let Some(ref path) = cli.file_path {
        if cli.open_mediainfo {
            let app = app.clone();
            let path = path.clone();
            tauri::async_runtime::spawn(async move {
                let _ = mediainfo::open_or_update_mediainfo_window(&app, &path);
            });
        } else {
            let _ = app.emit("open-file-cli", path);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
                app_icon::apply_app_icon_to_window(&window, app_icon::get_saved_app_icon_variant());
            }
        }
    } else {
        // Secondary launch without a file: show and focus the main window
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
            app_icon::apply_app_icon_to_window(&window, app_icon::get_saved_app_icon_variant());
        }
    }
}

/// Routes startup after window setup: analytics launch ping, Liquid Glass
/// prewarm, standalone MediaInfo, CLI file, post-update resume, or idle.
pub fn dispatch_cli_after_setup(
    app: &tauri::AppHandle,
    resume_exe_dir: &std::path::Path,
    initial_glass_theme: bool,
) -> Result<(), std::io::Error> {
    let cli = crate::startup_profiler::measure("cli_parse_second", || {
        parse_cli_args(std::env::args())
    });
    if !cli.open_mediainfo {
        crate::startup_profiler::measure("analytics_on_launch", || {
            analytics::on_app_launch(initial_glass_theme);
        });
    }
    if initial_glass_theme && !cli.open_mediainfo {
        let state = app.state::<PlayerState>();
        let glass_state = app.state::<liquid_glass::LiquidGlass>();
        crate::startup_profiler::measure("liquid_glass_prewarm", || {
            liquid_glass::prewarm_liquid_glass(&state, &glass_state, true);
        });
    }
    crate::startup_profiler::mark("dispatch_pre_route_done");
    if cli.open_mediainfo {
        crate::startup_profiler::set_launch_mode("mediainfo");
        let target_path = cli.file_path.as_deref().unwrap_or("");
        let app_handle = app.clone();
        if let Err(e) = mediainfo::open_or_update_mediainfo_window(&app_handle, target_path) {
            let msg = format!("Ошибка открытия автономного окна MediaInfo: {}", e);
            eprintln!("[L-MPV] {msg}");
            logging::log_error("mediainfo-startup", &msg);
        }
        // Main player window stays hidden in standalone MediaInfo mode
    } else if let Some(ref path) = cli.file_path {
        crate::startup_profiler::set_launch_mode("media");
        let state = app.state::<PlayerState>();
        let app_h = app.clone();
        commands::arm_startup_playback(&state, path)
            .map_err(std::io::Error::other)?;
        let open_res = crate::startup_profiler::measure("dispatch_open_file", || {
            commands::open_file_internal(&state, path, Some(&app_h))
        });
        if let Err(e) = open_res {
            let _ = commands::cancel_startup_playback(&state, true);
            let msg = format!("Ошибка открытия файла при запуске ({path}): {}", e);
            eprintln!("[L-MPV] {msg}");
            logging::log_error("startup-playback", &msg);
            let window = app.get_webview_window("main").unwrap();
            window.show().ok();
        }
    } else if let Some(resume) = updater::take_update_resume_session(resume_exe_dir) {
        crate::startup_profiler::set_launch_mode("update-resume");
        if std::path::Path::new(&resume.path).is_file() {
            let state = app.state::<PlayerState>();
            let app_h = app.clone();
            if !resume.paused {
                let _ = commands::arm_startup_playback(&state, &resume.path);
            }
            if let Err(e) = commands::open_file_after_update_resume(
                &state,
                &resume.path,
                resume.position,
                resume.paused,
                Some(&app_h),
            ) {
                let _ = commands::cancel_startup_playback(&state, !resume.paused);
                let msg = format!("Ошибка восстановления видео после обновления: {}", e);
                eprintln!("[L-MPV] {msg}");
                logging::log_error("update-resume", &msg);
                let window = app.get_webview_window("main").unwrap();
                window.show().ok();
            } else if resume.paused {
                let window = app.get_webview_window("main").unwrap();
                window.show().ok();
            }
        } else {
            let window = app.get_webview_window("main").unwrap();
            window.show().ok();
        }
    } else {
        crate::startup_profiler::set_launch_mode("empty");
        // Launch without a file: do NOT show the window here — a transparent window
        // before WebView renders causes a flash. The frontend will show the window
        // after the first frame (see startup_pending in App.tsx).
    }
    crate::startup_profiler::mark("dispatch_done");
    Ok(())
}
