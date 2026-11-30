//! Структуры данных и типы для интеграции с System Media Transport Controls (SMTC).

use serde::{Deserialize, Serialize};

/// Метаданные текущего воспроизводимого трека для системного оверлея.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct SmtcTrackPayload {
    /// Название композиции/видео.
    pub title: String,
    /// Имя исполнителя (опционально).
    pub artist: Option<String>,
    /// Название альбома (опционально).
    pub album: Option<String>,
    /// Длительность в секундах.
    pub duration_sec: Option<f64>,
    /// Путь к файлу обложки (URI `file:///...` или абсолютный локальный путь)
    pub cover_url: Option<String>,
    /// Сырые данные обложки в Base64 Data URL (если требуется извлечь и закэшировать локально).
    pub cover_data_url: Option<String>,
}

/// Статус воспроизведения для системного оверлея.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SmtcPlaybackPayload {
    /// Флаг активного воспроизведения (true — играет, false — пауза).
    pub is_playing: bool,
    /// Текущая позиция воспроизведения в секундах.
    pub position_sec: Option<f64>,
}
