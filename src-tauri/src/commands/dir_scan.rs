//! Single-pass directory listing for the file-open hot path.
//!
//! Previously `open_file` read the parent folder three times in a row: scanning external
//! tracks, building the playlist, and a repeat frontend call. This module
//! performs a single `read_dir` without extra stat syscalls (entry type comes from
//! `DirEntry::file_type()` rather than `is_file()`/`is_dir()`), and consumers
//! filter the resulting in-memory list.
//!
//! Also hosts the file-open generation counter (`OPEN_GENERATION`): background
//! `open_file` tasks check it before playlist-building and `start`-reset phases
//! so a stale task cannot corrupt the state of a newer open.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::SystemTime;

// ─── Open Generations ────────────────────────────────────

/// Monotonic counter for file opens / playlist refreshes.
///
/// Incremented on every `open_file` and manual `reload_folder_playlist`.
/// Navigation (next/prev/play-index) does NOT touch it:
/// background completion of the initial open's playlist remains desired,
/// while resetting `start` is guarded separately (see `open_file_internal`).
static OPEN_GENERATION: AtomicU64 = AtomicU64::new(0);
static OPEN_TRANSITION: Mutex<()> = Mutex::new(());

/// Lock before validating a generation and mutating mpv, or replacing the file.
/// Never hold this lock while waiting for a background I/O allowance.
pub fn lock_open_transition() -> Result<MutexGuard<'static, ()>, String> {
    OPEN_TRANSITION.lock().map_err(|e| e.to_string())
}

/// Records a new generation and returns its number.
pub fn next_open_generation() -> u64 {
    OPEN_GENERATION.fetch_add(1, Ordering::SeqCst) + 1
}

/// Current generation number without mutating it.
pub fn current_open_generation() -> u64 {
    OPEN_GENERATION.load(Ordering::SeqCst)
}

// ─── Single-Pass Directory Listing ───────────────────────

/// Single directory entry captured in a single `read_dir` pass.
pub struct DirEntryInfo {
    /// Full entry path.
    pub path: PathBuf,
    /// Filename in original case (`to_string_lossy`).
    pub file_name: String,
    /// Lowercase filename for cheap comparisons.
    pub file_name_lower: String,
    /// Lowercase extension (`None` if absent).
    pub extension_lower: Option<String>,
    pub is_file: bool,
    pub is_dir: bool,
}

/// Result of a single-pass directory read.
pub struct FolderListing {
    /// All successfully read entries (files and subdirectories).
    pub entries: Vec<DirEntryInfo>,
}

/// Reads a directory in a single pass without redundant stat syscalls.
///
/// Entry type is obtained from `DirEntry::file_type()` (metadata already cached by OS),
/// rather than `Path::is_file()`/`is_dir()`, each of which is a separate
/// syscall on slow (HDD, network) storage.
/// Check before each OS directory read; incomplete listings are never cached.
pub fn list_folder_while(
    dir: &Path,
    keep_reading: &mut impl FnMut() -> bool,
) -> Option<FolderListing> {
    if !keep_reading() {
        return None;
    }
    let mut entries = Vec::new();
    if let Ok(read_dir) = std::fs::read_dir(dir) {
        let mut read_dir = read_dir;
        loop {
            if !keep_reading() {
                return None;
            }
            let entry = match read_dir.next() {
                Some(Ok(entry)) => entry,
                Some(Err(_)) => continue,
                None => break,
            };
            let path = entry.path();
            let (is_file, is_dir) = match entry.file_type() {
                Ok(ft) => (ft.is_file(), ft.is_dir()),
                Err(_) => (false, false),
            };
            let file_name = entry.file_name().to_string_lossy().into_owned();
            let file_name_lower = file_name.to_lowercase();
            let extension_lower = Path::new(&file_name)
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_lowercase());
            entries.push(DirEntryInfo {
                path,
                file_name,
                file_name_lower,
                extension_lower,
                is_file,
                is_dir,
            });
        }
    }
    Some(FolderListing { entries })
}

/// Directory modification time in a single syscall.
///
/// Used to validate the external tracks cache: as long as mtime hasn't changed,
/// a repeat `read_dir` is unnecessary.
pub fn dir_mtime(dir: &Path) -> Option<SystemTime> {
    std::fs::metadata(dir).and_then(|m| m.modified()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replacing_file_cannot_interleave_with_validated_background_mutation() {
        let guard = lock_open_transition().unwrap();
        let before = current_open_generation();
        let (attempt_tx, attempt_rx) = std::sync::mpsc::channel();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let replacement = std::thread::spawn(move || {
            attempt_tx.send(()).unwrap();
            let _guard = lock_open_transition().unwrap();
            done_tx.send(next_open_generation()).unwrap();
        });
        attempt_rx.recv().unwrap();
        assert!(done_rx.recv_timeout(std::time::Duration::from_millis(20)).is_err());
        assert_eq!(current_open_generation(), before);
        drop(guard);
        assert!(done_rx.recv().unwrap() > before);
        replacement.join().unwrap();
    }
    #[test]
    fn cancelled_directory_scan_never_returns_a_partial_listing() {
        let folder = std::env::temp_dir().join(format!("lmpv-scan-cancel-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        for i in 0..4 {
            std::fs::write(folder.join(format!("{i}.mkv")), []).unwrap();
        }
        let mut checks = 0;
        let cancelled = list_folder_while(&folder, &mut || {
            checks += 1;
            checks < 3
        });
        let complete = list_folder_while(&folder, &mut || true).unwrap();
        std::fs::remove_dir_all(&folder).unwrap();
        assert!(cancelled.is_none());
        assert_eq!(complete.entries.len(), 4);
    }
}
