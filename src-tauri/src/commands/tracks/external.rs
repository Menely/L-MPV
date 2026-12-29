//! Matching, caching and loading external tracks for the current video.

use super::super::background_io;
use super::super::dir_scan::{
    current_open_generation, dir_mtime, list_folder_while, lock_open_transition,
};
use super::super::types::{
    escape_mpv_path, is_audio_extension, is_subtitle_extension, natural_cmp,
};
use crate::mpv_manager::MpvManager;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;

// ─── Internal Track Detection Algorithms ──────────────────

/// Season and episode identifier for matching videos with external tracks.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
struct EpisodeKey {
    season: Option<u32>,
    episode: u32,
}

/// Extracts season and episode identifier from a filename.
/// Supports patterns: sXXeYY, sXX.eYY, XXxYY, epXX, eXX, and isolated episode numbers.
fn extract_episode_key(name: &str) -> Option<EpisodeKey> {
    let s = name.to_lowercase();
    let bytes = s.as_bytes();
    let len = bytes.len();

    // 1. Pattern sXXeYY / sXX.eYY / sXX_eYY
    let mut i = 0;
    while i < len {
        if bytes[i] == b's' {
            let mut j = i + 1;
            while j < len && bytes[j].is_ascii_digit() {
                j += 1;
            }
            let season_digits = &s[(i + 1)..j];
            if !season_digits.is_empty() && season_digits.len() <= 3 {
                let mut k = j;
                if k < len && matches!(bytes[k], b'.' | b'_' | b'-' | b' ') {
                    k += 1;
                }
                if k < len && bytes[k] == b'e' {
                    let mut m = k + 1;
                    while m < len && bytes[m].is_ascii_digit() {
                        m += 1;
                    }
                    let ep_digits = &s[(k + 1)..m];
                    if !ep_digits.is_empty() && ep_digits.len() <= 4 {
                        let boundary_ok = m == len || !bytes[m].is_ascii_alphabetic();
                        if boundary_ok {
                            if let (Ok(season), Ok(episode)) =
                                (season_digits.parse::<u32>(), ep_digits.parse::<u32>())
                            {
                                return Some(EpisodeKey {
                                    season: Some(season),
                                    episode,
                                });
                            }
                        }
                    }
                }
            }
        }
        i += 1;
    }

    // 2. Pattern XXxYY (e.g., 01x05)
    i = 0;
    while i < len {
        if bytes[i] == b'x' && i > 0 {
            let mut j = i;
            while j > 0 && bytes[j - 1].is_ascii_digit() {
                j -= 1;
            }
            let season_digits = &s[j..i];
            if !season_digits.is_empty() && season_digits.len() <= 2 {
                let mut k = i + 1;
                while k < len && bytes[k].is_ascii_digit() {
                    k += 1;
                }
                let ep_digits = &s[(i + 1)..k];
                if !ep_digits.is_empty() && ep_digits.len() <= 4 {
                    let boundary_left = j == 0 || !bytes[j - 1].is_ascii_alphabetic();
                    let boundary_right = k == len || !bytes[k].is_ascii_alphabetic();
                    if boundary_left && boundary_right {
                        if let (Ok(season), Ok(episode)) =
                            (season_digits.parse::<u32>(), ep_digits.parse::<u32>())
                        {
                            return Some(EpisodeKey {
                                season: Some(season),
                                episode,
                            });
                        }
                    }
                }
            }
        }
        i += 1;
    }

    // 3. Pattern epXX or eXX (e.g., ep05 or e05)
    i = 0;
    while i < len {
        let is_e = bytes[i] == b'e';
        let is_ep = bytes[i] == b'e' && i + 1 < len && bytes[i + 1] == b'p';
        if is_e || is_ep {
            let boundary_left = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            if boundary_left {
                let offset = if is_ep { 2 } else { 1 };
                let mut j = i + offset;
                while j < len && bytes[j].is_ascii_digit() {
                    j += 1;
                }
                let ep_digits = &s[(i + offset)..j];
                if !ep_digits.is_empty() && ep_digits.len() <= 4 {
                    let boundary_right = j == len || !bytes[j].is_ascii_alphabetic();
                    if boundary_right {
                        if let Ok(episode) = ep_digits.parse::<u32>() {
                            return Some(EpisodeKey {
                                season: None,
                                episode,
                            });
                        }
                    }
                }
            }
        }
        i += 1;
    }

    // 4. Pattern of isolated episode number in brackets [05] or spaces " - 05 "
    i = 0;
    while i < len {
        if (bytes[i] == b'[' || (i > 0 && bytes[i - 1] == b'-' && bytes[i] == b' ')) && i + 1 < len
        {
            let start = i + 1;
            let mut j = start;
            while j < len && bytes[j].is_ascii_digit() {
                j += 1;
            }
            let digits = &s[start..j];
            if !digits.is_empty() && digits.len() <= 4 {
                let is_bracket = bytes[i] == b'[' && j < len && bytes[j] == b']';
                let is_dash = bytes[i] == b' '
                    && j < len
                    && (bytes[j] == b' ' || bytes[j] == b'[' || bytes[j] == b'.');
                if is_bracket || is_dash {
                    if let Ok(episode) = digits.parse::<u32>() {
                        return Some(EpisodeKey {
                            season: None,
                            episode,
                        });
                    }
                }
            }
        }
        i += 1;
    }

    None
}

/// Matches a track name against the current video file.
/// Ensures strict episode binding: tracks from other episodes are rejected.
fn is_track_matching_video(video_stem: &str, track_stem: &str) -> bool {
    let v_lower = video_stem.to_lowercase();
    let t_lower = track_stem.to_lowercase();

    // Quick check: exact match or track starts with video name
    if t_lower == v_lower || t_lower.starts_with(&v_lower) {
        return true;
    }

    // Reverse check: video name starts with track name (if video has quality/rip tags appended)
    if v_lower.starts_with(&t_lower) && t_lower.len() >= 4 {
        return true;
    }

    let v_ep = extract_episode_key(&v_lower);
    let t_ep = extract_episode_key(&t_lower);

    match (v_ep, t_ep) {
        (Some(ve), Some(te)) => {
            if let (Some(vs), Some(ts)) = (ve.season, te.season) {
                vs == ts && ve.episode == te.episode
            } else {
                ve.episode == te.episode
            }
        }
        (Some(_), None) => {
            t_lower.contains(&v_lower) || (v_lower.contains(&t_lower) && t_lower.len() >= 4)
        }
        (None, Some(_)) => false,
        (None, None) => {
            t_lower.contains(&v_lower) || (v_lower.contains(&t_lower) && t_lower.len() >= 4)
        }
    }
}

// ─── External Track Scan Cache ──────────────────────────

/// Scan result for a specific video, checking mtime of parent and direct subdirectories.
///
/// Lists are already filtered by video name; a sibling episode cannot reuse
/// this cache. Dependency checks run without holding the cache mutex.
#[derive(Clone)]
struct ExternalScanCache {
    video_path: PathBuf,
    dir: PathBuf,
    subdir_mtimes: Vec<(PathBuf, Option<SystemTime>)>,
    mtime: Option<SystemTime>,
    audio: Vec<PathBuf>,
    subtitles: Vec<PathBuf>,
}

static EXTERNAL_SCAN_CACHE: OnceLock<Mutex<Option<ExternalScanCache>>> = OnceLock::new();

/// Global serialization of the external track addition phase.
///
/// Background `open_file` task and `load_external_tracks_for_file` from
/// frontend can run in parallel for the same file. Without a mutex, both
/// sides would see an empty `track-list` and add duplicates.
/// Directory scanning does not hold the mutex (read-only).
static EXTERNAL_LOAD_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

/// Forces reset of the external track scan cache (e.g., when enabling auto-load on the fly).
pub fn invalidate_external_scan_cache() {
    if let Some(lock) = EXTERNAL_SCAN_CACHE.get() {
        if let Ok(mut slot) = lock.lock() {
            *slot = None;
        }
    }
}

/// Only the loaded target may receive tracks, including post-load aid/sid restoration.
fn task_still_current(
    mpv: &MpvManager,
    video_path: &Path,
    _prev_path: &str,
    generation: Option<u64>,
) -> bool {
    if generation.is_some_and(|g| current_open_generation() != g) {
        return false;
    }
    let current = mpv.get_property_string("path").unwrap_or_default();
    !current.is_empty() && background_io::same_path(&current, &video_path.to_string_lossy())
}

/// External track scan with parent-directory mtime cache.
///
/// Cache miss — full scan; hit — clone of two vectors without a single
/// disk access other than one `metadata()` call to check mtime.
fn cached_scan_external_tracks(
    video_path: &Path,
    keep_reading: &mut impl FnMut() -> bool,
) -> Option<(Vec<PathBuf>, Vec<PathBuf>)> {
    let parent = match video_path.parent() {
        Some(p) => p.to_path_buf(),
        None => return Some((Vec::new(), Vec::new())),
    };
    let mtime = dir_mtime(&parent);
    let cache_lock = EXTERNAL_SCAN_CACHE.get_or_init(|| Mutex::new(None));
    let cached = cache_lock.lock().ok().and_then(|slot| {
        slot.as_ref()
            .filter(|cache| {
                cache.video_path == video_path && cache.dir == parent && cache.mtime == mtime
            })
            .cloned()
    });
    if let Some(cache) = cached {
        let mut fresh = true;
        for (subdir, modified) in &cache.subdir_mtimes {
            if !keep_reading() {
                return None;
            }
            if dir_mtime(subdir) != *modified {
                fresh = false;
                break;
            }
        }
        if fresh {
            return Some((cache.audio, cache.subtitles));
        }
    }
    let (audio, subtitles, subdir_mtimes) = scan_external_tracks(video_path, keep_reading)?;
    if let Ok(mut slot) = cache_lock.lock() {
        *slot = Some(ExternalScanCache {
            video_path: video_path.to_path_buf(),
            subdir_mtimes,
            dir: parent,
            mtime,
            audio: audio.clone(),
            subtitles: subtitles.clone(),
        });
    }
    Some((audio, subtitles))
}

type ExternalTrackScan = (
    Vec<PathBuf>,
    Vec<PathBuf>,
    Vec<(PathBuf, Option<SystemTime>)>,
);

fn scan_external_tracks(
    video_path: &std::path::Path,
    keep_reading: &mut impl FnMut() -> bool,
) -> Option<ExternalTrackScan> {
    let mut audio_files = Vec::new();
    let mut subtitle_files = Vec::new();
    let mut subdir_mtimes = Vec::new();

    let parent = match video_path.parent() {
        Some(p) => p,
        None => return Some((audio_files, subtitle_files, subdir_mtimes)),
    };

    // Lowercase video filename: same directory => matching
    // names uniquely identify the file without canonicalize on write.
    let video_file_lower = video_path
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let video_stem = match video_path.file_stem().and_then(|s| s.to_str()) {
        Some(s) => s,
        None => return Some((audio_files, subtitle_files, subdir_mtimes)),
    };

    // Single pass over directory instead of per-file stat syscalls.
    let listing = list_folder_while(parent, keep_reading)?;
    let mut direct_subdirs = Vec::new();

    // 1. Level 0: directory alongside the video file
    for entry in listing.entries.iter().filter(|e| e.is_file) {
        if !video_file_lower.is_empty() && entry.file_name_lower == video_file_lower {
            continue;
        }

        if let Some(ext) = entry.extension_lower.as_deref() {
            let track_stem = Path::new(&entry.file_name)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            if is_track_matching_video(video_stem, track_stem) {
                if is_audio_extension(ext) {
                    audio_files.push(entry.path.clone());
                } else if is_subtitle_extension(ext) {
                    subtitle_files.push(entry.path.clone());
                }
            }
        }
    }
    for entry in listing.entries.iter().filter(|e| e.is_dir) {
        direct_subdirs.push(entry.path.clone());
    }

    // 2. Level 1: direct subdirectories (e.g., Subs, Audio, Subtitles, etc.), no deeper recursion
    for subdir in direct_subdirs {
        if !keep_reading() {
            return None;
        }
        subdir_mtimes.push((subdir.clone(), dir_mtime(&subdir)));
        for entry in list_folder_while(&subdir, keep_reading)?
            .entries
            .iter()
            .filter(|e| e.is_file)
        {
            if let Some(ext) = entry.extension_lower.as_deref() {
                let track_stem = Path::new(&entry.file_name)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("");
                if is_track_matching_video(video_stem, track_stem) {
                    if is_audio_extension(ext) {
                        audio_files.push(entry.path.clone());
                    } else if is_subtitle_extension(ext) {
                        subtitle_files.push(entry.path.clone());
                    }
                }
            }
        }
    }

    // Sort using natural order (Natural Sort)
    audio_files.sort_by(|a, b| {
        let na = a.file_name().unwrap_or_default().to_string_lossy();
        let nb = b.file_name().unwrap_or_default().to_string_lossy();
        natural_cmp(&na, &nb)
    });
    subtitle_files.sort_by(|a, b| {
        let na = a.file_name().unwrap_or_default().to_string_lossy();
        let nb = b.file_name().unwrap_or_default().to_string_lossy();
        natural_cmp(&na, &nb)
    });

    Some((audio_files, subtitle_files, subdir_mtimes))
}

/// Internal auto-load helper for external audio and subtitle tracks.
///
/// Accepts a ready `&MpvManager` (rather than full `PlayerState`) so it can be called
/// from the background file-open thread. Flags are read once by the caller;
/// directory scan comes from the mtime cache (`cached_scan_external_tracks`).
/// `generation` + `prev_path` guard against mixing tracks into the wrong file
/// (see `task_still_current`); addition phase is serialized by a global
/// mutex against duplicates on parallel calls.
pub fn load_external_tracks_internal(
    mpv: &Arc<MpvManager>,
    video_path: &std::path::Path,
    auto_select_audio: bool,
    generation: Option<u64>,
    prev_path: &str,
) -> Result<(), String> {
    if !task_still_current(mpv, video_path, prev_path, generation) {
        return Ok(());
    }
    let target = video_path.to_string_lossy();
    let mut scan_gate = generation.map(|g| background_io::ScanGate::new(mpv, &target, "", g));
    let mut keep_reading = || scan_gate.as_mut().is_none_or(|gate| gate.keep_reading());
    let Some((audio_files, subtitle_files)) =
        cached_scan_external_tracks(video_path, &mut keep_reading)
    else {
        return Ok(());
    };

    if audio_files.is_empty() && subtitle_files.is_empty() {
        return Ok(());
    }

    let _guard = EXTERNAL_LOAD_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .ok();
    // Re-check under mutex: while waiting in queue,
    // the file may have already been switched.
    if !task_still_current(mpv, video_path, prev_path, generation) {
        return Ok(());
    }

    // Remember currently active audio and subtitle tracks before adding external files
    let original_aid = mpv.get_property_string("aid").unwrap_or_default();
    let original_sid = mpv.get_property_string("sid").unwrap_or_default();

    // Collect already loaded external files to prevent duplicate loading
    let track_count = mpv.get_property_double("track-list/count").unwrap_or(0.0) as i64;
    let mut existing_external_files = HashSet::new();
    for i in 0..track_count {
        if let Ok(ext_fn) = mpv.get_property_string(&format!("track-list/{}/external-filename", i))
        {
            if !ext_fn.is_empty() {
                let norm = ext_fn.replace('\\', "/").to_lowercase();
                existing_external_files.insert(norm);
            }
        }
    }

    let mut newly_added_audio = false;

    // Load discovered external audio tracks
    for audio_path in audio_files {
        if !keep_reading() {
            return Ok(());
        }
        let _transition = lock_open_transition()?;
        if !task_still_current(mpv, video_path, prev_path, generation) {
            return Ok(());
        }
        let path_str = audio_path.to_string_lossy();
        let safe_path = escape_mpv_path(&path_str);
        let norm_path = safe_path.to_lowercase();

        if !existing_external_files.contains(&norm_path) {
            let cmd = format!("audio-add \"{}\" auto", safe_path);
            if let Err(e) = mpv.command(&cmd) {
                eprintln!(
                    "Не удалось подключить внешнюю \
                    аудиодорожку {}: {}",
                    path_str, e
                );
                crate::logging::log_warn(
                    "tracks",
                    &format!("Не удалось подключить внешнюю аудиодорожку {path_str}: {e}"),
                );
            } else {
                existing_external_files.insert(norm_path);
                newly_added_audio = true;
            }
        }
    }

    // When an external audio track is loaded:
    // If auto-select is OFF (default), forcibly restore the original video's audio track.
    // If auto-select is ON, switch to the last external track.
    if newly_added_audio {
        let _transition = lock_open_transition()?;
        if !task_still_current(mpv, video_path, "", generation) {
            return Ok(());
        }
        if !auto_select_audio {
            if !original_aid.is_empty() {
                if let Err(err) = mpv.set_aid_string_synced(&original_aid) {
                    crate::logging::log_warn(
                        "tracks",
                        &format!("Failed to restore original audio track '{original_aid}': {err}"),
                    );
                }
            }
        } else {
            // Switch to the loaded audio track (last added ID in track-list)
            let updated_count = mpv.get_property_double("track-list/count").unwrap_or(0.0) as i64;
            for i in (0..updated_count).rev() {
                let t_type = mpv
                    .get_property_string(&format!("track-list/{}/type", i))
                    .unwrap_or_default();
                if t_type == "audio" {
                    if let Ok(id) = mpv.get_property_double(&format!("track-list/{}/id", i)) {
                        if let Err(err) = mpv.set_audio_track_synced(id as i64) {
                            crate::logging::log_warn(
                                "tracks",
                                &format!(
                                    "Failed to auto-select external audio track id={}: {err}",
                                    id as i64
                                ),
                            );
                        }
                        break;
                    }
                }
            }
        }
    }

    let mut newly_added_sub = false;

    // Load discovered external subtitles with "auto" flag (without forcing activation)
    for sub_path in subtitle_files {
        if !keep_reading() {
            return Ok(());
        }
        let _transition = lock_open_transition()?;
        if !task_still_current(mpv, video_path, prev_path, generation) {
            return Ok(());
        }
        let path_str = sub_path.to_string_lossy();
        let safe_path = escape_mpv_path(&path_str);
        let norm_path = safe_path.to_lowercase();

        if !existing_external_files.contains(&norm_path) {
            let cmd = format!("sub-add \"{}\" auto", safe_path);
            if let Err(e) = mpv.command(&cmd) {
                eprintln!(
                    "Не удалось подключить внешние \
                    субтитры {}: {}",
                    path_str, e
                );
                crate::logging::log_warn(
                    "tracks",
                    &format!("Не удалось подключить внешние субтитры {path_str}: {e}"),
                );
            } else {
                existing_external_files.insert(norm_path);
                newly_added_sub = true;
            }
        }
    }

    // Ensure loading external subtitles does not alter or force-enable subtitles:
    // preserve the original subtitle selection state (including "no").
    if newly_added_sub && !original_sid.is_empty() {
        let _transition = lock_open_transition()?;
        if !task_still_current(mpv, video_path, "", generation) {
            return Ok(());
        }
        let current_sid = mpv.get_property_string("sid").unwrap_or_default();
        if current_sid != original_sid {
            let _ = mpv.set_property_string("sid", &original_sid);
        }
    }

    Ok(())
}

#[cfg(test)]
mod external_cache_tests {
    use super::*;
    #[test]
    fn external_cache_is_scoped_to_video_and_invalidates_on_subfolder_changes() {
        let root = std::env::temp_dir().join(format!("lmpv-track-cache-{}", std::process::id()));
        let subs = root.join("Subs");
        std::fs::create_dir_all(&subs).unwrap();
        for name in [
            "Show.S01E01.mkv",
            "Show.S01E02.mkv",
            "Show.S01E01.aac",
            "Show.S01E02.aac",
        ] {
            std::fs::write(root.join(name), []).unwrap();
        }
        std::fs::write(subs.join("Show.S01E01.srt"), []).unwrap();
        let first = root.join("Show.S01E01.mkv");
        let second = root.join("Show.S01E02.mkv");
        let (audio1, sub1) = cached_scan_external_tracks(&first, &mut || true).unwrap();
        let (audio2, sub2) = cached_scan_external_tracks(&second, &mut || true).unwrap();
        assert_eq!(audio1, vec![root.join("Show.S01E01.aac")]);
        assert_eq!(audio2, vec![root.join("Show.S01E02.aac")]);
        assert_eq!(sub1, vec![subs.join("Show.S01E01.srt")]);
        assert!(sub2.is_empty());
        cached_scan_external_tracks(&first, &mut || true).unwrap();
        let parent_mtime = dir_mtime(&root);
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::remove_file(subs.join("Show.S01E01.srt")).unwrap();
        std::fs::write(subs.join("Show.S01E01.vtt"), []).unwrap();
        assert_eq!(dir_mtime(&root), parent_mtime);
        let (_, subtitles) = cached_scan_external_tracks(&first, &mut || true).unwrap();
        std::fs::remove_dir_all(root).unwrap();
        assert_eq!(subtitles, vec![subs.join("Show.S01E01.vtt")]);
    }
}
