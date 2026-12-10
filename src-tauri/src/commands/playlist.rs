//! Playlist navigation and directory scanning.
//!
//! Responsible for building the playlist from sibling files in the directory,
//! navigating between items, and forcing list refreshes.

use super::dir_scan::{
    current_open_generation, list_folder_while,
    next_open_generation,
};
use super::history::{
    apply_resume_start, save_current_playback_position,
    save_history_to_disk,
};
use super::types::{
    escape_mpv_path, is_audio_extension, is_video_extension,
    natural_cmp, PlayerState, PlaylistItem,
};
use crate::mpv_manager::MpvManager;
use tauri::State;

/// Switches to the previous file in the playlist.
#[tauri::command]
pub fn playlist_prev(
    state: State<'_, PlayerState>,
) -> Result<(), String> {
    super::startup::cancel_startup_playback(&state, true)?;
    save_current_playback_position(&state);
    save_history_to_disk();
    let _transition = super::dir_scan::lock_open_transition()?;
    let (pos, _) = playlist_position(&state.mpv);
    if let Some(target) =
        playlist_filename_at(&state.mpv, pos - 1)
    {
        // Single resume point: frontend does not perform a second seek.
        let _ = apply_resume_start(&state, &target);
    }
    state.mpv.command("playlist-prev")?;
    state.ambient_controller.invalidate();
    Ok(())
}

/// Switches to the next file in the playlist.
#[tauri::command]
pub fn playlist_next(
    state: State<'_, PlayerState>,
) -> Result<(), String> {
    super::startup::cancel_startup_playback(&state, true)?;
    save_current_playback_position(&state);
    save_history_to_disk();
    let _transition = super::dir_scan::lock_open_transition()?;
    let (pos, _) = playlist_position(&state.mpv);
    if let Some(target) =
        playlist_filename_at(&state.mpv, pos + 1)
    {
        let _ = apply_resume_start(&state, &target);
    }
    state.mpv.command("playlist-next")?;
    state.ambient_controller.invalidate();
    Ok(())
}

/// Current item index and total playlist item count.
///
/// Both values are read from mpv's in-memory state — no disk I/O.
fn playlist_position(mpv: &MpvManager) -> (i64, i64) {
    let count = mpv
        .get_property_double("playlist/count")
        .unwrap_or(0.0) as i64;
    let pos = mpv
        .get_property_double("playlist-pos")
        .unwrap_or(-1.0) as i64;
    (pos, count)
}

/// File path of a playlist item by index.
///
/// Used to set resume start BEFORE navigation while mpv hasn't
/// switched the current file yet.
fn playlist_filename_at(
    mpv: &MpvManager,
    index: i64,
) -> Option<String> {
    if index < 0 {
        return None;
    }
    match mpv.get_property_string(&format!(
        "playlist/{}/filename",
        index
    )) {
        Ok(name) if !name.is_empty() => Some(name),
        _ => None,
    }
}

/// Returns the playlist.
#[tauri::command]
pub fn get_playlist(
    state: State<'_, PlayerState>,
) -> Result<Vec<PlaylistItem>, String> {
    let mpv = &state.mpv;
    let (current_pos, count) = playlist_position(mpv);
    let mut playlist =
        Vec::with_capacity(count.max(0) as usize);

    for i in 0..count {
        let filename = mpv
            .get_property_string(&format!(
                "playlist/{}/filename",
                i
            ))
            .unwrap_or_default();

        // Always use the clean filename with extension from the Windows filesystem
        // so playlist titles stay strictly uniform and aren't overridden by
        // internal container tags during playback.
        let file_name = std::path::Path::new(&filename)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();

        let title = if !file_name.is_empty() {
            file_name
        } else {
            mpv.get_property_string(&format!(
                "playlist/{}/title",
                i
            ))
            .unwrap_or_else(|_| filename.clone())
        };

        let current = i == current_pos;

        playlist.push(PlaylistItem {
            index: i,
            filename,
            title,
            current,
        });
    }

    Ok(playlist)
}

/// Plays a specific playlist item by index.
#[tauri::command]
pub fn play_playlist_item(
    state: State<'_, PlayerState>,
    index: i64,
) -> Result<(), String> {
    super::startup::cancel_startup_playback(&state, true)?;
    if index < 0 {
        return Err(
            "Недопустимый отрицательный индекс \
             элемента плейлиста"
                .to_string(),
        );
    }
    let _transition = super::dir_scan::lock_open_transition()?;
    let current_pos = state
        .mpv
        .get_property_double("playlist-pos")
        .unwrap_or(-1.0) as i64;
    if index == current_pos {
        // If the currently playing file is selected, avoid resetting its position to 0
        return Ok(());
    }
    save_current_playback_position(&state);
    save_history_to_disk();
    if let Some(target) =
        playlist_filename_at(&state.mpv, index)
    {
        let _ = apply_resume_start(&state, &target);
    }
    state
        .mpv
        .set_property_string(
            "playlist-pos",
            &index.to_string(),
        )?;
    state.ambient_controller.invalidate();
    Ok(())
}

/// Forces directory rescan and playlist refresh.
#[tauri::command]
pub fn reload_folder_playlist(
    app: tauri::AppHandle,
    state: State<'_, PlayerState>,
) -> Result<(), String> {
    let transition = super::dir_scan::lock_open_transition()?;
    let current_path = state
        .mpv
        .get_property_string("path")
        .unwrap_or_default();
    if current_path.is_empty() {
        return Ok(());
    }
    // New generation: any stale background completion from open_file
    // must stop and avoid duplicating entries.
    let generation = next_open_generation();
    // Clear all other playlist entries in mpv except the current file
    let _ = state.mpv.command("playlist-clear");
    drop(transition);
    let target_path =
        std::path::PathBuf::from(&current_path);
    populate_folder_playlist(
        &state.mpv,
        &target_path,
        Some(&app),
        generation,
        false,
    )
}

/// Selects extension matcher matching the opened file kind (audio vs video).
fn sibling_extension_matcher(target_path: &std::path::Path) -> fn(&str) -> bool {
    let is_audio = target_path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(is_audio_extension);
    if is_audio {
        is_audio_extension
    } else {
        is_video_extension
    }
}

/// Automatically populates the playlist with sibling media files from the directory
/// (audio files when an audio file is opened, otherwise video files) using natural sorting.
///
/// Directory is read ONCE via shared `list_folder` (no per-file stat syscalls);
/// subsequent work uses the in-memory list. Safe to run on a background thread:
/// all mpv calls are serialized inside libmpv.
pub fn populate_folder_playlist(
    mpv: &MpvManager,
    target_path: &std::path::Path,
    app: Option<&tauri::AppHandle>,
    generation: u64,
    defer_io: bool,
) -> Result<(), String> {
    let parent = match target_path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => std::path::Path::new("."),
    };

    let target = target_path.to_string_lossy();
    let mut scan_gate = defer_io.then(|| super::background_io::ScanGate::new(mpv, &target, "", generation));
    let mut keep_reading = || scan_gate.as_mut().is_none_or(|gate| gate.keep_reading());
    let Some(listing) = list_folder_while(parent, &mut keep_reading) else { return Ok(()); };

    let extension_matches = sibling_extension_matcher(target_path);
    let mut media_files: Vec<std::path::PathBuf> =
        listing
            .entries
            .iter()
            .filter(|e| {
                e.is_file
                    && e.extension_lower
                        .as_deref()
                        .is_some_and(extension_matches)
            })
            .map(|e| e.path.clone())
            .collect();

    // Sort files using natural alphabetical order (Natural Sort)
    media_files.sort_by(|a, b| {
        let name_a = a
            .file_name()
            .unwrap_or_default()
            .to_string_lossy();
        let name_b = b
            .file_name()
            .unwrap_or_default()
            .to_string_lossy();
        natural_cmp(&name_a, &name_b)
    });

    if media_files.len() > 1 {
        // Case-insensitive comparison of the target filename for reliable Windows behavior
        let target_filename = target_path
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();

        let target_idx =
            media_files.iter().position(|p| {
                let p_name = p
                    .file_name()
                    .map(|n| {
                        n.to_string_lossy().to_lowercase()
                    })
                    .unwrap_or_default();
                !target_filename.is_empty()
                    && p_name == target_filename
            });

        if let Some(idx) = target_idx {
            {
                let _transition = super::dir_scan::lock_open_transition()?;
                if current_open_generation() != generation {
                    return Ok(());
                }
                let _ = mpv.command("playlist-clear");
            }
            let mut append_failures = 0u32;
            // Files coming BEFORE the current one alphabetically are appended and moved to the start
            // of the playlist, shifting the current file to its proper alphabetical index.
            // Generation check on each iteration: a stale task must stop immediately,
            // otherwise its appends would pollute the playlist of a newly opened file.
            for (k, f) in
                media_files[..idx].iter().enumerate()
            {
                let _transition = super::dir_scan::lock_open_transition()?;
                if current_open_generation() != generation {
                    return Ok(());
                }
                let safe_f = escape_mpv_path(
                    &f.to_string_lossy(),
                );
                if mpv.command(&format!(
                    "loadfile \"{}\" append",
                    safe_f
                )).is_err() {
                    append_failures += 1;
                    continue;
                }
                let last_idx = k + 1;
                if mpv.command(&format!(
                    "playlist-move {} {}",
                    last_idx, k
                )).is_err() {
                    append_failures += 1;
                }
            }
            // Stale background task (a newer file was opened) stops here.
            if current_open_generation() != generation {
                return Ok(());
            }

            // Files coming AFTER the current one alphabetically are appended to the end of the playlist
            for f in &media_files[(idx + 1)..] {
                let _transition = super::dir_scan::lock_open_transition()?;
                if current_open_generation() != generation {
                    return Ok(());
                }
                let safe_f = escape_mpv_path(
                    &f.to_string_lossy(),
                );
                if mpv.command(&format!(
                    "loadfile \"{}\" append",
                    safe_f
                )).is_err() {
                    append_failures += 1;
                }
            }
            if append_failures > 0 {
                crate::logging::log_warn(
                    "playlist",
                    &format!(
                        "folder playlist incomplete: {append_failures} file(s) failed to append in {}",
                        parent.display()
                    ),
                );
            }
        }
    }

    // Notify frontend UI that the playlist has been populated
    if let Some(app) = app {
        use tauri::Emitter;
        let _ = app.emit("playlist-updated", ());
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::sibling_extension_matcher;
    use std::path::Path;

    #[test]
    fn audio_target_selects_audio_siblings_only() {
        let matcher = sibling_extension_matcher(Path::new(r"C:\Music\track01.FLAC"));
        assert!(matcher("mp3"));
        assert!(matcher("flac"));
        assert!(!matcher("mkv"));
    }

    #[test]
    fn video_target_selects_video_siblings_only() {
        let matcher = sibling_extension_matcher(Path::new(r"D:\Anime\episode01.mkv"));
        assert!(matcher("mp4"));
        assert!(matcher("mkv"));
        assert!(!matcher("flac"));
    }
}
