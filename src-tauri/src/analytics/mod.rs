//! Local private usage analytics subsystem for the L-MPV player.
//!
//! Stores aggregated statistics in `config/analytics.json`
//! and exposes IPC commands for charts, donuts, and tables in the "System" tab.

pub mod collector;
pub mod types;

pub use collector::{
    flush_to_disk, observe_playback_tick, on_app_launch, set_liquid_glass_active,
};
pub use types::AnalyticsSummary;

/// Returns an aggregated analytics summary for the last `days` days (7..90).
#[tauri::command]
pub fn get_analytics_summary(days: Option<u32>) -> AnalyticsSummary {
    collector::get_summary(days.unwrap_or(14) as usize)
}

/// Enables or disables local analytics collection.
#[tauri::command]
pub fn set_analytics_enabled(enabled: bool) -> Result<(), String> {
    collector::set_enabled(enabled)
}

/// Resets all accumulated analytics statistics.
#[tauri::command]
pub fn reset_analytics() -> Result<(), String> {
    collector::reset_all()
}
