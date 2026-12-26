//! System integration: screenshots, Blur, Windows Taskbar,
//! fullscreen mode, focus handling, and audio visualizer.

use super::types::{
    escape_mpv_path, get_data_dir, AppSettings,
    PlayerState,
};
use crate::ambient::{AmbientController, AmbientSettings};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::State;

// ─── Screenshots ─────────────────────────────────────────

/// Saves the current frame (without OSD) and returns its gallery-relative path.
/// When `screenshot_subtitles` is enabled, rendered subtitles are
/// burned into the file (`screenshot subtitles`); otherwise plain video.
#[tauri::command]
pub async fn take_screenshot(
    state: State<'_, PlayerState>,
) -> Result<String, String> {
    capture_frame_async(&state, None).await
}

/// Saves the current frame with rendered subtitles burned in,
/// regardless of the `screenshot_subtitles` setting, and returns its gallery-relative path.
#[tauri::command]
pub async fn take_screenshot_with_subtitles(
    state: State<'_, PlayerState>,
) -> Result<String, String> {
    capture_frame_async(&state, Some(true)).await
}

async fn capture_frame_async(
    state: &State<'_, PlayerState>,
    forced_subtitles: Option<bool>,
) -> Result<String, String> {
    let mpv = std::sync::Arc::clone(&state.mpv);
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let with_subtitles =
            forced_subtitles.unwrap_or_else(|| AppSettings::load_portable().screenshot_subtitles);
        let plane = mpv.get_property_string("video-params/plane-depth").unwrap_or_default();
        let pixel = mpv.get_property_string("video-params/pixelformat").unwrap_or_default();
        let hardware = mpv.get_property_string("video-params/hw-pixelformat").unwrap_or_default();
        let depth = super::playback::resolve_bit_depth(&plane, &[&pixel, &hardware]);
        // PNG has no 10/12-bit storage: preserve those sources in a 16-bit container.
        // Unknown depth stays high precision rather than silently losing color information.
        mpv.set_property_string(
            "screenshot-high-bit-depth",
            if depth == "8-bit" { "no" } else { "yes" },
        )?;
        // `subtitles` burns rendered subs into the file, `video` keeps video only.
        // Behavior for each flag is VO-dependent, same as the plain `screenshot` command.
        let target = super::screenshots::resolve_title_screenshot_target_for_mpv(&mpv)?;
        let safe_path = escape_mpv_path(&target.abs_path.to_string_lossy());
        let mode = if with_subtitles { "subtitles" } else { "video" };
        mpv.capture_clean_frame(&format!("screenshot-to-file \"{safe_path}\" {mode}"))?;
        // Ensure mpv has flushed a non-empty file before returning its path to preview/manifest.
        for _ in 0..50 {
            if std::fs::metadata(&target.abs_path).is_ok_and(|m| m.len() > 0) {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        if !std::fs::metadata(&target.abs_path).is_ok_and(|m| m.len() > 0) {
            return Err("Не удалось дождаться сохранения скриншота".into());
        }
        let rel_path = target.file_rel_path.clone();
        super::screenshots::register_player_screenshot(&target);
        Ok(rel_path)
    })
    .await
    .map_err(|e| format!("Ошибка создания скриншота: {e}"))?
}

/// Copies the current frame to the Windows clipboard and returns a JPEG data URL preview.
/// Follows the `screenshot_subtitles` setting.
#[tauri::command]
pub async fn copy_frame_to_clipboard(
    state: tauri::State<'_, PlayerState>,
) -> Result<String, String> {
    let with_subs = AppSettings::load_portable().screenshot_subtitles;
    copy_frame_impl(&state, with_subs).await
}

/// Copies the current frame with rendered subtitles to the Windows clipboard,
/// regardless of the `screenshot_subtitles` setting, and returns a JPEG data URL preview.
#[tauri::command]
pub async fn copy_frame_to_clipboard_with_subtitles(
    state: tauri::State<'_, PlayerState>,
) -> Result<String, String> {
    copy_frame_impl(&state, true).await
}

async fn copy_frame_impl(
    state: &tauri::State<'_, PlayerState>,
    with_subtitles: bool,
) -> Result<String, String> {
    let data_dir = get_data_dir()?;

    // Use JPG (without PNG compression this is 10x faster)
    let temp_path = data_dir.join("clipboard.jpg");
    let safe_path =
        escape_mpv_path(&temp_path.to_string_lossy());

    let _ = std::fs::remove_file(&temp_path);

    state.mpv.capture_clean_frame(&format!(
        "screenshot-to-file \"{}\" {}",
        safe_path,
        if with_subtitles { "subtitles" } else { "video" }
    ))?;

    // Wait asynchronously for mpv to flush the JPG without blocking Tokio worker threads.
    for _ in 0..50 {
        if std::fs::metadata(&temp_path).is_ok_and(|m| m.len() > 0) {
            tokio::time::sleep(Duration::from_millis(10)).await;
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    if !std::fs::metadata(&temp_path).is_ok_and(|m| m.len() > 0) {
        return Err(
            "Не удалось дождаться сохранения скриншота"
                .into(),
        );
    }

    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let read_result = std::fs::read(&temp_path);
        let _ = std::fs::remove_file(&temp_path);

        match read_result {
            Ok(bytes) => {
                if let Ok(img) = image::load_from_memory(&bytes) {
                    let preview_data_url = match super::screenshots::encode_image_jpeg(&img, 360, 82) {
                        Ok(jpeg) => {
                            use base64::Engine;
                            format!(
                                "data:image/jpeg;base64,{}",
                                base64::engine::general_purpose::STANDARD.encode(jpeg)
                            )
                        }
                        Err(err) => {
                            crate::logging::log_warn(
                                "screenshots",
                                &format!("copy_frame preview encode failed: {err}"),
                            );
                            String::new()
                        }
                    };
                    let img = img.into_rgba8();
                    let width = img.width() as usize;
                    let height = img.height() as usize;
                    let img_data = arboard::ImageData {
                        width,
                        height,
                        bytes: std::borrow::Cow::Owned(img.into_raw()),
                    };
                    let mut clipboard = arboard::Clipboard::new()
                        .map_err(|e| format!("Ошибка буфера: {}", e))?;
                    clipboard
                        .set_image(img_data)
                        .map_err(|e| format!("Ошибка копирования: {}", e))?;
                    Ok(preview_data_url)
                } else {
                    Err("Не удалось декодировать изображение".into())
                }
            }
            Err(e) => Err(format!("Ошибка чтения скриншота: {}", e)),
        }
    })
    .await
    .map_err(|e| format!("Ошибка фоновой задачи копирования кадра: {e}"))?
}

// ─── Bar Backlight (Blur / GPU Blur) ─────────────────────

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AmbientLayout {
    pub w: f64,
    pub h: f64,
    pub mt: f64,
    pub mb: f64,
    pub ml: f64,
    pub mr: f64,
    pub is_hdr: bool,
}

#[tauri::command]
pub fn get_ambient_layout(state: State<'_, PlayerState>) -> Result<AmbientLayout, String> {
    let w = state.mpv.get_property_double("osd-dimensions/w").unwrap_or(0.0);
    let h = state.mpv.get_property_double("osd-dimensions/h").unwrap_or(0.0);
    let mt = state.mpv.get_property_double("osd-dimensions/mt").unwrap_or(0.0);
    let mb = state.mpv.get_property_double("osd-dimensions/mb").unwrap_or(0.0);
    let ml = state.mpv.get_property_double("osd-dimensions/ml").unwrap_or(0.0);
    let mr = state.mpv.get_property_double("osd-dimensions/mr").unwrap_or(0.0);
    
    // HDR detection: check actual transfer curve of the video stream (PQ/HLG)
    let gamma = state.mpv.get_property_string("video-params/gamma").unwrap_or_default();
    let is_hdr = matches!(
        gamma.trim().to_ascii_lowercase().as_str(),
        "pq" | "smpte2084" | "hlg" | "arib-std-b67"
    );
                 
    Ok(AmbientLayout {
        w, h, mt, mb, ml, mr, is_hdr
    })
}

/// Returns current Ambient Light bar settings from memory without disk I/O.
#[tauri::command]
pub fn get_ambient_settings(
    state: State<'_, PlayerState>,
) -> Result<AmbientSettings, String> {
    Ok(state.ambient_controller.get_settings())
}


/// Instantly applies Blur bar lighting settings on GPU without writing to disk.
/// Provides smooth 60fps response while dragging UI sliders.
#[tauri::command]
pub fn apply_ambient_preview(
    state: State<'_, PlayerState>,
    settings: AmbientSettings,
) -> Result<(), String> {
    state.ambient_controller.apply(&settings)
}

/// Synchronizes GPU backlight activity with current frame letterbox margins.
#[tauri::command]
pub fn sync_ambient_bars(state: State<'_, PlayerState>) -> Result<(), String> {
    state.ambient_controller.sync_for_layout()
}

/// Sets and persists Blur bar lighting settings.
#[tauri::command]
pub fn set_ambient_settings(
    state: State<'_, PlayerState>,
    settings: AmbientSettings,
) -> Result<(), String> {
    let previous = state.ambient_controller.get_settings();
    state.ambient_controller.apply(&settings)?;

    let normalized = state.ambient_controller.get_settings();
    if let Err(error) = AppSettings::update_portable(|current_settings| {
        current_settings.ambient = normalized;
    }) {
        let _ = state.ambient_controller.apply(&previous);
        return Err(format!(
            "Не удалось сохранить настройки \
             подсветки полос: {}",
            error
        ));
    }

    Ok(())
}

/// Fast cycling of bar lighting mode (Off -> Blur -> Off).
#[tauri::command]
pub fn toggle_ambient_mode(
    state: State<'_, PlayerState>,
) -> Result<AmbientSettings, String> {
    let previous =
        state.ambient_controller.get_settings();
    let mut current = previous.clone();
    current.mode =
        AmbientController::cycle_mode(&current.mode);
    state.ambient_controller.apply(&current)?;

    if let Err(error) = AppSettings::update_portable(|current_settings| {
        current_settings.ambient = current.clone();
    }) {
        let _ = state.ambient_controller.apply(&previous);
        return Err(format!(
            "Не удалось сохранить настройки \
             подсветки полос: {}",
            error
        ));
    }

    Ok(current)
}

// ─── Windows Taskbar Integration ────────────────────────

static LAST_TASKBAR_UPDATE: Mutex<(i32, bool)> =
    Mutex::new((-1, false));

#[tauri::command]
pub fn update_taskbar_progress(
    progress: f64,
    paused: bool,
    app: tauri::AppHandle,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use tauri::Manager;
        use windows::Win32::System::Com::{
            CoCreateInstance, CoInitializeEx, CLSCTX_ALL,
            COINIT_APARTMENTTHREADED,
        };
        use windows::Win32::UI::Shell::{
            ITaskbarList3, TaskbarList, TBPF_NOPROGRESS,
            TBPF_NORMAL, TBPF_PAUSED,
        };

        let window = app
            .get_webview_window("main")
            .ok_or("Нет окна")?;
        // Do not call ITaskbarList3 while the main window is hidden (WS_VISIBLE == 0):
        // the taskbar button isn't created yet and caching state would break initial paint.
        if !window.is_visible().unwrap_or(false) {
            return Ok(());
        }

        // Discrete step (0 - 1000, i.e. 0.1% precision)
        let discrete_progress = if progress <= 0.001 {
            0
        } else if progress >= 0.999 {
            1000
        } else {
            (progress * 1000.0) as i32
        };

        if let Ok(mut last) =
            LAST_TASKBAR_UPDATE.lock()
        {
            if last.0 == discrete_progress
                && last.1 == paused
            {
                return Ok(());
            }
            *last = (discrete_progress, paused);
        }

        let hwnd_val = window
            .hwnd()
            .map_err(|e| e.to_string())?
            .0 as isize;
        let hwnd = windows::Win32::Foundation::HWND(
            hwnd_val as _,
        );

        unsafe {
            thread_local! {
                static TASKBAR_CACHE: std::cell::RefCell<Option<ITaskbarList3>> =
                    const { std::cell::RefCell::new(None) };
            }

            TASKBAR_CACHE.with(|cell| {
                let mut slot = cell.borrow_mut();
                if slot.is_none() {
                    let _ = CoInitializeEx(
                        None,
                        COINIT_APARTMENTTHREADED,
                    );
                    if let Ok(instance) = CoCreateInstance::<_, ITaskbarList3>(
                        &TaskbarList,
                        None,
                        CLSCTX_ALL,
                    ) {
                        if instance.HrInit().is_ok() {
                            *slot = Some(instance);
                        }
                    }
                }

                if let Some(taskbar) = slot.as_ref() {
                    let max = 10000;
                    let current =
                        (progress * max as f64) as u64;

                    let ok = if discrete_progress == 0
                        || discrete_progress == 1000
                    {
                        taskbar
                            .SetProgressState(hwnd, TBPF_NOPROGRESS)
                            .is_ok()
                    } else {
                        let state = if paused {
                            TBPF_PAUSED
                        } else {
                            TBPF_NORMAL
                        };
                        taskbar.SetProgressState(hwnd, state).is_ok()
                            && taskbar
                                .SetProgressValue(hwnd, current, max)
                                .is_ok()
                    };

                    // When explorer.exe restarts, drop cache so the COM pointer is recreated on the next step.
                    if !ok {
                        *slot = None;
                    }
                }
            });
        }
    }
    Ok(())
}

// ─── Fullscreen Mode ─────────────────────────────────────

/// Flag preventing concurrent re-entry into fullscreen toggle.
static IS_TRANSITIONING_FS: AtomicBool =
    AtomicBool::new(false);

/// Flag tracking window maximized state prior to entering fullscreen.
static WAS_MAXIMIZED_BEFORE_FS: AtomicBool =
    AtomicBool::new(false);

/// Flag tracking "Always on Top" state prior to entering fullscreen.
static WAS_ALWAYS_ON_TOP_BEFORE_FS: AtomicBool =
    AtomicBool::new(false);

/// Atomic seamless fullscreen toggle without visual artifacts.
///
/// On Windows, uses system DWM cloaking (`DWMWA_CLOAK`)
/// to temporarily hide the window from compositor output during geometry change (85 ms).
/// Combined with `ITaskbarList2::MarkFullscreenWindow` and `HWND_TOPMOST`, guarantees
/// the Windows taskbar hides completely beneath the player window while the player
/// expands seamlessly to fullscreen.
#[tauri::command]
pub async fn toggle_fullscreen(
    window: tauri::WebviewWindow,
) -> Result<bool, String> {
    // Guard against parallel calls on rapid key presses
    if IS_TRANSITIONING_FS
        .compare_exchange(
            false,
            true,
            Ordering::SeqCst,
            Ordering::SeqCst,
        )
        .is_err()
    {
        return window
            .is_fullscreen()
            .map_err(|e| e.to_string());
    }

    struct TransitionGuard;
    impl Drop for TransitionGuard {
        fn drop(&mut self) {
            IS_TRANSITIONING_FS
                .store(false, Ordering::SeqCst);
        }
    }
    let _guard = TransitionGuard;

    let is_fs = window
        .is_fullscreen()
        .map_err(|e| e.to_string())?;

    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::{BOOL, HWND};
        use windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_CLOAK,
        };
        use windows::Win32::System::Com::{
            CoCreateInstance, CoInitializeEx, CLSCTX_ALL,
            COINIT_MULTITHREADED,
        };
        use windows::Win32::UI::Shell::{
            ITaskbarList2, TaskbarList,
        };
        use windows::Win32::UI::WindowsAndMessaging::{
            BringWindowToTop, SetForegroundWindow,
            SetWindowPos, HWND_NOTOPMOST, HWND_TOPMOST,
            SWP_FRAMECHANGED, SWP_NOMOVE, SWP_NOSIZE,
            SWP_SHOWWINDOW,
        };

        let hwnd_isize =
            window.hwnd().ok().map(|h| h.0 as isize);

        if let Some(hwnd_val) = hwnd_isize {
            // Cloak window via Win32 DWM API.
            // Hides the window from the DWM compositor during geometry changes,
            // completely eliminating intermediate frame artifacts
            // (including the 50%-window jump to top-left corner (0, 0)).
            {
                let hwnd = HWND(hwnd_val as _);
                let cloak = BOOL(1);
                unsafe {
                    let _ = DwmSetWindowAttribute(
                        hwnd,
                        DWMWA_CLOAK,
                        &cloak as *const _ as _,
                        std::mem::size_of::<BOOL>()
                            as u32,
                    );
                }
            }

            if !is_fs {
                // Remember states prior to entering fullscreen
                let is_max = window
                    .is_maximized()
                    .unwrap_or(false);
                let is_ontop = window
                    .is_always_on_top()
                    .unwrap_or(false);
                WAS_MAXIMIZED_BEFORE_FS
                    .store(is_max, Ordering::SeqCst);
                WAS_ALWAYS_ON_TOP_BEFORE_FS
                    .store(is_ontop, Ordering::SeqCst);

                if is_max {
                    // Clear maximization to avoid border offsets
                    // and Windows taskbar overlap
                    let _ = window.unmaximize();
                }

                window
                    .set_fullscreen(true)
                    .map_err(|e| e.to_string())?;
            } else {
                // Exit fullscreen mode
                window
                    .set_fullscreen(false)
                    .map_err(|e| e.to_string())?;

                // Restore maximization if the window was previously maximized
                if WAS_MAXIMIZED_BEFORE_FS
                    .load(Ordering::SeqCst)
                {
                    let _ = window.maximize();
                }
            }

            // Give Windows' async message queue, WebView2, and MPV
            // time to rebuild the swapchain for the new physical bounds (85 ms)
            tokio::time::sleep(
                std::time::Duration::from_millis(85),
            )
            .await;

            // Uncloak window into visible DWM composition at the target size
            {
                let hwnd = HWND(hwnd_val as _);
                let uncloak = BOOL(0);
                unsafe {
                    let _ = DwmSetWindowAttribute(
                        hwnd,
                        DWMWA_CLOAK,
                        &uncloak as *const _ as _,
                        std::mem::size_of::<BOOL>()
                            as u32,
                    );

                    // Notify Windows Shell (Explorer/Taskbar) of window fullscreen state
                    let _ = CoInitializeEx(
                        None,
                        COINIT_MULTITHREADED,
                    );
                    if let Ok(tbl) = CoCreateInstance::<
                        _,
                        ITaskbarList2,
                    >(
                        &TaskbarList,
                        None,
                        CLSCTX_ALL,
                    ) {
                        let _ = tbl.HrInit();
                        let _ = tbl
                            .MarkFullscreenWindow(
                                hwnd, !is_fs,
                            );
                    }

                    let was_ontop =
                        WAS_ALWAYS_ON_TOP_BEFORE_FS
                            .load(Ordering::SeqCst);

                    if !is_fs {
                        // In fullscreen mode, ALWAYS set HWND_TOPMOST so the Windows taskbar
                        // (Shell_TrayWnd) stays strictly beneath the player window and
                        // cannot physically cover the video.
                        let _ = SetWindowPos(
                            hwnd,
                            HWND_TOPMOST,
                            0,
                            0,
                            0,
                            0,
                            SWP_NOMOVE
                                | SWP_NOSIZE
                                | SWP_FRAMECHANGED
                                | SWP_SHOWWINDOW,
                        );
                    } else {
                        // When exiting fullscreen, restore normal Z-order
                        // unless "Always on Top" was originally enabled by the user.
                        if !was_ontop {
                            let _ = SetWindowPos(
                                hwnd,
                                HWND_NOTOPMOST,
                                0,
                                0,
                                0,
                                0,
                                SWP_NOMOVE
                                    | SWP_NOSIZE
                                    | SWP_FRAMECHANGED,
                            );
                        }
                    }

                    let _ = BringWindowToTop(hwnd);
                    let _ = SetForegroundWindow(hwnd);
                }
            }

            let _ = window.set_focus();
            return Ok(!is_fs);
        }
    }

    let new_state = !is_fs;
    window
        .set_fullscreen(new_state)
        .map_err(|e| e.to_string())?;
    Ok(new_state)
}

/// Handles window focus changes for dynamic Z-order management in fullscreen mode.
///
/// When the fullscreen player is active (has input focus), it holds `HWND_TOPMOST`,
/// completely hiding the Windows taskbar. When the user switches to another
/// application (Alt+Tab or focus loss), `HWND_TOPMOST` is temporarily cleared so third-party
/// windows can appear above the player. When focus returns, `HWND_TOPMOST` is restored immediately.
pub fn handle_window_focus(
    window: &tauri::Window,
    focused: bool,
) {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_NOTOPMOST, HWND_TOPMOST,
            SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        };

        if let Ok(is_fs) = window.is_fullscreen() {
            if is_fs {
                let was_ontop =
                    WAS_ALWAYS_ON_TOP_BEFORE_FS
                        .load(Ordering::SeqCst);
                // Unless "Always on Top" was forcibly enabled by the user,
                // dynamically toggle Z-order based on system focus presence
                if !was_ontop {
                    if let Ok(hwnd_obj) = window.hwnd() {
                        let hwnd =
                            HWND(hwnd_obj.0 as _);
                        let target = if focused {
                            HWND_TOPMOST
                        } else {
                            HWND_NOTOPMOST
                        };
                        unsafe {
                            let _ = SetWindowPos(
                                hwnd,
                                target,
                                0,
                                0,
                                0,
                                0,
                                SWP_NOMOVE
                                    | SWP_NOSIZE
                                    | SWP_NOACTIVATE,
                            );
                        }
                    }
                }
            }
        }
    }
}

// ─── Audio Visualizer ───────────────────────────────────

/// Returns the current frequency spectrum (32 logarithmic bands) for the audio visualizer.
#[tauri::command]
pub fn get_audio_spectrum(
    state: State<'_, PlayerState>,
) -> [f32; 32] {
    state.audio_capture.get_spectrum()
}

/// Enables/disables active audio stream capture for the visualizer.
/// When disabled, the thread enters sleep mode (0% CPU load).
#[tauri::command]
pub fn set_visualizer_active(
    state: State<'_, PlayerState>,
    active: bool,
) {
    state.audio_capture.set_active(active);
}

/// Writes a frontend diagnostic event (UI, animations, visualizer, JS errors)
/// into the shared `logs/error.log` file.
#[tauri::command]
pub fn report_frontend_log(level: String, context: String, message: String) {
    crate::logging::log_message(&level, &context, &message);
}

/// Returns current logging subsystem status (path, mode, write permissions, warnings).
#[tauri::command]
pub fn get_logging_status() -> crate::logging::LoggingStatus {
    crate::logging::get_logging_status()
}

/// Updates user's log storage mode ("portable" | "appdata" | "custom").
#[tauri::command]
pub fn set_logging_config(
    state: State<'_, PlayerState>,
    mode: String,
    custom_path: Option<String>,
) -> Result<crate::logging::LoggingStatus, String> {
    let status = crate::logging::set_logging_config(&mode, custom_path.as_deref())?;
    // Re-point mpv's log file at the new active directory; mpv otherwise
    // keeps appending to the old mpv.log (set once at startup).
    let mpv_log = std::path::Path::new(&status.active_directory)
        .join("mpv.log")
        .to_string_lossy()
        .replace('\\', "/");
    if let Err(e) = state.mpv.set_property_string("log-file", &mpv_log) {
        crate::logging::log_warn(
            "logging",
            &format!("не удалось переключить mpv log-file на {mpv_log}: {e}"),
        );
    }
    Ok(status)
}

/// Opens the active logs folder in Windows Explorer with the log file highlighted.
#[tauri::command]
pub fn open_logs_folder() -> Result<(), String> {
    let status = crate::logging::get_logging_status();
    let logs_dir = std::path::PathBuf::from(&status.active_directory);
    let _ = std::fs::create_dir_all(&logs_dir);

    let error_log = logs_dir.join("error.log");
    let mpv_log = logs_dir.join("mpv.log");
    let file_to_select = if error_log.exists() {
        Some(error_log)
    } else if mpv_log.exists() {
        Some(mpv_log)
    } else {
        None
    };

    #[cfg(windows)]
    {
        let mut cmd = std::process::Command::new("explorer");
        if let Some(target) = file_to_select {
            cmd.arg("/select,").arg(target);
        } else {
            cmd.arg(&logs_dir);
        }
        cmd.spawn()
            .map_err(|e| format!("Не удалось открыть Проводник Windows: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("xdg-open")
            .arg(&logs_dir)
            .spawn()
            .map_err(|e| format!("Не удалось открыть файловый менеджер: {e}"))?;
        Ok(())
    }
}

