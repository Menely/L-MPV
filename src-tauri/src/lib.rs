//! Точка входа бэкенда L-MPV.
//!
//! Инициализирует Tauri-приложение, менеджер libmpv
//! и регистрирует все IPC-команды для фронтенда.

mod ambient;
pub mod analytics;
mod app_cache;
pub mod app_icon;
mod audio_capture;
pub mod audio_filter;
pub mod commands;
mod fonts_bundle;
mod liquid_glass;
pub mod logging;
mod media_report_cache;
mod mediainfo;
pub mod metadata;
mod mpv_manager;
pub mod smtc;
#[cfg(windows)]
mod process_job;
mod startup_runtime;
mod subtitle_position;
pub mod upscale;
pub use logging::log_error;
mod system_integration;
pub mod updater;
pub mod window_aspect_ratio;

use commands::PlayerState;
use tauri::Manager;

/// Результат разбора аргументов командной строки при запуске или повторном вызове.
#[derive(Debug, Clone, Default)]
pub struct ParsedCliArgs {
    /// Путь к медиафайлу, если передан в аргументах.
    pub file_path: Option<String>,
    /// Флаг открытия окна MediaInfo (`--mediainfo`, `-mediainfo`, `/mediainfo`).
    pub open_mediainfo: bool,
}

/// Универсальный разбор аргументов командной строки.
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let raw_args: Vec<String> = std::env::args().collect();
    if raw_args.iter().any(|a| a == "--register-context-menu") {
        match system_integration::register_explorer_context_menu(None) {
            Ok(logs) => {
                for log in logs {
                    println!("{}", log);
                }
            }
            Err(e) => eprintln!("[ERROR] {}", e),
        }
        std::process::exit(0);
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
        std::process::exit(0);
    }

    println!("[L-MPV] Запуск функции run()...");
    // Определяем портативную директорию приложения
    let exe_dir = std::env::current_exe()
        .expect("Не удалось определить путь к исполняемому файлу")
        .parent()
        .expect("Не удалось определить директорию исполняемого файла")
        .to_path_buf();

    println!("[L-MPV] Директория exe: {:?}", exe_dir);

    // The profile path must be set before WebView2 creation. Heavy native setup
    // runs in a plugin after single-instance has forwarded any secondary launch.
    // Гарантированный выбор доступного на запись каталога профиля WebView2 (портативный или AppData fallback)
    let webview_dir = logging::resolve_webview_data_dir(&exe_dir);

    // Полная изоляция WebView2: localStorage, кэш и профиль хранятся в выбранном каталоге
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview_dir);

    // Оптимизация рендеринга шрифтов и хинтинга в Chromium WebView2 для экранов Full HD (96 DPI)
    if std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_err() {
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--enable-font-antialiasing --enable-lcd-text --font-render-hinting=medium",
        );
    }

    let settings = commands::AppSettings::load_portable();
    let cli_initial = parse_cli_args(raw_args);

    println!("[L-MPV] Инициализация Tauri Builder...");

    let mut builder = tauri::Builder::default();

    // Если запущено автономное окно MediaInfo (--mediainfo), плагин single_instance не регистрируется,
    // чтобы каждое открытие из контекстного меню Проводника создавало независимое окно без привязки
    // к настройке "Режим нескольких окон" основного плеера.
    if !settings.allow_multi_instance && !cli_initial.open_mediainfo {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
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
                // Повторный запуск без файла: отображаем и фокусируем главное окно
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                    app_icon::apply_app_icon_to_window(&window, app_icon::get_saved_app_icon_variant());
                }
            }
        }));
    }

    let initial_glass_theme = settings.ui.player_interface_theme.as_deref() == Some("glass");
    let resume_exe_dir = exe_dir.clone();
    builder
        .plugin(startup_runtime::player_plugin(exe_dir, settings, cli_initial))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(commands::HeatmapTaskManager::new())
        .manage(commands::LiveVideoBitrateService::default())
        .manage(commands::ThumbnailService::default())
        .manage(liquid_glass::LiquidGlass::default())
        .manage(crate::smtc::SmtcHandle::default())
        .invoke_handler(tauri::generate_handler![
            liquid_glass::configure_liquid_glass,
            // Управление воспроизведением
            commands::get_timeline_thumbnail,
            commands::cancel_timeline_thumbnail,
            commands::prewarm_timeline_thumbnail,
            commands::get_chapter_thumbnail,
            commands::cancel_chapter_thumbnails,
            commands::start_timeline_storyboard,
            commands::stop_timeline_storyboard,
            commands::get_timeline_storyboard,
            commands::open_file,
            commands::browse_media_directory,
            commands::list_saved_playlists,
            commands::save_saved_playlist,
            commands::delete_saved_playlist,
            commands::import_saved_playlist,
            commands::export_saved_playlist,
            commands::play_saved_playlist,
            commands::complete_startup_playback,
            commands::startup_pending,
            commands::toggle_pause,
            commands::set_pause,
            commands::seek,
            commands::seek_absolute,
            commands::seek_preview,
            commands::frame_step,
            commands::frame_back_step,
            commands::playlist_prev,
            commands::playlist_next,
            // Громкость и скорость
            commands::set_volume,
            commands::set_speed,
            // Дорожки
            commands::set_audio_track,
            commands::set_subtitle_track,
            commands::disable_subtitles,
            commands::set_sub_delay,
            commands::get_sub_delay,
            commands::load_subtitle_file,
            commands::load_audio_file,
            commands::set_video_track,
            commands::get_tracks,
            // Вид
            commands::set_frame_mode,
            commands::get_frame_mode,
            commands::set_rotation,
            commands::set_video_zoom_and_pan,
            commands::get_video_zoom,
            // Скриншоты & Настройки
            commands::take_screenshot,
            commands::get_screenshot_dir,
            commands::set_screenshot_dir,
            commands::get_multi_instance,
            commands::set_multi_instance,
            // Главы
            commands::seek_chapter,
            commands::get_chapters,
            // Метаданные
            commands::get_position,
            commands::get_duration,
            commands::get_frame_number,
            commands::get_frame_count,
            commands::get_fps,
            commands::get_media_info,
            commands::get_rendering_and_system_stats,
            mediainfo::get_detailed_media_info,
            mediainfo::is_standalone_mode,
            mediainfo::get_standalone_mediainfo_path,
            mediainfo::open_mediainfo_window,
            mediainfo::toggle_mediainfo_window,
            commands::get_playback_state,
            app_cache::get_cache_usage,
            app_cache::clear_app_cache,
            commands::get_video_dimensions,
            system_integration::get_windows_accent_color,
            system_integration::register_file_associations,
            system_integration::unregister_file_associations,
            system_integration::is_explorer_context_menu_registered,
            system_integration::register_explorer_context_menu,
            system_integration::unregister_explorer_context_menu,
            system_integration::open_default_apps_settings,
            system_integration::get_system_diagnostics,
            system_integration::open_path_in_explorer,
            commands::get_playlist,
            commands::play_playlist_item,
            commands::reload_folder_playlist,
            // Новые команды
            commands::set_loop_file,
            commands::set_loop_playlist,
            commands::set_repeat_mode,
            commands::get_repeat_mode,
            commands::toggle_shuffle,
            commands::copy_frame_to_clipboard,
            commands::get_last_position,
            commands::save_position,
            commands::save_current_position,
            commands::get_watch_history_batch,
            commands::update_taskbar_progress,
            commands::toggle_fullscreen,
            commands::extract_track,
            commands::cancel_track_extract,
            commands::get_active_subtitle_lines,
            commands::analyze_subtitle_track,
            // Подсветка полос (Ambient Light)
            commands::get_ambient_layout,
            commands::get_ambient_settings,
            commands::apply_ambient_preview,
            commands::sync_ambient_bars,
            commands::set_ambient_settings,
            commands::toggle_ambient_mode,
            // Автоподхват дорожек и метаданные
            commands::get_auto_load_tracks,
            commands::set_auto_load_tracks,
            commands::get_auto_select_external_audio,
            commands::set_auto_select_external_audio,
            commands::get_play_next_on_end,
            commands::set_play_next_on_end,
            commands::get_subtitles_avoid_ui,
            commands::set_subtitles_avoid_ui_setting,
            commands::update_subtitles_avoid_ui,
            commands::get_ui_settings,
            commands::save_ui_settings,
            commands::load_external_tracks_for_file,
            commands::get_app_version,
            // Оптимизация видео- и аудиотракта
            commands::get_video_audio_settings,
            commands::set_audio_limiter_setting,
            commands::set_hdr_tone_mapping_setting,
            commands::set_hdr_contrast_recovery_setting,
            commands::set_dither_depth_setting,
            commands::set_deband_setting,
            commands::set_deband_preset_setting,
            commands::set_audio_latency_fix_setting,
            commands::set_deinterlace_mode_setting,
            commands::set_hwdec_mode_setting,
            commands::set_audio_normalize_setting,
            commands::set_demuxer_cache_setting,
            // Автообновление
            updater::check_launch_and_update,
            updater::check_for_updates,
            updater::get_available_releases,
            updater::download_and_install_update,
            updater::download_and_stage_update,
            updater::restart_and_apply_update,
            updater::get_staged_update_version,
            updater::postpone_update,
            // Аудио-визуализатор и звуковая карта
            commands::get_audio_spectrum,
            commands::set_visualizer_active,
            commands::report_frontend_log,
            commands::get_logging_status,
            commands::set_logging_config,
            commands::open_logs_folder,
            commands::get_media_heatmap_data,
            commands::get_live_video_bitrate,
            commands::cancel_media_heatmap_analysis,
            commands::clear_waveform_cache,
            // Пресеты настроек
            commands::get_settings_presets,
            commands::save_settings_presets,
            commands::save_single_preset,
            commands::delete_preset_file,
            commands::rename_preset_file,
            commands::open_presets_folder,
            commands::write_text_file,
            commands::write_binary_file,
            commands::read_text_file,
            // Раскладка контекстного меню (config/context_menu.json)
            commands::get_context_menu_layout,
            commands::save_context_menu_layout,
            // AI Upscaling & Models
            upscale::get_upscale_status,
            upscale::get_system_gpu_info,
            upscale::scan_onnx_models,
            upscale::open_models_folder,
            upscale::open_inference_folder,
            upscale::apply_upscale_settings,
            upscale::download_inference_engine,
            upscale::delete_inference_engine,
            upscale::switch_upscale_network_hotkey,
            upscale::precompile_model_engine_1080p,
            upscale::save_models_order,
            // Шрифтовая экосистема
            fonts_bundle::open_fonts_folder,
            fonts_bundle::get_custom_fonts,
            fonts_bundle::load_font_data,
            // Пропорциональное масштабирование окна (Aspect Ratio Lock)
            window_aspect_ratio::set_window_aspect_ratio,
            window_aspect_ratio::reset_window_aspect_ratio,
            window_aspect_ratio::get_window_aspect_ratio,
            // Метаданные (Lofty) и Windows SMTC
            commands::get_media_metadata,
            commands::update_smtc_track,
            commands::update_smtc_playback,
            commands::clear_smtc,
            // Иконка приложения
            app_icon::set_app_icon_variant,
            app_icon::sync_window_app_icon,
            // Локальная аналитика
            analytics::get_analytics_summary,
            analytics::set_analytics_enabled,
            analytics::reset_analytics,
        ])
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if window.label() == "mediainfo" {
                    use tauri::{Emitter, Manager};
                    // Предотвращаем уничтожение окна — скрываем его для мгновенного повторного открытия
                    api.prevent_close();
                    let _ = window.hide();
                    // Оповещаем главное окно о закрытии окна MediaInfo для сброса подсветки кнопки
                    let _ = window.app_handle().emit("mediainfo-window-closed", ());
                    // Если главное окно плеера скрыто (приложение запущено только для MediaInfo), завершаем процесс
                    if let Some(main_win) = window.app_handle().get_webview_window("main") {
                        if !main_win.is_visible().unwrap_or(false) {
                            upscale::shutdown_active_processes();
                            window.app_handle().exit(0);
                        }
                    }
                } else if window.label() == "main" {
                    if let Some(smtc_handle) = window.try_state::<crate::smtc::SmtcHandle>() {
                        if let Ok(mut lock) = smtc_handle.0.lock() {
                            if let Some(ref mut smtc) = *lock {
                                let _ = smtc.clear();
                            }
                        }
                    }
                    window.state::<commands::ThumbnailService>().shutdown();
                    window.state::<commands::LiveVideoBitrateService>().shutdown();
                    let state = window.state::<PlayerState>();
                    commands::save_current_playback_position(&state);
                    commands::save_history_to_disk();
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
                    // Закрытие главного окна плеера обязано полностью завершать процесс приложения
                    window.app_handle().exit(0);
                }
            }
            tauri::WindowEvent::Focused(focused) => {
                commands::handle_window_focus(window, *focused);
            }
            _ => {}
        })
        .setup(move |app| {
            app_icon::cleanup_stale_exe_icon_backups();
            let window = app.get_webview_window("main").unwrap();
            let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize {
                width: 1280.0,
                height: 720.0,
            }));

            // Явно устанавливаем иконку главного окна до привязки mpv и до показа окна,
            // чтобы Windows Shell гарантированно получил HICON без гонки с D3D11/WebView2.
            let initial_icon_variant = app_icon::get_saved_app_icon_variant();
            app_icon::apply_app_icon_to_window(&window, initial_icon_variant);
            app_icon::sync_icon_assets_on_startup(initial_icon_variant);


            #[cfg(target_os = "windows")]
            {
                let hwnd = window.hwnd().unwrap();
                println!("[L-MPV] HWND получен: {:?}", hwnd);
                
                // Получаем доступ к mpv из Tauri State
                let state = app.state::<PlayerState>();
                
                // Привязка HWND к mpv (Window ID)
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
                        // Отключаем нативный WM_DROPFILES, так как libmpv его перехватывает и игнорирует input-drag-and-drop=no
                        // Tauri WebView2 имеет свой собственный OLE IDropTarget, поэтому Drag & Drop в React продолжит работать.
                        DragAcceptFiles(HWND(hwnd.0 as _), false);
                    }

                    // Устанавливаем Win32 Subclassing для пропорционального изменения размера (Aspect Ratio Lock)
                    if window_aspect_ratio::install_aspect_ratio_subclass(hwnd_value) {
                        println!("[L-MPV] Win32 сабкласс пропорционального масштабирования успешно установлен");
                    } else {
                        let msg = "Не удалось установить сабкласс пропорционального масштабирования".to_string();
                        eprintln!("[L-MPV] {msg}");
                        logging::log_warn("window-aspect", &msg);
                    }
                }

                // Применяем сохранённые настройки подсветки полос (Blur)
                let saved_ambient = state.ambient_controller.get_settings();
                if let Err(e) = state.ambient_controller.apply(&saved_ambient) {
                    let msg = format!("Ошибка инициализации Blur: {}", e);
                    println!("[L-MPV] {msg}");
                    logging::log_warn("ambient-blur", &msg);
                } else {
                    println!("[L-MPV] Режим Blur инициализирован: {:?}", saved_ambient.mode);
                }

                // Инициализация Windows System Media Transport Controls (SMTC)
                let smtc_handle = app.state::<crate::smtc::SmtcHandle>();
                match crate::smtc::SmtcService::new(hwnd_value, app.handle().clone()) {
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

            let cli = parse_cli_args(std::env::args());
            if !cli.open_mediainfo {
                analytics::on_app_launch(initial_glass_theme);
            }
            if initial_glass_theme && !cli.open_mediainfo {
                let state = app.state::<PlayerState>();
                let glass_state = app.state::<liquid_glass::LiquidGlass>();
                liquid_glass::prewarm_liquid_glass(&state, &glass_state, true);
            }
            if cli.open_mediainfo {
                let target_path = cli.file_path.as_deref().unwrap_or("");
                let app_handle = app.handle().clone();
                if let Err(e) = mediainfo::open_or_update_mediainfo_window(&app_handle, target_path) {
                    let msg = format!("Ошибка открытия автономного окна MediaInfo: {}", e);
                    eprintln!("[L-MPV] {msg}");
                    logging::log_error("mediainfo-startup", &msg);
                }
                // Окно плеера main остается скрытым для автономного режима MediaInfo
            } else if let Some(ref path) = cli.file_path {
                let state = app.state::<PlayerState>();
                let app_h = app.handle().clone();
                commands::arm_startup_playback(&state, path)
                    .map_err(std::io::Error::other)?;
                if let Err(e) = commands::open_file_internal(&state, path, Some(&app_h)) {
                    let _ = commands::cancel_startup_playback(&state, true);
                    let msg = format!("Ошибка открытия файла при запуске ({path}): {}", e);
                    eprintln!("[L-MPV] {msg}");
                    logging::log_error("startup-playback", &msg);
                    window.show().ok();
                }
            } else if let Some(resume) = updater::take_update_resume_session(&resume_exe_dir) {
                if std::path::Path::new(&resume.path).is_file() {
                    let state = app.state::<PlayerState>();
                    let app_h = app.handle().clone();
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
                        window.show().ok();
                    } else if resume.paused {
                        window.show().ok();
                    }
                } else {
                    window.show().ok();
                }
            } else {
                // Запуск без файла: окно НЕ показываем здесь — прозрачное окно
                // до отрисовки WebView даёт вспышку. Фронт сам покажет окно
                // после первого кадра (см. startup_pending в App.tsx).
            }
            startup_runtime::schedule_maintenance(app.handle());
            
            println!("[L-MPV] Tauri Setup завершен!");
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Ошибка сборки приложения L-MPV")
        .run(|app_handle, event| {
            if let tauri::RunEvent::ExitRequested { .. } = event {
                app_handle.state::<commands::ThumbnailService>().shutdown();
                let state = app_handle.state::<PlayerState>();
                commands::save_current_playback_position(&state);
                commands::save_history_to_disk();
                let staged_applied = updater::apply_staged_update_on_exit().unwrap_or(false);
                if !staged_applied {
                    app_icon::apply_pending_exe_icon_on_exit();
                }
            }
        });
}
