//! IPC response DTOs exchanged with the frontend.

use serde::{Deserialize, Serialize};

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
