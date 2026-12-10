//! Shared player state managed via Tauri `State`.

use crate::mpv_manager::MpvManager;
use std::sync::{Arc, Mutex};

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
