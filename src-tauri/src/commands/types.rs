//! Shared data types, player state, and portable path utilities.
//!
//! Split across focused modules; everything is re-exported here so the
//! `commands::types::*` path keeps working unchanged:
//! - `settings` — `AppSettings`/`UiSettings` model and `settings.json` persistence.
//! - `state` — `PlayerState` managed via Tauri `State`.
//! - `dto` — IPC response structures sent to the frontend.
//! - `fs_atomic` — atomic file writes and portable path resolution.

pub use super::dto::{
    ChapterInfo, MediaInfo, PlaybackState, PlaylistItem, SubtitleLineInfo, TrackInfo,
};
pub use super::fs_atomic::{
    clean_stale_temp_files, get_app_dir, get_config_dir, get_data_dir,
    replace_file_atomic, write_atomic,
};
pub use super::settings::{AppSettings, UiSettings};
pub use super::state::PlayerState;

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
