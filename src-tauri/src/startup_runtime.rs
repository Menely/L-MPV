//! Native initialization after single-instance forwarding, and optional work after reveal.
use crate::{
    ambient, audio_capture, commands, fonts_bundle, logging, mpv_manager::MpvManager, ParsedCliArgs,
};
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::{Duration, Instant};
use tauri::{Manager, Runtime};

struct StartupMaintenance {
    exe_dir: PathBuf,
    started: Arc<AtomicBool>,
}

/// Invalidates stale WebView2 script cache on build version change,
/// using an independent `.ui_version` marker (does not touch the auto-updater's `settings.last_version`).
fn invalidate_stale_webview_cache(exe_dir: &std::path::Path) {
    let webview_dir = logging::resolve_webview_data_dir(exe_dir);
    let marker_path = webview_dir.join(".ui_version");
    let current_pkg_version = env!("CARGO_PKG_VERSION");

    let recorded_version = std::fs::read_to_string(&marker_path).unwrap_or_default();
    if recorded_version.trim() != current_pkg_version {
        for cache_sub in ["Code Cache", "Cache"] {
            let webview_cache_dir = webview_dir
                .join("EBWebView")
                .join("Default")
                .join(cache_sub);
            let _ = std::fs::remove_dir_all(webview_cache_dir);
        }
        let _ = std::fs::write(&marker_path, current_pkg_version);
    }
}

/// The single-instance plugin must precede this plugin in Builder registration.
pub fn player_plugin<R: Runtime>(
    exe_dir: PathBuf,
    settings: commands::AppSettings,
    cli: ParsedCliArgs,
) -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("player-runtime")
        .setup(move |app, _| {
            let began = Instant::now();
            crate::startup_profiler::mark("runtime_plugin_enter");
            crate::startup_profiler::measure("cache_and_dirs", || {
                crate::app_cache::finish_pending(&exe_dir);
                if let Err(error) = crate::app_cache::migrate(&exe_dir) {
                    logging::log_error("Cache migration", &error);
                }
                for relative in [
                    "screenshots",
                    "config",
                    "data/cache",
                ] {
                    let _ = std::fs::create_dir_all(exe_dir.join(relative));
                }
            });
            crate::startup_profiler::mark("cache_and_dirs_done");
            crate::startup_profiler::measure("logs_init_and_rotate", || {
                let logs = logging::init_logging_config(&exe_dir, &settings);
                // Rotate session files before libmpv opens its log, never afterwards.
                logging::prepare_session_logs(&logs);
                logging::setup_panic_hook(&logs);
            });
            crate::startup_profiler::measure("webview_cache_invalidate", || {
                invalidate_stale_webview_cache(&exe_dir);
            });
            crate::startup_profiler::mark("logs_and_webview_cache_done");
            let mpv =
                Arc::new(MpvManager::new(&exe_dir, &settings).map_err(std::io::Error::other)?);
            let app_handle_for_upscale = app.clone();
            crate::upscale::runtime_state::set_state_listener(move |snapshot| {
                use tauri::Emitter;
                let _ = app_handle_for_upscale.emit("upscale-runtime-state", snapshot.clone());
            });
            let mpv_for_monitor = Arc::downgrade(&mpv);
            if let Err(err) = mpv.start_event_monitor(crate::mpv_manager::MonitorCallbacks {
                on_log: Box::new(|prefix, level, text| {
                    crate::upscale::runtime_state::handle_mpv_log(prefix, level, text);
                }),
                on_vf_state: Box::new(move |filter_state| {
                    if filter_state == crate::mpv_manager::AjiFilterState::Disabled {
                        if let Some(m) = mpv_for_monitor.upgrade() {
                            m.clear_ai_upscale_active_flag();
                        }
                    }
                    crate::upscale::runtime_state::handle_vf_property_change(filter_state);
                }),
            }) {
                logging::log_warn(
                    "upscale/monitor",
                    &format!("Failed to start libmpv upscale monitor: {err}"),
                );
            }
            crate::startup_profiler::measure("mpv_set_keep_open", || {
                let _ = mpv.set_property_string(
                    "keep-open",
                    if settings.play_next_on_end {
                        "yes"
                    } else {
                        "always"
                    },
                );
            });
            crate::startup_profiler::mark("mpv_new_done");
            let (ambient_controller, ebu128) =
                crate::startup_profiler::measure("ambient_and_ebu_init", || {
                    (
                        Arc::new(ambient::AmbientController::new(
                            mpv.clone(),
                            settings.ambient.clone(),
                        )),
                        commands::ebu128::Ebu128::new(
                            &exe_dir,
                            settings.audio_normalize.as_deref(),
                        ),
                    )
                });
            app.manage(commands::PlayerState {
                ebu128,
                startup_playback: std::sync::Mutex::new(None),
                mpv,
                ambient_controller,
                startup_open_mediainfo: AtomicBool::new(cli.open_mediainfo),
                audio_capture: Arc::new(audio_capture::AudioCaptureManager::new()),
            });
            app.manage(StartupMaintenance {
                exe_dir: exe_dir.clone(),
                started: Arc::new(AtomicBool::new(false)),
            });
            crate::startup_profiler::mark("runtime_plugin_done");
            println!(
                "[Startup] native runtime ready in {} ms",
                began.elapsed().as_millis()
            );
            Ok(())
        })
        .build()
}

pub fn schedule_maintenance<R: Runtime>(app: &tauri::AppHandle<R>) {
    if !app
        .webview_windows()
        .values()
        .any(|window| window.is_visible().unwrap_or(false))
    {
        return;
    }
    let Some(maintenance) = app.try_state::<StartupMaintenance>() else {
        return;
    };
    let Some(player) = app.try_state::<commands::PlayerState>() else {
        return;
    };
    if maintenance.started.swap(true, Ordering::SeqCst) {
        return;
    }
    let exe_dir = maintenance.exe_dir.clone();
    let started = maintenance.started.clone();
    let playback = Arc::downgrade(&player.mpv);
    if std::thread::Builder::new()
        .name("lmpv-maintenance".into())
        .spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(60);
            let mut window = commands::background_io::ReadWindow::default();
            loop {
                let Some(mpv) = playback.upgrade() else {
                    return;
                };
                let healthy = !commands::background_io::open_work_pending()
                    && commands::background_io::playback_allows_read(&mpv);
                if window.update(healthy, Instant::now()) {
                    break;
                }
                if Instant::now() >= deadline {
                    return;
                }
                std::thread::sleep(commands::background_io::CHECK_INTERVAL);
            }
            fonts_bundle::ensure_fonts_installed(&exe_dir);
            let saved_icon = crate::app_icon::get_saved_app_icon_variant();
            crate::app_icon::sync_icon_assets_deferred(saved_icon);
            commands::clean_stale_temp_files(&exe_dir.join("config"));
            commands::clean_stale_temp_files(&exe_dir.join("data"));
            logging::prune_build_logs(&logging::get_logs_dir());
            crate::upscale::compatibility::prune_all_stale_dirs(&exe_dir);
            crate::updater::prune_stale_staging_dirs(&exe_dir);
            // Reuse persisted digests on ordinary launches; cold verification
            // starts only after the same playback readiness gate as maintenance.
            crate::upscale::check_upscale_status_internal();
        })
        .is_err()
    {
        started.store(false, Ordering::SeqCst);
    }
}
