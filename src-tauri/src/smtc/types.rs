//! Data structures and types for System Media Transport Controls (SMTC) integration.

use serde::{Deserialize, Serialize};

/// Metadata for the currently playing track shown in the system overlay.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct SmtcTrackPayload {
    /// Track/video title.
    pub title: String,
    /// Artist name (optional).
    pub artist: Option<String>,
    /// Album title (optional).
    pub album: Option<String>,
    /// Duration in seconds.
    pub duration_sec: Option<f64>,
    /// Cover art file path (`file:///...` URI or absolute local path).
    pub cover_url: Option<String>,
    /// Raw cover art bytes as Base64 Data URL (if extraction and local caching are needed).
    pub cover_data_url: Option<String>,
}

/// Playback status for the system overlay.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SmtcPlaybackPayload {
    /// Active playback flag (true — playing, false — paused).
    pub is_playing: bool,
    /// Current playback position in seconds.
    pub position_sec: Option<f64>,
}
