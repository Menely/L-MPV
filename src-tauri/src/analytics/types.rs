//! Data types for local L-MPV player usage analytics.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Daily statistics slice for building daily activity charts.
#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[serde(default)]
pub struct DailyAnalytics {
    /// Video playback time in seconds.
    pub video_sec: f64,
    /// Audio playback time in seconds.
    pub audio_sec: f64,
    /// Active AI upscaling time in seconds.
    pub upscale_sec: f64,
    /// Number of files opened on this day.
    pub files_opened: u64,
    /// Number of player launches on this day.
    pub launches: u64,
}

/// Per-media-file statistics for the top watched content table.
#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[serde(default)]
pub struct MediaConsumptionItem {
    /// Normalized lowercase path key for deduplication.
    pub key: String,
    /// Filename without directory for table display.
    pub title: String,
    /// Container/extension (`MKV`, `MP4`, `FLAC`, etc.).
    pub format: String,
    /// Resolution category (`4K UHD`, `1080p`, `Audio`, etc.).
    pub resolution: String,
    /// Number of times the file was opened.
    pub plays: u64,
    /// Total playback time in seconds.
    pub watch_sec: f64,
    /// Whether AI upscaling was used during playback.
    pub used_upscale: bool,
    /// Last update timestamp (Unix seconds).
    pub last_played_at: u64,
}

/// Primary persistent analytics store in `config/analytics.json`.
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(default)]
pub struct AnalyticsStore {
    pub version: u32,
    pub enabled: bool,
    pub first_recorded_at: Option<u64>,
    pub last_updated_at: Option<u64>,
    pub launches: u64,
    pub total_watch_sec: f64,
    pub total_listen_sec: f64,
    pub files_opened: u64,
    pub files_completed: u64,
    pub upscale_watch_sec: f64,
    pub upscale_by_backend: BTreeMap<String, f64>,
    pub hwdec_sec: f64,
    pub swdec_sec: f64,
    pub subtitles_watch_sec: f64,
    pub liquid_glass_sec: f64,
    pub total_dropped_frames: u64,
    pub speed_weighted_sum: f64,
    pub speed_sample_sec: f64,
    pub by_video_codec: BTreeMap<String, f64>,
    pub by_audio_codec: BTreeMap<String, f64>,
    pub by_audio_language: BTreeMap<String, f64>,
    pub by_subtitle_language: BTreeMap<String, f64>,
    pub by_resolution: BTreeMap<String, f64>,
    pub by_container: BTreeMap<String, u64>,
    pub by_container_sec: BTreeMap<String, f64>,
    pub daily: BTreeMap<String, DailyAnalytics>,
    pub hourly_activity: Vec<f64>,
    pub media_items: BTreeMap<String, MediaConsumptionItem>,
}

impl Default for AnalyticsStore {
    fn default() -> Self {
        Self {
            version: 1,
            enabled: true,
            first_recorded_at: None,
            last_updated_at: None,
            launches: 0,
            total_watch_sec: 0.0,
            total_listen_sec: 0.0,
            files_opened: 0,
            files_completed: 0,
            upscale_watch_sec: 0.0,
            upscale_by_backend: BTreeMap::new(),
            hwdec_sec: 0.0,
            swdec_sec: 0.0,
            subtitles_watch_sec: 0.0,
            liquid_glass_sec: 0.0,
            total_dropped_frames: 0,
            speed_weighted_sum: 0.0,
            speed_sample_sec: 0.0,
            by_video_codec: BTreeMap::new(),
            by_audio_codec: BTreeMap::new(),
            by_audio_language: BTreeMap::new(),
            by_subtitle_language: BTreeMap::new(),
            by_resolution: BTreeMap::new(),
            by_container: BTreeMap::new(),
            by_container_sec: BTreeMap::new(),
            daily: BTreeMap::new(),
            hourly_activity: vec![0.0; 24],
            media_items: BTreeMap::new(),
        }
    }
}

/// Daily chart entry for the frontend.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct DailyActivityPoint {
    pub date: String,
    pub video_sec: f64,
    pub audio_sec: f64,
    pub upscale_sec: f64,
    pub files_opened: u64,
    pub launches: u64,
}

/// Universal distribution row for charts and tables.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AnalyticsBreakdownRow {
    pub key: String,
    pub seconds: f64,
    pub count: u64,
    pub share_pct: f64,
}

/// Aggregated analytics summary ready for rendering charts, donuts, and tables.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AnalyticsSummary {
    pub enabled: bool,
    pub first_recorded_at: Option<u64>,
    pub last_updated_at: Option<u64>,
    pub launches: u64,
    pub total_playback_sec: f64,
    pub total_watch_sec: f64,
    pub total_listen_sec: f64,
    pub files_opened: u64,
    pub files_completed: u64,
    pub completion_rate_pct: f64,
    pub upscale_watch_sec: f64,
    pub upscale_share_pct: f64,
    pub hwdec_sec: f64,
    pub swdec_sec: f64,
    pub hwdec_share_pct: f64,
    pub subtitles_watch_sec: f64,
    pub liquid_glass_sec: f64,
    pub lmpv_theme_sec: f64,
    pub total_dropped_frames: u64,
    pub average_speed: f64,
    pub daily_series: Vec<DailyActivityPoint>,
    pub hourly_activity: Vec<f64>,
    pub resolutions: Vec<AnalyticsBreakdownRow>,
    pub video_codecs: Vec<AnalyticsBreakdownRow>,
    pub audio_codecs: Vec<AnalyticsBreakdownRow>,
    pub audio_languages: Vec<AnalyticsBreakdownRow>,
    pub subtitle_languages: Vec<AnalyticsBreakdownRow>,
    pub containers: Vec<AnalyticsBreakdownRow>,
    pub upscale_backends: Vec<AnalyticsBreakdownRow>,
    pub top_media: Vec<MediaConsumptionItem>,
}
