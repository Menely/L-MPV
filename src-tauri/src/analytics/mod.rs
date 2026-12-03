//! Подсистема локальной приватной аналитики использования плеера L-MPV.
//!
//! Хранит агрегированную статистику в `config/analytics.json`
//! и предоставляет IPC-команды для графиков, диаграмм и таблиц во вкладке «Система».

pub mod collector;
pub mod types;

pub use collector::{
    flush_to_disk, observe_playback_tick, on_app_launch, set_liquid_glass_active,
};
pub use types::AnalyticsSummary;

/// Возвращает агрегированную сводку аналитики за последние `days` дней (7..90).
#[tauri::command]
pub fn get_analytics_summary(days: Option<u32>) -> AnalyticsSummary {
    collector::get_summary(days.unwrap_or(14) as usize)
}

/// Включает или отключает локальный сбор аналитики.
#[tauri::command]
pub fn set_analytics_enabled(enabled: bool) -> Result<(), String> {
    collector::set_enabled(enabled)
}

/// Полностью сбрасывает накопленную статистику аналитики.
#[tauri::command]
pub fn reset_analytics() -> Result<(), String> {
    collector::reset_all()
}
