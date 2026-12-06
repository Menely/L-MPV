//! Типы данных для локальной аналитики использования плеера L-MPV.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Дневной срез статистики для построения графиков активности по дням.
#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[serde(default)]
pub struct DailyAnalytics {
    /// Время воспроизведения видео в секундах.
    pub video_sec: f64,
    /// Время воспроизведения аудио в секундах.
    pub audio_sec: f64,
    /// Время с активным AI-апскейлом в секундах.
    pub upscale_sec: f64,
    /// Число открытых файлов за день.
    pub files_opened: u64,
    /// Число запусков плеера за день.
    pub launches: u64,
}

/// Статистика конкретного медиафайла для таблицы наиболее просматриваемого контента.
#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[serde(default)]
pub struct MediaConsumptionItem {
    /// Нормализованный ключ пути (в нижнем регистре для дедупликации).
    pub key: String,
    /// Имя файла без директории для отображения в таблице.
    pub title: String,
    /// Контейнер/расширение (`MKV`, `MP4`, `FLAC` и т.д.).
    pub format: String,
    /// Категория разрешения (`4K UHD`, `1080p`, `Аудио` и т.д.).
    pub resolution: String,
    /// Число открытий файла.
    pub plays: u64,
    /// Суммарное время воспроизведения в секундах.
    pub watch_sec: f64,
    /// Использовался ли AI-апскейл при просмотре.
    pub used_upscale: bool,
    /// Время последнего обновления (Unix seconds).
    pub last_played_at: u64,
}

/// Основное персистентное хранилище аналитики в `config/analytics.json`.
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

/// Элемент суточного графика для фронтенда.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct DailyActivityPoint {
    pub date: String,
    pub video_sec: f64,
    pub audio_sec: f64,
    pub upscale_sec: f64,
    pub files_opened: u64,
    pub launches: u64,
}

/// Универсальная строка распределения для диаграмм и таблиц.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AnalyticsBreakdownRow {
    pub key: String,
    pub seconds: f64,
    pub count: u64,
    pub share_pct: f64,
}

/// Готовая агрегированная сводка аналитики для рендера графиков, диаграмм и таблиц.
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
