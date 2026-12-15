//! Tauri IPC commands for controlling the player from the frontend.
//!
//! Each command is annotated with `#[tauri::command]`
//! and exposed to JavaScript/TypeScript via `invoke()`.
//!
//! Organized by Single Responsibility Principle (SRP):
//! each submodule focuses on a specific functional domain.

mod config;
pub(crate) mod background_io;
mod dir_scan;
mod dto;
pub(crate) mod ebu128;
mod explorer;
pub mod heatmap;
mod history;
mod file_lock;
mod fs_atomic;
pub mod matroska;
mod playback;
mod playlist;
mod saved_playlists;
mod screenshots;
mod presets;
mod rendering_stats;
mod settings;
mod state;
mod subtitles;
mod system;
mod startup;
pub mod metadata;
pub mod smtc;
mod tracks;
pub mod thumbnails;
pub mod types;

// ─── Type Re-exports ─────────────────────────────────────
#[allow(unused_imports)]
pub use heatmap::*;
#[allow(unused_imports)]
pub use matroska::*;
pub use types::*;

// ─── IPC Command Re-exports ──────────────────────────────
pub use config::*;
pub use explorer::*;
pub use history::*;
pub use metadata::*;
pub use smtc::*;
pub use playback::*;
pub use playlist::*;
pub use saved_playlists::*;
pub use screenshots::*;
pub use presets::*;
pub use rendering_stats::*;
pub use subtitles::*;
pub use system::*;
pub use startup::*;
pub use tracks::*;
pub use thumbnails::*;
