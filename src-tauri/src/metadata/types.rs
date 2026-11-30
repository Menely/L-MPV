//! Типы данных и структуры для подсистемы извлечения метаданных медиафайлов.
//!
//! Предоставляет унифицированное описание тегов, хронометража и графических
//! обложек для аудио- и видеофайлов, полученных через библиотеку Lofty.

use serde::{Deserialize, Serialize};

/// Унифицированная структура метаданных медиафайла.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct MediaMetadataInfo {
    /// Название композиции или медиа-трека.
    pub title: Option<String>,
    /// Имя исполнителя или автора трека.
    pub artist: Option<String>,
    /// Название альбома.
    pub album: Option<String>,
    /// Исполнитель альбома (если отличается от основного).
    pub album_artist: Option<String>,
    /// Музыкальный жанр.
    pub genre: Option<String>,
    /// Год выпуска.
    pub year: Option<u32>,
    /// Номер дорожки в альбоме.
    pub track_number: Option<u32>,
    /// Общее число дорожек в альбоме.
    pub track_total: Option<u32>,
    /// Номер диска.
    pub disc_number: Option<u32>,
    /// Длительность дорожки в секундах.
    pub duration_sec: Option<f64>,
    /// Признак наличия встроенной графической обложки.
    pub has_cover: bool,
    /// MIME-тип встроенной обложки (например, "image/jpeg" или "image/png").
    pub cover_mime: Option<String>,
    /// Встроенная обложка в формате Base64 Data URL (если запрошено клиентом).
    pub cover_data_url: Option<String>,
}

/// Параметры запроса извлечения метаданных медиафайла.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MetadataExtractOptions {
    /// Флаг включения встроенной обложки в ответе (в виде Base64 Data URL).
    #[serde(default)]
    pub include_cover: bool,
    /// Максимальный размер обложки в байтах (для защиты от чрезмерного расхода памяти).
    #[serde(default = "default_max_cover_bytes")]
    pub max_cover_bytes: usize,
}

impl Default for MetadataExtractOptions {
    fn default() -> Self {
        Self {
            include_cover: false,
            max_cover_bytes: default_max_cover_bytes(),
        }
    }
}

/// Значение по умолчанию для максимального размера обложки (8 МБ).
fn default_max_cover_bytes() -> usize {
    8 * 1024 * 1024
}
