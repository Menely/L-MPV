//! Shared data types, player state, and portable path utilities.
//!
//! All structs are re-exported through `commands/mod.rs` and remain accessible
//! to other backend modules via the `commands::*` path.

use crate::ambient::AmbientSettings;
use crate::audio_filter::{audio_filter_chain, AudioNormalizeMode};
use crate::mpv_manager::MpvManager;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

static SETTINGS_FILE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

struct SettingsFileGuard {
    _file: std::fs::File,
    _process_guard: std::sync::MutexGuard<'static, ()>,
}

/// Deserialization helper for `bool` fields defaulting to `true`.
pub fn default_true() -> bool {
    true
}

// ─── Configuration & Persistence ──────────────────────────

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
    /// Action on video end: true — play next video, false — do nothing.
    #[serde(default = "default_true")]
    pub play_next_on_end: bool,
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
            play_next_on_end: true,
            launch_count: 0,
            postponed_until_launch: 0,
            last_version: String::new(),
            ui: UiSettings::default(),
            // New optimization fields — None guarantees reading legacy settings.json without errors.
            audio_limiter_enabled: None,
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
                eprintln!("L-MPV: Предупреждение: ошибка полного парсинга settings.json, попытка частичного восстановления");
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
                    if let Some(value) = value.get("play_next_on_end").and_then(|item| item.as_bool()) {
                        fallback.play_next_on_end = value;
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

    fn load_result(config_dir: &Path) -> Result<Self, String> {
        let _guard = Self::lock_settings_file(config_dir)?;
        Ok(Self::load_unlocked(config_dir))
    }

    pub fn update<F>(
        config_dir: &Path,
        update: F,
    ) -> Result<Self, String>
    where
        F: FnOnce(&mut Self),
    {
        let _guard = Self::lock_settings_file(config_dir)?;
        let mut settings = Self::load_unlocked(config_dir);
        update(&mut settings);
        settings.save_unlocked(config_dir)?;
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
        let mut settings = Self::load_unlocked(config_dir);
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

/// Limits the number of backup copies per file to `limit`.
fn prune_backups(backups_dir: &Path, file_name: &str, limit: usize) {
    if let Ok(entries) = std::fs::read_dir(backups_dir) {
        let prefix = format!("{}.", file_name);
        let mut matching: Vec<std::path::PathBuf> = entries
            .flatten()
            .filter_map(|e| {
                let p = e.path();
                if p.is_file() {
                    let name = p.file_name()?.to_str()?;
                    if name.starts_with(&prefix) && name.ends_with(".bak") {
                        return Some(p);
                    }
                }
                None
            })
            .collect();
        if matching.len() > limit {
            matching.sort_by_key(|p| {
                p.metadata()
                    .and_then(|m| m.modified())
                    .unwrap_or(std::time::SystemTime::UNIX_EPOCH)
            });
            for old in matching.iter().take(matching.len() - limit) {
                let _ = std::fs::remove_file(old);
            }
        }
    }
}

/// Cleans up stale atomic-write temporary files (.tmp) in the given directory.
pub fn clean_stale_temp_files(dir: &Path) {
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    if name.starts_with('.') && name.ends_with(".tmp") {
                        // Maintenance may run alongside active writes/other windows.
                        // Only remove old crash leftovers, never a fresh atomic temp.
                        let stale = entry.metadata().and_then(|m| m.modified()).ok()
                            .and_then(|time| time.elapsed().ok())
                            .is_some_and(|age| age >= std::time::Duration::from_secs(24 * 60 * 60));
                        if stale { let _ = std::fs::remove_file(path); }
                    }
                }
            }
        }
    }
}

/// Atomic file replacement via Windows API (`MoveFileExW`) or `rename`.
pub fn replace_file_atomic(temp_path: &Path, target_path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{
            MoveFileExW, MOVEFILE_REPLACE_EXISTING,
            MOVEFILE_WRITE_THROUGH,
        };

        let temp_wide = temp_path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<_>>();
        let target_wide = target_path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<_>>();
        let mut last_err = None;
        for attempt in 0..3 {
            let res = unsafe {
                MoveFileExW(
                    PCWSTR(temp_wide.as_ptr()),
                    PCWSTR(target_wide.as_ptr()),
                    MOVEFILE_REPLACE_EXISTING
                        | MOVEFILE_WRITE_THROUGH,
                )
            };
            if res.is_ok() {
                return Ok(());
            }
            last_err = Some(res);
            if attempt < 2 {
                std::thread::sleep(std::time::Duration::from_millis(15));
            }
        }
        last_err
            .unwrap_or(Ok(()))
            .map_err(|error| {
                format!(
                    "Не удалось атомарно заменить файл {}: {}",
                    target_path.display(),
                    error
                )
            })
    }
    #[cfg(not(windows))]
    {
        std::fs::rename(temp_path, target_path)
            .map_err(|error| error.to_string())
    }
}

static ATOMIC_TEMP_COUNTER: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);

/// Atomically writes data to a file by first writing to a temp file
/// in the same directory and atomically replacing (`MoveFileExW` on Windows / `rename` on Unix).
///
/// Prevents JSON corruption and damage to user settings and preset files
/// on power loss or process crash.
///
/// If `create_backup` is true and the target file exists, creates a backup
/// in `config/backups/<filename>.<timestamp>.bak` (retaining up to 10 recent copies).
pub fn write_atomic(target_path: &Path, data: &[u8], create_backup: bool) -> Result<(), String> {
    let parent = target_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));

    std::fs::create_dir_all(parent)
        .map_err(|e| format!("Не удалось создать каталог {}: {}", parent.display(), e))?;

    // Create backup before overwriting
    if create_backup && target_path.exists() {
        if let Ok(app_dir) = get_app_dir() {
            let backups_dir = app_dir.join("config").join("backups");
            if std::fs::create_dir_all(&backups_dir).is_ok() {
                let file_name = target_path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("file");
                let timestamp = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0);
                let backup_path = backups_dir.join(format!("{}.{}.bak", file_name, timestamp));
                let _ = std::fs::copy(target_path, backup_path);

                // Cap backups at 10 per filename
                prune_backups(&backups_dir, file_name, 10);
            }
        }
    }

    let file_stem = target_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("tmp");
    let counter = ATOMIC_TEMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let temp_path = parent.join(format!(".{}.{}.{}.tmp", file_stem, std::process::id(), counter));

    let write_res = (|| {
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .open(&temp_path)
            .map_err(|e| format!("Не удалось открыть временный файл {}: {}", temp_path.display(), e))?;
        file.write_all(data)
            .map_err(|e| format!("Ошибка записи во временный файл {}: {}", temp_path.display(), e))?;
        file.sync_all()
            .map_err(|e| format!("Ошибка синхронизации временного файла {}: {}", temp_path.display(), e))?;
        // Close the file handle before calling MoveFileExW
        // to avoid Windows file sharing violations.
        drop(file);
        replace_file_atomic(&temp_path, target_path)
    })();

    if write_res.is_err() {
        let _ = std::fs::remove_file(&temp_path);
    }

    write_res
}

// ─── Player State ─────────────────────────────────────────

/// Player state managed via Tauri State.
pub struct PlayerState {
    pub(crate) ebu128: super::ebu128::Ebu128,
    /// Only the first CLI file is held until the visible frontend is ready.
    pub startup_playback: Mutex<Option<String>>,
    /// Main mpv context.
    pub mpv: Arc<MpvManager>,
    /// Bar backlight controller (Ambient Light).
    pub ambient_controller:
        Arc<crate::ambient::AmbientController>,
    /// Flag to open the MediaInfo window on cold app launch (CLI flag --mediainfo).
    pub startup_open_mediainfo:
        std::sync::atomic::AtomicBool,
    /// Audio capture and spectrum computation manager for the visualizer.
    pub audio_capture:
        Arc<crate::audio_capture::AudioCaptureManager>,
}

// ─── IPC Response Structures ──────────────────────────────

/// Information about the currently playing media file.
#[derive(Serialize, Clone)]
pub struct MediaInfo {
    /// File path or URL.
    pub path: String,
    /// Duration in seconds.
    pub duration: f64,
    /// Current playback position in seconds.
    pub position: f64,
    /// Current frame number.
    pub frame: i64,
    /// Total frame count.
    pub frame_count: i64,
    /// Frame rate (FPS).
    pub fps: f64,
    /// Actual video output width after filters and aspect correction.
    pub width: i64,
    /// Actual video output height after filters and aspect correction.
    pub height: i64,
    /// Raw encoded video stream width (before SAR/DAR scaling, filters, or rotation).
    #[serde(default)]
    pub source_width: i64,
    /// Raw encoded video stream height (before SAR/DAR scaling, filters, or rotation).
    #[serde(default)]
    pub source_height: i64,
    /// Whether a video track exists in the track list (`None` — list not yet populated).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_track: Option<bool>,
    /// Whether a video track is selected.
    pub has_video: bool,
    /// Whether video output is configured and its dimensions are ready.
    pub video_ready: bool,
    /// Video codec.
    pub video_codec: String,
    /// Audio codec.
    pub audio_codec: String,
    /// Pause state.
    pub paused: bool,
    /// Current playback speed.
    pub speed: f64,
    /// Current volume (0-100).
    pub volume: f64,
    /// File size in bytes.
    pub file_size: f64,
    /// Audio channels (e.g., "stereo", "5.1").
    pub audio_channels: String,
    /// Audio bitrate.
    pub audio_bitrate: f64,
    /// Video bitrate.
    pub video_bitrate: f64,
    /// Overall file bitrate.
    pub total_bitrate: f64,
    /// HDR metadata (if applicable).
    pub hdr_info: String,
    /// Number of dropped frames.
    pub dropped_frames: i64,
    /// Video stream color space (e.g., "BT.709", "BT.2020", "DCI-P3").
    #[serde(default)]
    pub color_space: String,
    /// Video stream color bit depth (e.g., "10-bit", "8-bit", "12-bit").
    #[serde(default)]
    pub bit_depth: String,
    /// Source pixel format (e.g., "yuv420p10le", "nv12").
    #[serde(default)]
    pub pixel_format: String,
}

/// Dynamic playback state for lightweight regular polling.
#[derive(Serialize, Clone)]
pub struct PlaybackState {
    /// Current playback position in seconds.
    pub position: f64,
    /// Total duration of the current media file in seconds.
    pub duration: f64,
    /// Current frame number.
    pub frame: i64,
    /// Pause state.
    pub paused: bool,
    /// Current playback speed.
    pub speed: f64,
    /// Current volume (0-100).
    pub volume: f64,
    /// Instantaneous audio bitrate.
    pub audio_bitrate: f64,
    /// Instantaneous video bitrate.
    pub video_bitrate: f64,
    /// Number of dropped frames.
    pub dropped_frames: i64,
    /// Stream byte position.
    pub stream_pos: f64,
    /// Path to the current media file.
    pub path: String,
    /// Actual video output width after filters and aspect correction.
    pub video_width: i64,
    /// Actual video output height after filters and aspect correction.
    pub video_height: i64,
    /// Raw encoded video stream width (`video-params/w` / `width`) without SAR or filter scaling.
    #[serde(default)]
    pub source_video_width: i64,
    /// Raw encoded video stream height (`video-params/h` / `height`) without SAR or filter scaling.
    #[serde(default)]
    pub source_video_height: i64,
    /// Whether a video track exists in the track list (`None` — list not yet populated).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_track: Option<bool>,
    /// Whether a video track is selected.
    pub has_video: bool,
    /// Whether video output is configured and its dimensions are ready.
    pub video_ready: bool,
    /// Currently active audio track.
    pub current_aid: String,
    /// Currently active subtitle track.
    pub current_sid: String,
    /// Currently active video track.
    pub current_vid: String,
    /// Total number of detected tracks in the container/player.
    pub track_count: i64,
    /// End-of-file (EOF) reached flag.
    pub eof_reached: bool,
}

    /// Information about a track (audio, subtitles, video).
#[derive(Serialize, Clone)]
#[allow(dead_code)]
pub struct TrackInfo {
    /// Track ID.
    pub id: i64,
    /// Track type: "audio", "sub", "video".
    #[serde(rename = "type")]
    pub track_type: String,
    /// Track title.
    pub title: String,
    /// Track language.
    pub lang: String,
    /// Whether the track is currently active.
    pub selected: bool,
    /// Track codec.
    pub codec: String,
    /// Whether the track is an external file.
    pub external: bool,
    /// Path to the external file.
    pub external_filename: String,
    /// Stream index in FFmpeg (-1 if unavailable).
    pub ff_index: i64,
}

/// Chapter information.
#[derive(Serialize, Clone)]
#[allow(dead_code)]
pub struct ChapterInfo {
    /// Chapter index.
    pub index: i64,
    /// Chapter title.
    pub title: String,
    /// Chapter start time in seconds.
    pub time: f64,
}

/// Subtitle cue line with timestamps for interactive search and technical inspection.
#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub struct SubtitleLineInfo {
    /// Line ordinal number (1-based).
    pub index: usize,
    /// Cue start time in seconds.
    pub start: f64,
    /// Cue end time in seconds.
    pub end: f64,
    /// Cleaned cue text.
    pub text: String,
    /// Original raw text with markup tags (ASS/SRT).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<String>,
    /// Subtitle style name (e.g., "Default", "Signs", "Dialogue").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    /// Character or actor name for the cue.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor: Option<String>,
    /// Overlay layer number (Z-layer in ASS/SSA).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layer: Option<i32>,
    /// Font family (e.g., "Arial", "Trebuchet MS").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_name: Option<String>,
    /// Font size in pixels/points.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_size: Option<f64>,
    /// Primary text color in "#RRGGBB" format.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Cue positioning or alignment (e.g., "\pos(120,450)" or "an2").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<String>,
    /// Special cue effect (e.g., "Karaoke", "Banner").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effect: Option<String>,
}

/// Playlist item.
#[derive(Serialize, Clone)]
pub struct PlaylistItem {
    /// Index in playlist.
    pub index: i64,
    /// File path or URL.
    pub filename: String,
    /// Display filename.
    pub title: String,
    /// Whether this is the currently active item.
    pub current: bool,
}

// ─── Portable Path Utilities ──────────────────────────────

/// Returns the absolute path to the base portable application directory (next to the executable).
pub fn get_app_dir() -> Result<std::path::PathBuf, String> {
    std::env::current_exe()
        .map_err(|e| {
            format!(
                "Не удалось определить путь \
                 к исполняемому файлу: {e}"
            )
        })?
        .parent()
        .map(|p| p.to_path_buf())
        .ok_or_else(|| {
            "Не удалось определить директорию \
             исполняемого файла"
                .to_string()
        })
}

/// Returns the absolute path to the portable config/ directory next to the executable.
pub fn get_config_dir() -> Result<std::path::PathBuf, String> {
    let dir = get_app_dir()?.join("config");
    if !dir.exists() {
        let _ = std::fs::create_dir_all(&dir);
    }
    Ok(dir)
}

/// Returns the absolute path to the portable data/ directory next to the executable.
pub fn get_data_dir() -> Result<std::path::PathBuf, String> {
    let dir = get_app_dir()?.join("data");
    if !dir.exists() {
        let _ = std::fs::create_dir_all(&dir);
    }
    Ok(dir)
}

// ─── Helper Functions ─────────────────────────────────────

/// Escapes paths for mpv commands.
pub fn escape_mpv_path(path: &str) -> String {
    path.replace('\\', "/").replace('"', "\\\"")
}

/// Checks supported video file extensions.
pub fn is_video_extension(ext: &str) -> bool {
    matches!(
        ext.to_lowercase().as_str(),
        "mp4"
            | "mkv"
            | "avi"
            | "mov"
            | "webm"
            | "flv"
            | "wmv"
            | "m4v"
            | "ts"
            | "3gp"
            | "ogv"
            | "vob"
            | "yuv"
    )
}

/// Checks supported audio file extensions.
pub fn is_audio_extension(ext: &str) -> bool {
    matches!(
        ext.to_lowercase().as_str(),
        "mka"
            | "ac3"
            | "eac3"
            | "dts"
            | "dtshd"
            | "truehd"
            | "thd"
            | "flac"
            | "wav"
            | "aac"
            | "mp3"
            | "ogg"
            | "opus"
            | "m4a"
            | "wma"
    )
}

/// Checks supported subtitle file extensions.
pub fn is_subtitle_extension(ext: &str) -> bool {
    matches!(
        ext.to_lowercase().as_str(),
        "srt" | "ass" | "ssa" | "vtt" | "sub" | "sup"
            | "idx" | "lrc"
    )
}

/// Natural string comparison (Natural Sort).
/// Orders embedded numbers naturally (e.g., "Episode 2" before "Episode 10")
/// and is Unicode case-insensitive.
pub fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let mut a_chars = a.chars().peekable();
    let mut b_chars = b.chars().peekable();

    loop {
        match (a_chars.peek(), b_chars.peek()) {
            (None, None) => return std::cmp::Ordering::Equal,
            (None, Some(_)) => {
                return std::cmp::Ordering::Less
            }
            (Some(_), None) => {
                return std::cmp::Ordering::Greater
            }
            (Some(ca), Some(cb))
                if ca.is_ascii_digit()
                    && cb.is_ascii_digit() =>
            {
                let mut na_str = String::new();
                while let Some(d) = a_chars.peek() {
                    if d.is_ascii_digit() {
                        na_str
                            .push(a_chars.next().unwrap());
                    } else {
                        break;
                    }
                }
                let mut nb_str = String::new();
                while let Some(d) = b_chars.peek() {
                    if d.is_ascii_digit() {
                        nb_str
                            .push(b_chars.next().unwrap());
                    } else {
                        break;
                    }
                }

                let na =
                    na_str.parse::<u128>().unwrap_or(0);
                let nb =
                    nb_str.parse::<u128>().unwrap_or(0);

                match na.cmp(&nb) {
                    std::cmp::Ordering::Equal => {
                        match na_str.len().cmp(&nb_str.len())
                        {
                            std::cmp::Ordering::Equal => {
                                continue
                            }
                            ord => return ord,
                        }
                    }
                    ord => return ord,
                }
            }
            (Some(_), Some(_)) => {
                let ca = a_chars.next().unwrap();
                let cb = b_chars.next().unwrap();
                let ca_lower =
                    ca.to_lowercase().collect::<Vec<_>>();
                let cb_lower =
                    cb.to_lowercase().collect::<Vec<_>>();

                match ca_lower.cmp(&cb_lower) {
                    std::cmp::Ordering::Equal => continue,
                    ord => return ord,
                }
            }
        }
    }
}

#[cfg(test)]
mod settings_tests {
    use super::*;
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
        assert_eq!(loaded.tone_mapping.as_deref(), Some("bt.2446a"));
        assert_eq!(loaded.hdr_contrast_recovery, Some(0.3));
        assert_eq!(loaded.dither_depth.as_deref(), Some("10"));
        assert_eq!(loaded.deband_enabled, Some(true));
        assert_eq!(loaded.deband_preset.as_deref(), Some("strong"));
        assert_eq!(loaded.audio_latency_fix, Some(true));
        let _ = std::fs::remove_dir_all(root);
    }
}

#[cfg(test)]
mod temp_cleanup_tests {
    use super::*;
    #[test]
    fn deferred_cleanup_preserves_fresh_atomic_writes() {
        let root = std::env::temp_dir().join(format!("lmpv-stale-temp-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let fresh = root.join(".settings.fresh.tmp");
        let old = root.join(".settings.old.tmp");
        std::fs::write(&fresh, "active").unwrap();
        std::fs::write(&old, "abandoned").unwrap();
        let old_time = std::time::SystemTime::now() - std::time::Duration::from_secs(48 * 60 * 60);
        std::fs::File::options().write(true).open(&old).unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(old_time)).unwrap();
        clean_stale_temp_files(&root);
        assert_eq!(std::fs::read_to_string(&fresh).unwrap(), "active");
        assert!(!old.exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}
