//! L-MPV backend entry point.
//!
//! Initializes the Tauri application, libmpv manager,
//! and registers all IPC commands for the frontend.

mod ambient;
pub mod analytics;
mod app_cache;
pub mod app_icon;
mod audio_capture;
pub mod audio_filter;
mod cli_dispatch;
mod close_handling;
pub mod commands;
mod fonts_bundle;
pub mod hdr_display;
mod liquid_glass;
pub mod logging;
mod media_report_cache;
mod mediainfo;
pub mod metadata;
mod mpv_manager;
pub mod smtc;
#[cfg(windows)]
mod process_job;
mod startup_profiler;
mod startup_runtime;
mod subtitle_position;
pub mod upscale;
pub use logging::log_error;
mod system_integration;
pub mod updater;
pub mod window_aspect_ratio;
mod window_setup;

pub use cli_dispatch::ParsedCliArgs;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let raw_args: Vec<String> = std::env::args().collect();
    startup_profiler::init(&raw_args);
    if cli_dispatch::run_context_menu_cli_command(&raw_args) {
        std::process::exit(0);
    }

    println!("[L-MPV] Starting the application");
    // Determine the portable application directory
    let exe_dir = std::env::current_exe()
        .expect("Failed to determine the executable path")
        .parent()
        .expect("Failed to determine the executable directory")
        .to_path_buf();

    println!("[L-MPV] Executable directory: {:?}", exe_dir);

    // The profile path must be set before WebView2 creation. Heavy native setup
    // runs in a plugin after single-instance has forwarded any secondary launch.
    // Guaranteed selection of a writable WebView2 profile directory (portable or AppData fallback)
    let webview_dir = startup_profiler::measure("resolve_webview_dir_first", || {
        logging::resolve_webview_data_dir(&exe_dir)
    });

    // Full WebView2 isolation: localStorage, cache, and profile are stored in the selected directory
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview_dir);

    // Optimize font rendering and hinting in Chromium WebView2 for Full HD (96 DPI) displays
    if std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_err() {
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--enable-font-antialiasing --enable-lcd-text --font-render-hinting=medium",
        );
    }

    startup_profiler::mark("env_and_paths");
    let settings = startup_profiler::measure("load_portable_settings", || {
        commands::AppSettings::load_portable()
    });
    let cli_initial = startup_profiler::measure("cli_parse_first", || {
        cli_dispatch::parse_cli_args(raw_args)
    });
    startup_profiler::mark("settings_and_cli");

    println!("[L-MPV] Initializing the Tauri builder");

    let mut builder = tauri::Builder::default();

    // When launched as a standalone MediaInfo window (--mediainfo), do not register the single_instance plugin,
    // so each launch from the Explorer context menu creates an independent window without being tied
    // to the "Multi-window mode" setting of the main player.
    if !settings.allow_multi_instance && !cli_initial.open_mediainfo {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            cli_dispatch::handle_secondary_instance(&app, args, cwd);
        }));
    }

    let initial_glass_theme = settings.ui.player_interface_theme.as_deref() == Some("glass");
    let initial_icon_variant = settings
        .ui
        .app_icon_variant
        .as_deref()
        .map(app_icon::normalize_variant_id)
        .unwrap_or(app_icon::DEFAULT_APP_ICON_VARIANT);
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
            // Playback control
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
            commands::get_startup_window_mode,
            startup_profiler::report_startup_profile,
            commands::toggle_pause,
            commands::set_pause,
            commands::seek,
            commands::seek_absolute,
            commands::seek_preview,
            commands::frame_step,
            commands::frame_back_step,
            commands::playlist_prev,
            commands::playlist_next,
            // Volume and speed
            commands::set_volume,
            commands::set_speed,
            // Tracks
            commands::set_audio_track,
            commands::set_subtitle_track,
            commands::disable_subtitles,
            commands::set_sub_delay,
            commands::get_sub_delay,
            commands::load_subtitle_file,
            commands::load_audio_file,
            commands::set_video_track,
            commands::get_tracks,
            // View
            commands::set_frame_mode,
            commands::get_frame_mode,
            commands::set_rotation,
            commands::set_video_zoom_and_pan,
            commands::get_video_zoom,
            // Screenshots & Settings
            commands::take_screenshot,
            commands::take_screenshot_with_subtitles,
            commands::get_screenshots_folder_snapshot,
            commands::get_screenshot_thumbnail,
            commands::copy_screenshot_to_clipboard,
            commands::start_screenshot_drag,
            commands::delete_screenshots,
            commands::open_screenshot_in_viewer,
            commands::open_screenshot_in_explorer,
            commands::get_screenshot_dir,
            commands::set_screenshot_dir,
            commands::get_screenshot_subtitles,
            commands::set_screenshot_subtitles_setting,
            commands::get_multi_instance,
            commands::set_multi_instance,
            // Chapters
            commands::seek_chapter,
            commands::get_chapters,
            // Metadata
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
            // New commands
            commands::set_loop_file,
            commands::set_loop_playlist,
            commands::set_repeat_mode,
            commands::get_repeat_mode,
            commands::toggle_shuffle,
            commands::copy_frame_to_clipboard,
            commands::copy_frame_to_clipboard_with_subtitles,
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
            // Ambient Light (letterbox/pillarbox backlight)
            commands::get_ambient_layout,
            commands::get_ambient_settings,
            commands::apply_ambient_preview,
            commands::sync_ambient_bars,
            commands::set_ambient_settings,
            commands::toggle_ambient_mode,
            // Track auto-loading and metadata
            commands::get_auto_load_tracks,
            commands::set_auto_load_tracks,
            commands::get_auto_select_external_audio,
            commands::set_auto_select_external_audio,
            commands::get_play_next_on_end,
            commands::set_play_next_on_end,
            commands::get_lock_window_aspect_ratio,
            commands::set_lock_window_aspect_ratio,
            commands::get_subtitles_avoid_ui,
            commands::set_subtitles_avoid_ui_setting,
            commands::update_subtitles_avoid_ui,
            commands::get_ui_settings,
            commands::save_ui_settings,
            commands::get_settings_modal_snapshot,
            commands::load_external_tracks_for_file,
            commands::get_app_version,
            // Video and audio pipeline optimization
            commands::get_video_audio_settings,
            commands::get_hdr_display_status,
            commands::set_audio_limiter_setting,
            commands::set_hdr_target_mode_setting,
            commands::set_dolby_vision_safe_mode_setting,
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
            // Auto-update
            updater::check_launch_and_update,
            updater::check_for_updates,
            updater::get_available_releases,
            updater::download_and_install_update,
            updater::download_and_stage_update,
            updater::restart_and_apply_update,
            updater::get_staged_update_version,
            updater::postpone_update,
            // Audio visualizer and sound card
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
            // Settings presets
            commands::get_settings_presets,
            commands::save_settings_presets,
            commands::save_single_preset,
            commands::delete_preset_file,
            commands::rename_preset_file,
            commands::open_presets_folder,
            commands::write_text_file,
            commands::write_binary_file,
            commands::read_text_file,
            // Context menu layout (config/context_menu.json)
            commands::get_context_menu_layout,
            commands::save_context_menu_layout,
            // AI Upscaling & Models
            upscale::get_upscale_status,
            upscale::get_upscale_runtime_state,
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
            // Font ecosystem
            fonts_bundle::open_fonts_folder,
            fonts_bundle::get_custom_fonts,
            fonts_bundle::load_font_data,
            // Proportional window scaling (Aspect Ratio Lock)
            window_aspect_ratio::set_window_aspect_ratio,
            window_aspect_ratio::reset_window_aspect_ratio,
            window_aspect_ratio::get_window_aspect_ratio,
            // Metadata (Lofty) and Windows SMTC
            commands::get_media_metadata,
            commands::update_smtc_track,
            commands::update_smtc_playback,
            commands::clear_smtc,
            // Application icon
            app_icon::set_app_icon_variant,
            app_icon::sync_window_app_icon,
            // Local analytics
            analytics::get_analytics_summary,
            analytics::set_analytics_enabled,
            analytics::reset_analytics,
        ])
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if window.label() == "mediainfo" {
                    close_handling::handle_mediainfo_close(window, api);
                } else if window.label() == "main" {
                    close_handling::handle_main_close(window);
                }
            }
            tauri::WindowEvent::Focused(focused) => {
                commands::handle_window_focus(window, *focused);
            }
            _ => {}
        })
        .setup(move |app| {
            startup_profiler::mark("app_setup_enter");
            window_setup::apply_window_setup(app.handle(), initial_icon_variant);
            cli_dispatch::dispatch_cli_after_setup(app.handle(), &resume_exe_dir, initial_glass_theme)?;
            startup_runtime::schedule_maintenance(app.handle());
            startup_profiler::mark("tauri_setup_done");

            println!("[L-MPV] Tauri setup complete");
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Failed to build the L-MPV application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::ExitRequested { .. } = event {
                close_handling::handle_exit_requested(app_handle);
            }
        });
}
