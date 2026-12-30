//! Application settings model and portable persistence (`config/settings.json`).

use super::fs_atomic::{get_app_dir, write_atomic};
use crate::ambient::AmbientSettings;
use crate::audio_filter::{audio_filter_chain, AudioNormalizeMode};
use crate::mpv_manager::MpvManager;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, RwLock};
use std::time::SystemTime;

static SETTINGS_FILE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static SETTINGS_CACHE: OnceLock<RwLock<HashMap<PathBuf, CachedSettingsEntry>>> = OnceLock::new();

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct SettingsFileStamp {
    modified: Option<SystemTime>,
    len: u64,
}

#[derive(Clone, Debug)]
struct CachedSettingsEntry {
    settings: AppSettings,
    stamp: Option<SettingsFileStamp>,
}

struct SettingsFileGuard {
    _file: std::fs::File,
    _process_guard: std::sync::MutexGuard<'static, ()>,
}

/// Deserialization helper for `bool` fields defaulting to `true`.
pub fn default_true() -> bool {
    true
}

// ─── Configuration & Persistence ──────────────────────────

/// Granular animation preferences persisted inside `UiSettings`.
#[derive(Serialize, Deserialize, Debug, Clone, Default, PartialEq)]
pub struct AnimationPreferencesSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface_style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hover_rail: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_morph: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rolling_digits: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volume_ribbon: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seek_ruler: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeline_pulse: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screenshot_flight: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hud_toast: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub liquid_progress: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_charts: Option<bool>,
}

/// User interface settings persisted in config/settings.json.
#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct UiSettings {
    #[serde(default)]
    pub player_theme: Option<String>,
    #[serde(default)]
    pub ui_font: Option<String>,
    #[serde(default)]
    pub accent_color: Option<String>,
    #[serde(default)]
    pub glow_intensity: Option<String>,
    #[serde(default)]
    pub app_icon_variant: Option<String>,
    #[serde(default)]
    pub ui_opacity: Option<f64>,
    #[serde(default)]
    pub ui_radius_level: Option<String>,
    #[serde(default)]
    pub ui_radius_value: Option<f64>,
    #[serde(default)]
    pub ui_scale_mode: Option<String>,
    #[serde(default)]
    pub ui_scale_value: Option<f64>,
    #[serde(default)]
    pub control_bar_style: Option<String>,
    #[serde(default)]
    pub player_interface_theme: Option<String>,
    #[serde(default)]
    pub liquid_glass_control_bar_style: Option<String>,
    #[serde(default)]
    pub liquid_glass_blur: Option<u8>,
    #[serde(default)]
    pub liquid_glass_refraction: Option<u8>,
    #[serde(default)]
    pub liquid_glass_dispersion: Option<u8>,
    #[serde(default)]
    pub liquid_glass_tint: Option<String>,
    #[serde(default)]
    pub time_position: Option<String>,
    #[serde(default)]
    pub time_format: Option<String>,
    #[serde(default)]
    pub animations_enabled: Option<bool>,
    #[serde(default)]
    pub tab_animation_style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub animation_preferences: Option<AnimationPreferencesSettings>,
    #[serde(default)]
    pub show_track_names: Option<bool>,
    #[serde(default)]
    pub volume_indicator_enabled: Option<bool>,
    #[serde(default)]
    pub timeline_preview_enabled: Option<bool>,
    #[serde(default)]
    pub explorer_playable_only: Option<bool>,
    #[serde(default)]
    pub navigation_panel_pin: Option<serde_json::Value>,
    #[serde(default)]
    pub volume_indicator_osd: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub favorite_upscale_model: Option<String>,
    #[serde(default)]
    pub playlist_width: Option<u32>,
    #[serde(default)]
    pub custom_colors: Option<Vec<String>>,
    #[serde(default)]
    pub visible_buttons: Option<HashMap<String, bool>>,
    #[serde(default)]
    pub utility_button_cards: Option<Vec<Vec<String>>>,
    #[serde(default)]
    pub custom_hotkeys: Option<HashMap<String, Vec<String>>>,
    #[serde(default)]
    pub hotkeys_schema_version: Option<u32>,
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub settings_style: Option<String>,
    #[serde(default)]
    pub hide_controls_in_upper_half: Option<bool>,
    #[serde(default)]
    pub hotload_enabled: Option<bool>,
    #[serde(default)]
    pub save_tracks_to_video_dir: Option<bool>,
    #[serde(default)]
    pub skip_opening_seconds: Option<u32>,
    #[serde(default)]
    pub seek_step_seconds: Option<u32>,
    #[serde(default)]
    pub visualizer_config: Option<serde_json::Value>,
    #[serde(default)]
    pub heatmap_config: Option<serde_json::Value>,
}

/// Application configuration persisted in config/settings.json.
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(default)]
pub struct AppSettings {
    #[serde(default)]
    pub screenshot_directory: Option<String>,
    #[serde(default)]
    pub allow_multi_instance: bool,
    #[serde(default)]
    pub ambient: AmbientSettings,
    /// Flag to auto-search and load external audio and subtitle tracks.
    #[serde(default)]
    pub auto_load_tracks: bool,
    /// Flag to auto-switch audio to an external track when detected (disabled by default).
    #[serde(default)]
    pub auto_select_external_audio: bool,
    /// Flag to dynamically shift subtitles above the UI when controls are visible (disabled by default).
    #[serde(default)]
    pub subtitles_avoid_ui: bool,
    /// Flag to burn rendered subtitles into screenshots (disabled by default).
    #[serde(default)]
    pub screenshot_subtitles: bool,
    /// Action on video end: true — play next video, false — do nothing.
    #[serde(default = "default_true")]
    pub play_next_on_end: bool,
    /// Lock interactive window resizing to the video aspect ratio (true by default).
    #[serde(default = "default_true")]
    pub lock_window_aspect_ratio: bool,
    /// Application launch counter for periodic background update checks.
    #[serde(default)]
    pub launch_count: u64,
    /// Launch number until which update checks are snoozed by the user ("Remind later" +15).
    #[serde(default)]
    pub postponed_until_launch: u64,
    /// Last recorded application version for resetting counters upon update.
    #[serde(default)]
    pub last_version: String,
    /// Visual UI settings (font, theme, scale, colors, etc.).
    #[serde(default)]
    pub ui: UiSettings,

    // ─── Video & Audio Pipeline Optimization Settings ───

    /// Audio peak limiter (lavfi alimiter) — prevents clipping at 101-150% volume.
    /// `None` = enabled by default.
    #[serde(default)]
    pub audio_limiter_enabled: Option<bool>,

    /// HDR display routing mode: `"auto"` (detect Windows HDR per monitor) / `"hdr"` / `"sdr"`.
    /// `None` = `"auto"`.
    #[serde(default)]
    pub hdr_target_mode: Option<String>,

    /// Dolby Vision Safe Mode: disables the optional Profile 7 enhancement layer
    /// while keeping Dolby Vision metadata and the current renderer.
    /// `None` = `false` (disabled by default).
    #[serde(default)]
    pub dolby_vision_safe_mode: Option<bool>,

    /// HDR tone-mapping algorithm: `"auto"` / `"bt.2446a"` / `"spline"` / `"bt.2390"`.
    /// `None` = mpv default (`"auto"`).
    #[serde(default)]
    pub tone_mapping: Option<String>,

    /// HDR contrast recovery strength (0.0 = off, 1.0 = 100%, 0.5 = 50%).
    /// `None` = mpv default (0.0 = disabled).
    #[serde(default)]
    pub hdr_contrast_recovery: Option<f64>,

    /// Dithering bit depth: `"auto"` / `"8"` / `"10"` / `"0"` (off).
    /// `None` = mpv default (`"auto"`).
    #[serde(default)]
    pub dither_depth: Option<String>,

    /// Whether the GPU debanding shader is enabled (opt-in, disabled by default).
    /// `None` = disabled.
    #[serde(default)]
    pub deband_enabled: Option<bool>,

    /// Debanding preset: `"light"` / `"balanced"` / `"strong"`.
    /// `None` = `"balanced"`.
    #[serde(default)]
    pub deband_preset: Option<String>,

    /// Audio dropout fix (combined audio-stream-silence + audio-wait-open).
    /// `None` = enabled by default.
    #[serde(default)]
    pub audio_latency_fix: Option<bool>,

    // ─── Deinterlacing, Decoding, Normalization, Buffer ───

    /// Deinterlacing mode: `"no"` (off) / `"auto"` / `"yadif"` / `"yadif2x"`.
    /// `None` = mpv default (`"auto"`).
    #[serde(default)]
    pub deinterlace_mode: Option<String>,

    /// Hardware decoding: `"auto-safe"` / `"auto-copy"` / `"no"`.
    /// `None` = `"auto-safe"`.
    #[serde(default)]
    pub hwdec_mode: Option<String>,

    /// Loudness normalization: `"no"` / `"dynaudnorm"` / `"loudnorm"` / `"ebu128"`.
    /// `None` = `"no"`.
    #[serde(default)]
    pub audio_normalize: Option<String>,

    /// Demuxer buffer size: `"50"` / `"150"` / `"500"` / `"1024"` (MB).
    /// `None` = `"64"` (current hardcoded default).
    #[serde(default)]
    pub demuxer_cache_mb: Option<String>,

    /// Windows process priority: `"normal"` / `"abovenormal"` / `"high"`.
    /// `None` = `"abovenormal"` (elevated to prevent micro-stutters and frame drops).
    #[serde(default)]
    pub process_priority: Option<String>,

    /// Log storage mode: `"portable"` (next to exe), `"appdata"` (user local AppData), `"custom"` (user-chosen directory).
    /// `None` = `"portable"` by default.
    #[serde(default)]
    pub logging_directory_mode: Option<String>,

    /// Custom absolute path to logs directory (when `logging_directory_mode == "custom"`).
    #[serde(default)]
    pub logging_custom_path: Option<String>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            screenshot_directory: None,
            allow_multi_instance: false,
            ambient: AmbientSettings::default(),
            auto_load_tracks: false,
            auto_select_external_audio: false,
            subtitles_avoid_ui: false,
            screenshot_subtitles: false,
            play_next_on_end: true,
            lock_window_aspect_ratio: true,
            launch_count: 0,
            postponed_until_launch: 0,
            last_version: String::new(),
            ui: UiSettings::default(),
            // New optimization fields — None guarantees reading legacy settings.json without errors.
            audio_limiter_enabled: None,
            hdr_target_mode: None,
            dolby_vision_safe_mode: None,
            tone_mapping: None,
            hdr_contrast_recovery: None,
            dither_depth: None,
            deband_enabled: None,
            deband_preset: None,
            audio_latency_fix: None,
            deinterlace_mode: None,
            hwdec_mode: None,
            audio_normalize: None,
            demuxer_cache_mb: None,
            process_priority: None,
            logging_directory_mode: None,
            logging_custom_path: None,
        }
    }
}

impl AppSettings {
    fn settings_path(config_dir: &Path) -> PathBuf {
        if config_dir.ends_with("config") {
            config_dir.join("settings.json")
        } else {
            config_dir.join("config").join("settings.json")
        }
    }

    fn lock_settings_file(
        config_dir: &Path,
    ) -> Result<SettingsFileGuard, String> {
        let process_guard = SETTINGS_FILE_LOCK
            .get_or_init(|| Mutex::new(()))
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let target_dir = if config_dir.ends_with("config") {
            config_dir.to_path_buf()
        } else {
            config_dir.join("config")
        };
        Ok(SettingsFileGuard {
            _file: super::file_lock::acquire(&target_dir, ".settings.os-lock")?,
            _process_guard: process_guard,
        })
    }

    fn load_unlocked(config_dir: &Path) -> Self {
        let settings_path = Self::settings_path(config_dir);
        if settings_path.exists() {
            if let Ok(content) = std::fs::read_to_string(&settings_path) {
                if let Ok(settings) = serde_json::from_str::<AppSettings>(&content) {
                    let mut normalized = settings;
                    normalized.ambient = normalized.ambient.normalized();
                    // Existing L-MPV users upgrading from older versions where
                    // the language was exclusively Russian: preserve "ru".
                    if normalized.ui.language.is_none() {
                        normalized.ui.language = Some("ru".to_string());
                    }
                    // In older versions, the settings window was always a classic modal:
                    if normalized.ui.settings_style.is_none() {
                        normalized.ui.settings_style = Some("modal".to_string());
                    }
                    return normalized;
                }
                eprintln!("L-MPV: Failed to parse settings.json; attempting partial recovery");
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(&content) {
                    let mut fallback = AppSettings::default();
                    if let Some(ui_value) = value.get("ui") {
                        if let Ok(ui) = serde_json::from_value::<UiSettings>(ui_value.clone()) {
                            fallback.ui = ui;
                        }
                    }
                    if fallback.ui.language.is_none() {
                        fallback.ui.language = Some("ru".to_string());
                    }
                    if fallback.ui.settings_style.is_none() {
                        fallback.ui.settings_style = Some("modal".to_string());
                    }
                    if let Some(ambient_value) = value.get("ambient") {
                        if let Ok(ambient) = serde_json::from_value::<AmbientSettings>(ambient_value.clone()) {
                            fallback.ambient = ambient.normalized();
                        }
                    }
                    if let Some(path) = value.get("screenshot_directory").and_then(|item| item.as_str()) {
                        fallback.screenshot_directory = Some(path.to_string());
                    }
                    if let Some(value) = value.get("allow_multi_instance").and_then(|item| item.as_bool()) {
                        fallback.allow_multi_instance = value;
                    }
                    if let Some(value) = value.get("auto_load_tracks").and_then(|item| item.as_bool()) {
                        fallback.auto_load_tracks = value;
                    }
                    if let Some(value) = value.get("auto_select_external_audio").and_then(|item| item.as_bool()) {
                        fallback.auto_select_external_audio = value;
                    }
                    if let Some(value) = value.get("subtitles_avoid_ui").and_then(|item| item.as_bool()) {
                        fallback.subtitles_avoid_ui = value;
                    }
                    if let Some(value) = value.get("screenshot_subtitles").and_then(|item| item.as_bool()) {
                        fallback.screenshot_subtitles = value;
                    }
                    if let Some(value) = value.get("play_next_on_end").and_then(|item| item.as_bool()) {
                        fallback.play_next_on_end = value;
                    }
                    if let Some(value) = value.get("lock_window_aspect_ratio").and_then(|item| item.as_bool()) {
                        fallback.lock_window_aspect_ratio = value;
                    }
                    if let Some(value) = value.get("launch_count").and_then(|item| item.as_u64()) {
                        fallback.launch_count = value;
                    }
                    if let Some(value) = value.get("postponed_until_launch").and_then(|item| item.as_u64()) {
                        fallback.postponed_until_launch = value;
                    }
                    if let Some(value) = value.get("last_version").and_then(|item| item.as_str()) {
                        fallback.last_version = value.to_string();
                    }
                    return fallback;
                }
            }
        }
        Self::default()
    }

    fn save_unlocked(
        &self,
        config_dir: &Path,
    ) -> Result<(), String> {
        let target_dir = if config_dir.ends_with("config") {
            config_dir.to_path_buf()
        } else {
            config_dir.join("config")
        };
        std::fs::create_dir_all(&target_dir)
            .map_err(|error| error.to_string())?;
        let settings_path = target_dir.join("settings.json");
        let json = serde_json::to_string_pretty(self)
            .map_err(|error| error.to_string())?;
        write_atomic(&settings_path, json.as_bytes(), true)
    }

    fn settings_cache() -> &'static RwLock<HashMap<PathBuf, CachedSettingsEntry>> {
        SETTINGS_CACHE.get_or_init(|| RwLock::new(HashMap::new()))
    }

    fn read_file_stamp(settings_path: &Path) -> Option<SettingsFileStamp> {
        std::fs::metadata(settings_path)
            .ok()
            .map(|meta| SettingsFileStamp {
                modified: meta.modified().ok(),
                len: meta.len(),
            })
    }

    fn store_cached_settings(
        settings_path: PathBuf,
        settings: &Self,
        stamp: Option<SettingsFileStamp>,
    ) {
        let mut cache = Self::settings_cache()
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        cache.insert(
            settings_path,
            CachedSettingsEntry {
                settings: settings.clone(),
                stamp,
            },
        );
    }

    fn load_for_mutation_locked(
        config_dir: &Path,
        settings_path: &Path,
    ) -> Self {
        let disk_stamp = Self::read_file_stamp(settings_path);
        if let Some(stamp) = disk_stamp {
            let cache = Self::settings_cache()
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(entry) = cache.get(settings_path) {
                if entry.stamp == Some(stamp) {
                    return entry.settings.clone();
                }
            }
        }
        Self::load_unlocked(config_dir)
    }

    fn load_result(config_dir: &Path) -> Result<Self, String> {
        let settings_path = Self::settings_path(config_dir);
        let disk_stamp = Self::read_file_stamp(&settings_path);
        if disk_stamp.is_some() {
            let cache = Self::settings_cache()
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(entry) = cache.get(&settings_path) {
                if entry.stamp == disk_stamp {
                    return Ok(entry.settings.clone());
                }
            }
        }

        let _guard = Self::lock_settings_file(config_dir)?;
        let locked_stamp = Self::read_file_stamp(&settings_path);
        if locked_stamp.is_some() {
            let cache = Self::settings_cache()
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(entry) = cache.get(&settings_path) {
                if entry.stamp == locked_stamp {
                    return Ok(entry.settings.clone());
                }
            }
        }

        let loaded = Self::load_unlocked(config_dir);
        Self::store_cached_settings(settings_path, &loaded, locked_stamp);
        Ok(loaded)
    }

    pub fn update<F>(
        config_dir: &Path,
        update: F,
    ) -> Result<Self, String>
    where
        F: FnOnce(&mut Self),
    {
        let _guard = Self::lock_settings_file(config_dir)?;
        let settings_path = Self::settings_path(config_dir);
        let mut settings = Self::load_for_mutation_locked(config_dir, &settings_path);
        update(&mut settings);
        settings.save_unlocked(config_dir)?;
        let saved_stamp = Self::read_file_stamp(&settings_path);
        Self::store_cached_settings(settings_path, &settings, saved_stamp);
        Ok(settings)
    }

    pub fn update_portable<F>(
        update: F,
    ) -> Result<Self, String>
    where
        F: FnOnce(&mut Self),
    {
        let dir = get_app_dir()?;
        Self::update(&dir, update)
    }

    pub(super) fn update_video_color<T, R: FnOnce() -> Result<(), String>>(
        update: impl FnOnce(&mut Self) -> Result<(T, R), String>,
    ) -> Result<T, String> {
        let config_dir = get_app_dir()?;
        let _guard = Self::lock_settings_file(&config_dir)?;
        let path = Self::settings_path(&config_dir);
        let mut settings = Self::load_for_mutation_locked(&config_dir, &path);
        let (value, rollback) = update(&mut settings)?;
        if let Err(error) = settings.save_unlocked(&config_dir) {
            if let Err(restore_error) = rollback() {
                crate::logging::log_warn("hdr", &format!("Failed to restore video settings: {restore_error}"));
            }
            return Err(error);
        }
        let stamp = Self::read_file_stamp(&path);
        Self::store_cached_settings(path, &settings, stamp);
        Ok(value)
    }

    pub(super) fn update_audio_processing(
        mpv: &MpvManager,
        update: impl FnOnce(&mut Self),
    ) -> Result<(), String> {
        Self::update_audio_processing_at(
            &get_app_dir()?,
            update,
            || mpv.get_property_string("af"),
            |chain| mpv.set_property_string("af", chain),
        )
    }

    fn update_audio_processing_at(
        config_dir: &Path,
        update: impl FnOnce(&mut Self),
        read_chain: impl FnOnce() -> Result<String, String>,
        apply_chain: impl Fn(&str) -> Result<(), String>,
    ) -> Result<(), String> {
        let _guard = Self::lock_settings_file(config_dir)?;
        let settings_path = Self::settings_path(config_dir);
        let mut settings = Self::load_for_mutation_locked(config_dir, &settings_path);
        update(&mut settings);
        let mode = AudioNormalizeMode::from_str_or_default(
            settings.audio_normalize.as_deref().unwrap_or("no"),
        );
        let chain = audio_filter_chain(mode, settings.audio_limiter_enabled.unwrap_or(true));
        let previous_chain = read_chain()?;
        apply_chain(&chain)?;

        if let Err(save_error) = settings.save_unlocked(config_dir) {
            if let Err(restore_error) = apply_chain(&previous_chain) {
                return Err(format!(
                    "{save_error}. Failed to restore audio filters: {restore_error}"
                ));
            }
            return Err(save_error);
        }
        let saved_stamp = Self::read_file_stamp(&settings_path);
        Self::store_cached_settings(settings_path, &settings, saved_stamp);
        Ok(())
    }

    pub fn load_portable_result() -> Result<Self, String> {
        let dir = get_app_dir()?;
        Self::load_result(&dir)
    }

    /// Loads settings from the local portable config/settings.json file.
    pub fn load_portable() -> Self {
        Self::load_portable_result().unwrap_or_default()
    }
}


#[cfg(test)]
mod settings_tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_ID: AtomicU64 = AtomicU64::new(0);

    fn test_dir(name: &str) -> PathBuf {
        let id = TEST_ID.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "l-mpv-{name}-{}-{id}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn settings_round_trip_preserves_ui_fields() {
        let root = test_dir("settings-round-trip");
        let mut settings = AppSettings {
            screenshot_directory: Some("captures".to_string()),
            screenshot_subtitles: true,
            ..AppSettings::default()
        };
        settings.ui.settings_style =
            Some("sidebar".to_string());
        settings.ui.language = Some("en".to_string());
        settings.ui.timeline_preview_enabled = Some(false);
        settings.ui.explorer_playable_only = Some(false);
        settings.ui.navigation_panel_pin = Some(serde_json::json!({"top": 90.5, "height": 420.0}));
        settings.ui.skip_opening_seconds = Some(120);
        settings.ui.seek_step_seconds = Some(15);
        settings.ui.visualizer_config = Some(
            serde_json::json!({
                "enabled": true,
                "placement": "toolbar",
                "mode": "bars",
                "theme": "neon",
                "height": 24
            }),
        );

        AppSettings::update(&root, |stored| {
            *stored = settings.clone();
        })
        .unwrap();
        let loaded = AppSettings::load_result(&root).unwrap();

        assert_eq!(
            loaded.screenshot_directory.as_deref(),
            Some("captures")
        );
        assert!(loaded.screenshot_subtitles);
        assert_eq!(
            loaded.ui.settings_style.as_deref(),
            Some("sidebar")
        );
        assert_eq!(loaded.ui.language.as_deref(), Some("en"));
        assert_eq!(loaded.ui.timeline_preview_enabled, Some(false));
        assert_eq!(loaded.ui.explorer_playable_only, Some(false));
        assert_eq!(loaded.ui.navigation_panel_pin, settings.ui.navigation_panel_pin);
        assert_eq!(loaded.ui.skip_opening_seconds, Some(120));
        assert_eq!(loaded.ui.seek_step_seconds, Some(15));
        assert!(loaded.ui.visualizer_config.is_some());
        assert!(root
            .join("config")
            .join(".settings.os-lock")
            .exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn audio_processing_restores_live_chain_when_saving_fails() {
        let root = test_dir("audio-settings-rollback");
        let settings_path = AppSettings::settings_path(&root);
        // Atomic replacement of a directory with the settings file must fail.
        std::fs::create_dir_all(&settings_path).unwrap();

        let previous = "lavfi=[volume=0.5]";
        let live = std::cell::RefCell::new(previous.to_string());
        let applied = std::cell::RefCell::new(Vec::new());
        let result = AppSettings::update_audio_processing_at(
            &root,
            |settings| settings.audio_normalize = Some("loudnorm".into()),
            || Ok(live.borrow().clone()),
            |chain| {
                applied.borrow_mut().push(chain.to_string());
                *live.borrow_mut() = chain.to_string();
                Ok(())
            },
        );

        assert!(result.is_err());
        assert_eq!(
            applied.into_inner(),
            [audio_filter_chain(AudioNormalizeMode::Night, true), previous.to_string()],
        );
        assert_eq!(live.into_inner(), previous);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn malformed_settings_recovers_valid_fields() {
        let root = test_dir("settings-recovery");
        let config = root.join("config");
        std::fs::create_dir_all(&config).unwrap();
        std::fs::write(
            config.join("settings.json"),
            r#"{
                "screenshot_directory": "shots",
                "allow_multi_instance": true,
                "auto_load_tracks": true,
                "screenshot_subtitles": true,
                "ambient": "invalid",
                "ui": {
                    "settings_style": "sidebar",
                    "language": "en"
                }
            }"#,
        )
        .unwrap();

        let loaded = AppSettings::load_result(&root).unwrap();
        assert_eq!(
            loaded.screenshot_directory.as_deref(),
            Some("shots")
        );
        assert!(loaded.allow_multi_instance);
        assert!(loaded.auto_load_tracks);
        assert!(loaded.screenshot_subtitles);
        assert_eq!(
            loaded.ui.settings_style.as_deref(),
            Some("sidebar")
        );
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn legacy_settings_without_language_migrates_to_russian() {
        let root = test_dir("settings-legacy-ru");
        let config = root.join("config");
        std::fs::create_dir_all(&config).unwrap();
        std::fs::write(
            config.join("settings.json"),
            r##"{
                "screenshot_directory": "shots",
                "ui": {
                    "accent_color": "#7fc7ff"
                }
            }"##,
        )
        .unwrap();

        let loaded = AppSettings::load_result(&root).unwrap();
        assert_eq!(loaded.ui.language.as_deref(), Some("ru"));
        assert_eq!(loaded.ui.settings_style.as_deref(), Some("modal"));
        assert!(!loaded.screenshot_subtitles);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn concurrent_updates_do_not_lose_changes() {
        let root = Arc::new(test_dir("settings-concurrent"));
        let mut threads = Vec::new();
        for _ in 0..8 {
            let path = Arc::clone(&root);
            threads.push(std::thread::spawn(move || {
                for _ in 0..25 {
                    AppSettings::update(&path, |settings| {
                        settings.launch_count =
                            settings.launch_count.saturating_add(1);
                    })
                    .unwrap();
                }
            }));
        }
        for thread in threads {
            thread.join().unwrap();
        }

        let loaded = AppSettings::load_result(root.as_ref()).unwrap();
        assert_eq!(loaded.launch_count, 200);
        let _ = std::fs::remove_dir_all(root.as_ref());
    }

    #[test]
    fn test_video_audio_settings_backward_compatibility() {
        // Verify that legacy settings.json without new fields deserializes cleanly,
        // with new fields initialized to None.
        let root = test_dir("settings-legacy-audio-video");
        let config = root.join("config");
        std::fs::create_dir_all(&config).unwrap();
        std::fs::write(
            config.join("settings.json"),
            r##"{
                "screenshot_directory": "shots",
                "ui": {
                    "accent_color": "#7fc7ff"
                }
            }"##,
        )
        .unwrap();

        let loaded = AppSettings::load_result(&root).unwrap();
        assert_eq!(loaded.audio_limiter_enabled, None);
        assert_eq!(loaded.hdr_target_mode, None);
        assert_eq!(loaded.dolby_vision_safe_mode, None);
        assert_eq!(loaded.tone_mapping, None);
        assert_eq!(loaded.hdr_contrast_recovery, None);
        assert_eq!(loaded.dither_depth, None);
        assert_eq!(loaded.deband_enabled, None);
        assert_eq!(loaded.deband_preset, None);
        assert_eq!(loaded.audio_latency_fix, None);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn test_video_audio_settings_round_trip() {
        // Verify saving and reading all new optimization fields.
        let root = test_dir("settings-audio-video-roundtrip");
        let config = root.join("config");
        std::fs::create_dir_all(&config).unwrap();

        AppSettings::update(&root, |s| {
            s.audio_limiter_enabled = Some(false);
            s.hdr_target_mode = Some("sdr".to_string());
            s.dolby_vision_safe_mode = Some(true);
            s.tone_mapping = Some("bt.2446a".to_string());
            s.hdr_contrast_recovery = Some(0.3);
            s.dither_depth = Some("10".to_string());
            s.deband_enabled = Some(true);
            s.deband_preset = Some("strong".to_string());
            s.audio_latency_fix = Some(true);
        })
        .unwrap();

        let loaded = AppSettings::load_result(&root).unwrap();
        assert_eq!(loaded.audio_limiter_enabled, Some(false));
        assert_eq!(loaded.hdr_target_mode.as_deref(), Some("sdr"));
        assert_eq!(loaded.dolby_vision_safe_mode, Some(true));
        assert_eq!(loaded.tone_mapping.as_deref(), Some("bt.2446a"));
        assert_eq!(loaded.hdr_contrast_recovery, Some(0.3));
        assert_eq!(loaded.dither_depth.as_deref(), Some("10"));
        assert_eq!(loaded.deband_enabled, Some(true));
        assert_eq!(loaded.deband_preset.as_deref(), Some("strong"));
        assert_eq!(loaded.audio_latency_fix, Some(true));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn settings_cache_serves_hits_and_invalidates_on_external_file_write() {
        let root = test_dir("settings-cache-invalidation");
        AppSettings::update(&root, |s| {
            s.screenshot_directory = Some("initial_shots".to_string());
            s.auto_load_tracks = true;
        })
        .unwrap();

        let cached_hit = AppSettings::load_result(&root).unwrap();
        assert_eq!(cached_hit.screenshot_directory.as_deref(), Some("initial_shots"));
        assert!(cached_hit.auto_load_tracks);

        // Simulate a secondary multi-instance process rewriting settings.json externally.
        let settings_path = AppSettings::settings_path(&root);
        std::fs::write(
            &settings_path,
            r#"{
                "screenshot_directory": "external_instance_shots",
                "auto_load_tracks": false
            }"#,
        )
        .unwrap();

        let reloaded = AppSettings::load_result(&root).unwrap();
        assert_eq!(
            reloaded.screenshot_directory.as_deref(),
            Some("external_instance_shots")
        );
        assert!(!reloaded.auto_load_tracks);
        let _ = std::fs::remove_dir_all(root);
    }
}
