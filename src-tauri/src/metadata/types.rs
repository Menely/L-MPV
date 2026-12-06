//! Data types and structures for the media metadata extraction subsystem.
//!
//! Provides unified tag, duration, and cover art descriptions
//! for audio and video files extracted via Lofty.

use serde::{Deserialize, Serialize};

/// Unified media file metadata struct.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct MediaMetadataInfo {
    /// Track or media composition title.
    pub title: Option<String>,
    /// Track artist or author name.
    pub artist: Option<String>,
    /// Album title.
    pub album: Option<String>,
    /// Album artist (if different from track artist).
    pub album_artist: Option<String>,
    /// Music genre.
    pub genre: Option<String>,
    /// Release year.
    pub year: Option<u32>,
    /// Track number in album.
    pub track_number: Option<u32>,
    /// Total tracks in album.
    pub track_total: Option<u32>,
    /// Disc number.
    pub disc_number: Option<u32>,
    /// Track duration in seconds.
    pub duration_sec: Option<f64>,
    /// Whether embedded cover art is present.
    pub has_cover: bool,
    /// MIME type of embedded cover art (e.g., "image/jpeg" or "image/png").
    pub cover_mime: Option<String>,
    /// Embedded cover art as Base64 Data URL (if requested by client).
    pub cover_data_url: Option<String>,
}

/// Options for media metadata extraction request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MetadataExtractOptions {
    /// Flag to include embedded cover art in the response (as Base64 Data URL).
    #[serde(default)]
    pub include_cover: bool,
    /// Maximum cover art size in bytes (guards against excessive memory usage).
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

/// Default maximum cover art size (8 MB).
fn default_max_cover_bytes() -> usize {
    8 * 1024 * 1024
}
