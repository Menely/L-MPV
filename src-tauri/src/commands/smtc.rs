//! IPC-команды для управления системной карточкой Windows SMTC из фронтенда.

use crate::smtc::{SmtcHandle, SmtcPlaybackPayload, SmtcTrackPayload};
use tauri::State;

/// Обновляет отображаемые метаданные текущего трека в карточке Windows SMTC.
#[tauri::command]
pub fn update_smtc_track(
    smtc: State<'_, SmtcHandle>,
    payload: SmtcTrackPayload,
) -> Result<(), String> {
    let mut lock = smtc
        .0
        .lock()
        .map_err(|_| "Не удалось захватить мьютекс SMTC".to_string())?;

    if let Some(ref mut service) = *lock {
        service.update_track(payload)?;
    }
    Ok(())
}

/// Обновляет состояние воспроизведения (Play/Pause/Seek) в Windows SMTC.
#[tauri::command]
pub fn update_smtc_playback(
    smtc: State<'_, SmtcHandle>,
    payload: SmtcPlaybackPayload,
) -> Result<(), String> {
    let mut lock = smtc
        .0
        .lock()
        .map_err(|_| "Не удалось захватить мьютекс SMTC".to_string())?;

    if let Some(ref mut service) = *lock {
        service.update_playback(payload)?;
    }
    Ok(())
}

/// Сбрасывает метаданные и переводит Windows SMTC в остановленное состояние.
#[tauri::command]
pub fn clear_smtc(smtc: State<'_, SmtcHandle>) -> Result<(), String> {
    let mut lock = smtc
        .0
        .lock()
        .map_err(|_| "Не удалось захватить мьютекс SMTC".to_string())?;

    if let Some(ref mut service) = *lock {
        service.clear()?;
    }
    Ok(())
}
