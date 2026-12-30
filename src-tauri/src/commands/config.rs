//! IPC commands for managing application and user interface settings.
//!
//! All commands operate on `config/settings.json` via portable `AppSettings`.

use super::types::{AppSettings, PlayerState, UiSettings};
use crate::audio_filter::AudioNormalizeMode;
use crate::hdr_display::{DisplayHdrStatus, HdrTargetMode};
use tauri::State;

/// Returns the current screenshots directory.
#[tauri::command]
pub fn get_screenshot_dir(
    state: State<'_, PlayerState>,
) -> Result<String, String> {
    state.mpv.get_property_string("screenshot-directory")
}

/// Sets the screenshots directory and persists it to config/settings.json.
#[tauri::command]
pub fn set_screenshot_dir(
    state: State<'_, PlayerState>,
    path: String,
) -> Result<(), String> {
    let safe_path = path.replace("\\", "/");
    let is_reset =
        safe_path == "screenshots" || safe_path.is_empty();

    let target_path = if is_reset {
        if let Ok(p_dir) = super::types::get_app_dir() {
            p_dir
                .join("screenshots")
                .to_string_lossy()
                .replace("\\", "/")
        } else {
            "screenshots".to_string()
        }
    } else {
        safe_path.clone()
    };

    let previous_path = state
        .mpv
        .get_property_string("screenshot-directory")
        .ok();
    state
        .mpv
        .set_property_string(
            "screenshot-directory",
            &target_path,
        )?;

    if let Err(error) = AppSettings::update_portable(|settings| {
        if is_reset {
            settings.screenshot_directory = None;
        } else {
            settings.screenshot_directory = Some(target_path.clone());
        }
    }) {
        if let Some(previous_path) = previous_path {
            let _ = state.mpv.set_property_string(
                "screenshot-directory",
                &previous_path,
            );
        }
        return Err(error);
    }

    Ok(())
}

/// Returns the multi-instance setting.
#[tauri::command]
pub fn get_multi_instance() -> Result<bool, String> {
    Ok(AppSettings::load_portable_result()?.allow_multi_instance)
}

/// Sets the multi-instance setting.
#[tauri::command]
pub fn set_multi_instance(
    allow: bool,
) -> Result<(), String> {
    AppSettings::update_portable(|settings| {
        settings.allow_multi_instance = allow;
    })
    .map(|_| ())
}

/// Returns the current status of automatic external track loading.
#[tauri::command]
pub fn get_auto_load_tracks() -> Result<bool, String> {
    Ok(AppSettings::load_portable_result()?.auto_load_tracks)
}

/// Sets automatic external track loading and persists it to settings.json.
/// When enabled on the fly — immediately scans the folder and loads external tracks for the current video.
#[tauri::command]
pub fn set_auto_load_tracks(
    state: State<'_, PlayerState>,
    enabled: bool,
) -> Result<(), String> {
    AppSettings::update_portable(|settings| {
        settings.auto_load_tracks = enabled;
    })?;

    if enabled {
        super::tracks::invalidate_external_scan_cache();
        if let Ok(current_path) = state.mpv.get_property_string("path") {
            if !current_path.is_empty() {
                let settings = AppSettings::load_portable();
                let _ = super::tracks::load_external_tracks_internal(
                    &state.mpv,
                    std::path::Path::new(&current_path),
                    settings.auto_select_external_audio,
                    None,
                    "",
                );
            }
        }
    }

    Ok(())
}

/// Returns the current status of auto-switching audio to an external track.
#[tauri::command]
pub fn get_auto_select_external_audio(
) -> Result<bool, String> {
    Ok(AppSettings::load_portable_result()?
        .auto_select_external_audio)
}

/// Sets auto-switching audio to an external track.
#[tauri::command]
pub fn set_auto_select_external_audio(
    enabled: bool,
) -> Result<(), String> {
    AppSettings::update_portable(|settings| {
        settings.auto_select_external_audio = enabled;
    })
    .map(|_| ())
}

/// Returns the current status of auto-advancing to the next video on playback end.
#[tauri::command]
pub fn get_play_next_on_end() -> Result<bool, String> {
    Ok(AppSettings::load_portable_result()?.play_next_on_end)
}

/// Sets auto-advancing to the next video on playback end.
#[tauri::command]
pub fn set_play_next_on_end(
    state: State<'_, PlayerState>,
    enabled: bool,
) -> Result<(), String> {
    let previous = AppSettings::load_portable().play_next_on_end;
    let keep_open_val =
        if enabled { "yes" } else { "always" };
    state
        .mpv
        .set_property_string("keep-open", keep_open_val)?;
    if let Err(error) = AppSettings::update_portable(|settings| {
        settings.play_next_on_end = enabled;
    }) {
        let previous_keep_open =
            if previous { "yes" } else { "always" };
        let _ = state.mpv.set_property_string(
            "keep-open",
            previous_keep_open,
        );
        return Err(error);
    }
    Ok(())
}

/// Returns whether interactive window resizing preserves the video aspect ratio.
#[tauri::command]
pub fn get_lock_window_aspect_ratio() -> Result<bool, String> {
    Ok(AppSettings::load_portable_result()?.lock_window_aspect_ratio)
}

/// Sets whether interactive window resizing preserves the video aspect ratio.
#[tauri::command]
pub fn set_lock_window_aspect_ratio(enabled: bool) -> Result<(), String> {
    let previous = crate::window_aspect_ratio::is_aspect_ratio_lock_enabled();
    crate::window_aspect_ratio::set_aspect_ratio_lock_enabled(enabled);
    if let Err(error) = AppSettings::update_portable(|settings| {
        settings.lock_window_aspect_ratio = enabled;
    }) {
        crate::window_aspect_ratio::set_aspect_ratio_lock_enabled(previous);
        return Err(error);
    }
    Ok(())
}

/// Returns the current status of dynamic subtitle offset above UI controls.
#[tauri::command]
pub fn get_subtitles_avoid_ui() -> Result<bool, String> {
    Ok(AppSettings::load_portable_result()?.subtitles_avoid_ui)
}

/// Sets dynamic subtitle offset and persists it to settings.json.
#[tauri::command]
pub fn set_subtitles_avoid_ui_setting(
    state: State<'_, PlayerState>,
    enabled: bool,
) -> Result<(), String> {
    if !enabled {
        crate::subtitle_position::update(&state.mpv, false, 0.0, 0.0)?;
    }
    AppSettings::update_portable(|settings| {
        settings.subtitles_avoid_ui = enabled;
    })?;
    Ok(())
}

/// Returns whether screenshots include rendered subtitles.
#[tauri::command]
pub fn get_screenshot_subtitles() -> Result<bool, String> {
    Ok(AppSettings::load_portable_result()?.screenshot_subtitles)
}

/// Sets screenshot subtitle capture and persists it to settings.json.
#[tauri::command]
pub fn set_screenshot_subtitles_setting(enabled: bool) -> Result<(), String> {
    AppSettings::update_portable(|settings| {
        settings.screenshot_subtitles = enabled;
    })?;
    Ok(())
}

/// Dynamically updates subtitle vertical position when UI control visibility changes.
#[tauri::command]
pub fn update_subtitles_avoid_ui(
    state: State<'_, PlayerState>,
    controls_visible: bool,
    window_height: Option<f64>,
    controls_bottom: Option<f64>,
) -> Result<(), String> {
    crate::subtitle_position::update(
        &state.mpv,
        controls_visible,
        window_height.unwrap_or(720.0),
        controls_bottom.unwrap_or(104.0),
    )
}

/// Returns saved user interface settings from config/settings.json.
#[tauri::command]
pub fn get_ui_settings() -> Result<UiSettings, String> {
    Ok(AppSettings::load_portable_result()?.ui)
}

/// Saves user interface settings to config/settings.json without blocking the main Win32 UI thread.
#[tauri::command]
pub async fn save_ui_settings(
    ui: UiSettings,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        AppSettings::update_portable(|settings| {
            let mut new_ui = ui;
            if new_ui.language.is_none() {
                new_ui.language = settings.ui.language.clone();
            }
            if new_ui.settings_style.is_none() {
                new_ui.settings_style = settings.ui.settings_style.clone();
            }
            if new_ui.app_icon_variant.is_none() {
                new_ui.app_icon_variant = settings.ui.app_icon_variant.clone();
            }
            settings.ui = new_ui;
            crate::analytics::set_liquid_glass_active(
                settings.ui.player_interface_theme.as_deref() == Some("glass"),
            );
        })
        .map(|_| ())
    })
    .await
    .map_err(|e| format!("Ошибка фонового сохранения настроек интерфейса: {e}"))?
}

/// Video and audio pipeline optimization snapshot shared by settings commands.
#[derive(serde::Serialize, Debug, Clone)]
pub struct VideoAudioSettingsSnapshot {
    pub audio_limiter_enabled: bool,
    pub hdr_target_mode: String,
    pub dolby_vision_safe_mode: bool,
    pub display_hdr_supported: bool,
    pub display_hdr_enabled: bool,
    pub tone_mapping: String,
    pub hdr_contrast_recovery: f64,
    pub dither_depth: String,
    pub deband_enabled: bool,
    pub deband_preset: String,
    pub audio_latency_fix: bool,
    pub deinterlace_mode: String,
    pub hwdec_mode: String,
    pub audio_normalize: String,
    pub demuxer_cache_mb: String,
}

impl VideoAudioSettingsSnapshot {
    pub fn from_settings(s: &AppSettings, display: DisplayHdrStatus, dv_safe_mode: bool) -> Self {
        Self {
            audio_limiter_enabled: s.audio_limiter_enabled.unwrap_or(true),
            hdr_target_mode: HdrTargetMode::from_str_or_default(
                s.hdr_target_mode.as_deref().unwrap_or("auto"),
            )
            .as_str()
            .to_string(),
            dolby_vision_safe_mode: dv_safe_mode,
            display_hdr_supported: display.hdr_supported,
            display_hdr_enabled: display.hdr_enabled,
            tone_mapping: crate::hdr_display::sanitize_tone_mapping_setting(s.tone_mapping.as_deref().unwrap_or("auto")).unwrap_or("auto").to_string(),
            hdr_contrast_recovery: s.hdr_contrast_recovery.unwrap_or(0.0),
            dither_depth: s.dither_depth.clone().unwrap_or_else(|| "auto".to_string()),
            deband_enabled: s.deband_enabled.unwrap_or(false),
            deband_preset: s.deband_preset.clone().unwrap_or_else(|| "balanced".to_string()),
            audio_latency_fix: s.audio_latency_fix.unwrap_or(true),
            deinterlace_mode: s.deinterlace_mode.clone().unwrap_or_else(|| "auto".to_string()),
            hwdec_mode: s.hwdec_mode.clone().unwrap_or_else(|| "auto-safe".to_string()),
            audio_normalize: AudioNormalizeMode::from_str_or_default(
                s.audio_normalize.as_deref().unwrap_or("no"),
            )
            .as_str()
            .to_string(),
            demuxer_cache_mb: s.demuxer_cache_mb.clone().unwrap_or_else(|| "64".to_string()),
        }
    }
}

/// Aggregated snapshot for opening `SettingsModal` or `SettingsPanel` in a single IPC call.
#[derive(serde::Serialize, Debug, Clone)]
pub struct SettingsModalSnapshot {
    pub screenshot_dir: String,
    pub multi_instance: bool,
    pub auto_load_tracks: bool,
    pub auto_select_external_audio: bool,
    pub play_next_on_end: bool,
    pub lock_window_aspect_ratio: bool,
    pub subtitles_avoid_ui: bool,
    pub screenshot_subtitles: bool,
    pub app_version: String,
    pub ambient: crate::ambient::AmbientSettings,
    pub video_audio: VideoAudioSettingsSnapshot,
}

/// Returns all initial settings fields required by the Settings UI in one batched IPC call off the UI thread.
#[tauri::command]
pub async fn get_settings_modal_snapshot(
    state: State<'_, PlayerState>,
) -> Result<SettingsModalSnapshot, String> {
    let mpv = state.mpv.clone();
    let ambient_controller = state.ambient_controller.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let s = AppSettings::load_portable_result()?;
        let screenshot_dir = mpv
            .get_property_string("screenshot-directory")
            .unwrap_or_else(|_| {
                s.screenshot_directory
                    .clone()
                    .unwrap_or_else(|| "screenshots".to_string())
            });
        let display_hdr = mpv.current_display_hdr_status();
        Ok(SettingsModalSnapshot {
            screenshot_dir,
            multi_instance: s.allow_multi_instance,
            auto_load_tracks: s.auto_load_tracks,
            auto_select_external_audio: s.auto_select_external_audio,
            play_next_on_end: s.play_next_on_end,
            lock_window_aspect_ratio: s.lock_window_aspect_ratio,
            subtitles_avoid_ui: s.subtitles_avoid_ui,
            screenshot_subtitles: s.screenshot_subtitles,
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            ambient: ambient_controller.get_settings(),
            video_audio: VideoAudioSettingsSnapshot::from_settings(&s, display_hdr, mpv.is_dolby_vision_safe_mode()),
        })
    })
    .await
    .map_err(|e| format!("Ошибка загрузки снимка настроек: {e}"))?
}

/// Returns the current application version (from Cargo.toml).
#[tauri::command]
pub fn get_app_version() -> Result<String, String> {
    Ok(env!("CARGO_PKG_VERSION").to_string())
}

// ─── Video & Audio Pipeline Optimization IPC Commands ────────

/// Returns current video/audio optimization settings from config/settings.json.
#[tauri::command]
pub fn get_video_audio_settings(
    state: State<'_, PlayerState>,
) -> Result<VideoAudioSettingsSnapshot, String> {
    let s = AppSettings::load_portable_result()?;
    let display = state.mpv.current_display_hdr_status();
    Ok(VideoAudioSettingsSnapshot::from_settings(&s, display, state.mpv.is_dolby_vision_safe_mode()))
}

#[tauri::command]
pub fn get_hdr_display_status(state: State<'_, PlayerState>) -> DisplayHdrStatus {
    state.mpv.current_display_hdr_status()
}

/// Enables / disables the audio peak limiter (lavfi alimiter).
/// Rebuilds the entire `af` chain while keeping any previously selected
/// loudness normalization mode active rather than resetting it.
#[tauri::command]
pub fn set_audio_limiter_setting(
    state: State<'_, PlayerState>,
    enabled: bool,
) -> Result<(), String> {
    AppSettings::update_audio_processing(&state.mpv, |settings| {
        settings.audio_limiter_enabled = Some(enabled);
    })
}

/// Sets the HDR display routing mode (`"auto"`, `"hdr"`, or `"sdr"`).
#[tauri::command]
pub async fn set_hdr_target_mode_setting(
    state: State<'_, PlayerState>,
    mode: String,
) -> Result<DisplayHdrStatus, String> {
    let parsed_mode = match mode.as_str() {
        "auto" => HdrTargetMode::Auto,
        "hdr" => HdrTargetMode::HdrPassthrough,
        "sdr" => HdrTargetMode::SdrToneMap,
        _ => return Err(format!("Unsupported HDR output mode: {mode}")),
    };
    let mpv = state.mpv.clone();
    tauri::async_runtime::spawn_blocking(move || {
        AppSettings::update_video_color(|settings| {
            let (previous, _) = mpv.hdr_preferences();
            let display = mpv.set_hdr_target_mode(parsed_mode)?;
            settings.hdr_target_mode = Some(parsed_mode.as_str().to_string());
            Ok((display, move || mpv.set_hdr_target_mode(previous).map(|_| ())))
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Enables / disables Dolby Vision Safe Mode (`@dvsafe:format=enhancement-layer=no`).
#[tauri::command]
pub async fn set_dolby_vision_safe_mode_setting(
    state: State<'_, PlayerState>,
    enabled: bool,
) -> Result<(), String> {
    let mpv = state.mpv.clone();
    tauri::async_runtime::spawn_blocking(move || {
        AppSettings::update_video_color(|settings| {
            let previous = mpv.is_dolby_vision_safe_mode();
            mpv.set_dolby_vision_safe_mode(enabled)?;
            settings.dolby_vision_safe_mode = Some(enabled);
            Ok(((), move || mpv.set_dolby_vision_safe_mode(previous)))
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Sets the HDR tone-mapping algorithm.
///
/// Accepts the supported libmpv tone-mapping curves.
#[tauri::command]
pub async fn set_hdr_tone_mapping_setting(
    state: State<'_, PlayerState>,
    algorithm: String,
) -> Result<(), String> {
    let canonical = crate::hdr_display::sanitize_tone_mapping_setting(&algorithm)?;
    let mpv = state.mpv.clone();
    tauri::async_runtime::spawn_blocking(move || {
        AppSettings::update_video_color(|settings| {
            let (_, previous) = mpv.hdr_preferences();
            mpv.set_hdr_tone_mapping(canonical)?;
            settings.tone_mapping = Some(canonical.to_string());
            Ok(((), move || mpv.set_hdr_tone_mapping(previous)))
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Sets HDR contrast recovery strength.
///
/// Range `0.0..2.0`: `0.0` — off, `0.3` — moderate, `0.5` — noticeable.
#[tauri::command]
pub fn set_hdr_contrast_recovery_setting(
    state: State<'_, PlayerState>,
    strength: f64,
) -> Result<(), String> {
    let clamped = strength.clamp(0.0, 2.0);
    state.mpv.set_hdr_contrast_recovery(clamped)?;
    AppSettings::update_portable(|settings| {
        settings.hdr_contrast_recovery = Some(clamped);
    })
    .map(|_| ())
}

/// Sets dithering bit depth.
///
/// Allowed values: `"auto"`, `"8"`, `"10"`, `"0"` (disable).
#[tauri::command]
pub fn set_dither_depth_setting(
    state: State<'_, PlayerState>,
    depth: String,
) -> Result<(), String> {
    state.mpv.set_dither_depth(&depth)?;
    AppSettings::update_portable(|settings| {
        settings.dither_depth = Some(depth);
    })
    .map(|_| ())
}

/// Enables / disables the GPU debanding shader.
///
/// In `vo=gpu-next`, debanding applies after scaling —
/// recommended only for 8-bit SDR panels with visible banding.
#[tauri::command]
pub fn set_deband_setting(
    state: State<'_, PlayerState>,
    enabled: bool,
) -> Result<(), String> {
    state.mpv.set_deband_enabled(enabled)?;
    if enabled {
        let preset = AppSettings::load_portable()
            .deband_preset
            .unwrap_or_else(|| "balanced".to_string());
        let _ = state.mpv.set_deband_preset(&preset);
    }
    AppSettings::update_portable(|settings| {
        settings.deband_enabled = Some(enabled);
    })
    .map(|_| ())
}

/// Sets the debanding parameter preset.
///
/// Allowed values: `"light"`, `"balanced"`, `"strong"`.
#[tauri::command]
pub fn set_deband_preset_setting(
    state: State<'_, PlayerState>,
    preset: String,
) -> Result<(), String> {
    state.mpv.set_deband_preset(&preset)?;
    AppSettings::update_portable(|settings| {
        settings.deband_preset = Some(preset);
    })
    .map(|_| ())
}

/// Enables / disables audio device latency compensation.
///
/// Combined mpv options: `audio-stream-silence` and `audio-wait-open`.
#[tauri::command]
pub fn set_audio_latency_fix_setting(
    state: State<'_, PlayerState>,
    enabled: bool,
) -> Result<(), String> {
    let _ = state.mpv.set_audio_latency_fix(enabled);
    AppSettings::update_portable(|settings| {
        settings.audio_latency_fix = Some(enabled);
    })
    .map(|_| ())
}

/// Sets the deinterlacing mode.
///
/// Allowed values: `"no"`, `"auto"`, `"yadif"`, `"yadif2x"`.
#[tauri::command]
pub fn set_deinterlace_mode_setting(
    state: State<'_, PlayerState>,
    mode: String,
) -> Result<(), String> {
    state.mpv.set_deinterlace_mode(&mode)?;
    AppSettings::update_portable(|settings| {
        settings.deinterlace_mode = Some(mode);
    })
    .map(|_| ())
}

/// Sets the hardware decoding mode.
///
/// Allowed values: `"auto-safe"`, `"auto-copy"`, `"no"`.
#[tauri::command]
pub fn set_hwdec_mode_setting(
    state: State<'_, PlayerState>,
    mode: String,
) -> Result<(), String> {
    state.mpv.set_hwdec_mode(&mode)?;
    AppSettings::update_portable(|settings| {
        settings.hwdec_mode = Some(mode);
    })
    .map(|_| ())
}

/// Sets the loudness normalization mode.
///
/// Allowed values: `"no"`, `"dynaudnorm"`, `"loudnorm"`, `"ebu128"`.
#[tauri::command]
pub fn set_audio_normalize_setting(
    state: State<'_, PlayerState>,
    mode: String,
) -> Result<(), String> {
    let mode = AudioNormalizeMode::from_str_or_default(&mode);
    AppSettings::update_audio_processing(&state.mpv, |settings| {
        settings.audio_normalize = Some(mode.as_str().to_string());
    })?;
    state.ebu128.set_enabled(&state.mpv, mode == AudioNormalizeMode::Ebu128);
    Ok(())
}

/// Sets the demuxer buffer size in megabytes.
///
/// Range 16-4096 MB. Larger values survive brief network stream
/// dropouts at the cost of seek/input latency.
#[tauri::command]
pub fn set_demuxer_cache_setting(
    state: State<'_, PlayerState>,
    megabytes: i64,
) -> Result<(), String> {
    if !(16..=4096).contains(&megabytes) {
        return Err(format!("Недопустимый размер буфера: {megabytes} МБ"));
    }
    state.mpv.set_demuxer_cache_mb(megabytes as u32)?;
    AppSettings::update_portable(|settings| {
        settings.demuxer_cache_mb = Some(megabytes.to_string());
    })
    .map(|_| ())
}
