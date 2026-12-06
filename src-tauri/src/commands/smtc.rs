//! IPC commands for controlling the Windows SMTC system media card from the frontend.

use crate::smtc::{SmtcHandle, SmtcPlaybackPayload, SmtcTrackPayload};
use tauri::State;

/// Updates displayed metadata for the current track in the Windows SMTC card.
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

/// Updates playback state (Play/Pause/Seek) in Windows SMTC.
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

/// Clears metadata and puts Windows SMTC into stopped state.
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
