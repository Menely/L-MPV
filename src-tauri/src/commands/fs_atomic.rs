//! Atomic file writes and portable path resolution.

use std::io::Write;
use std::path::Path;

// ─── Portable Path Utilities ──────────────────────────────

static APP_DIR_CACHE: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

/// Returns the absolute path to the base portable application directory (next to the executable).
pub fn get_app_dir() -> Result<std::path::PathBuf, String> {
    if let Some(cached) = APP_DIR_CACHE.get() {
        return Ok(cached.clone());
    }
    let resolved = std::env::current_exe()
        .map_err(|e| {
            format!(
                "Не удалось определить путь \
                 к исполняемому файлу: {e}"
            )
        })?
        .parent()
        .map(|p| p.to_path_buf())
        .ok_or_else(|| {
            "Не удалось определить директорию \
             исполняемого файла"
                .to_string()
        })?;
    let _ = APP_DIR_CACHE.set(resolved.clone());
    Ok(resolved)
}

/// Returns the absolute path to the portable config/ directory next to the executable.
pub fn get_config_dir() -> Result<std::path::PathBuf, String> {
    let dir = get_app_dir()?.join("config");
    if !dir.exists() {
        let _ = std::fs::create_dir_all(&dir);
    }
    Ok(dir)
}

/// Returns the absolute path to the portable data/ directory next to the executable.
pub fn get_data_dir() -> Result<std::path::PathBuf, String> {
    let dir = get_app_dir()?.join("data");
    if !dir.exists() {
        let _ = std::fs::create_dir_all(&dir);
    }
    Ok(dir)
}


/// Limits the number of backup copies per file to `limit`.
fn prune_backups(backups_dir: &Path, file_name: &str, limit: usize) {
    if let Ok(entries) = std::fs::read_dir(backups_dir) {
        let prefix = format!("{}.", file_name);
        let mut matching: Vec<std::path::PathBuf> = entries
            .flatten()
            .filter_map(|e| {
                let p = e.path();
                if p.is_file() {
                    let name = p.file_name()?.to_str()?;
                    if name.starts_with(&prefix) && name.ends_with(".bak") {
                        return Some(p);
                    }
                }
                None
            })
            .collect();
        if matching.len() > limit {
            matching.sort_by_key(|p| {
                p.metadata()
                    .and_then(|m| m.modified())
                    .unwrap_or(std::time::SystemTime::UNIX_EPOCH)
            });
            for old in matching.iter().take(matching.len() - limit) {
                let _ = std::fs::remove_file(old);
            }
        }
    }
}

/// Cleans up stale atomic-write temporary files (.tmp) in the given directory.
pub fn clean_stale_temp_files(dir: &Path) {
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    if name.starts_with('.') && name.ends_with(".tmp") {
                        // Maintenance may run alongside active writes/other windows.
                        // Only remove old crash leftovers, never a fresh atomic temp.
                        let stale = entry.metadata().and_then(|m| m.modified()).ok()
                            .and_then(|time| time.elapsed().ok())
                            .is_some_and(|age| age >= std::time::Duration::from_secs(24 * 60 * 60));
                        if stale { let _ = std::fs::remove_file(path); }
                    }
                }
            }
        }
    }
}

/// Atomic file replacement via Windows API (`MoveFileExW`) or `rename`.
pub fn replace_file_atomic(temp_path: &Path, target_path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{
            MoveFileExW, MOVEFILE_REPLACE_EXISTING,
            MOVEFILE_WRITE_THROUGH,
        };

        let temp_wide = temp_path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<_>>();
        let target_wide = target_path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<_>>();
        let mut last_err = None;
        for attempt in 0..3 {
            let res = unsafe {
                MoveFileExW(
                    PCWSTR(temp_wide.as_ptr()),
                    PCWSTR(target_wide.as_ptr()),
                    MOVEFILE_REPLACE_EXISTING
                        | MOVEFILE_WRITE_THROUGH,
                )
            };
            if res.is_ok() {
                return Ok(());
            }
            last_err = Some(res);
            if attempt < 2 {
                std::thread::sleep(std::time::Duration::from_millis(15));
            }
        }
        last_err
            .unwrap_or(Ok(()))
            .map_err(|error| {
                format!(
                    "Не удалось атомарно заменить файл {}: {}",
                    target_path.display(),
                    error
                )
            })
    }
    #[cfg(not(windows))]
    {
        std::fs::rename(temp_path, target_path)
            .map_err(|error| error.to_string())
    }
}

static ATOMIC_TEMP_COUNTER: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);

/// Atomically writes data to a file by first writing to a temp file
/// in the same directory and atomically replacing (`MoveFileExW` on Windows / `rename` on Unix).
///
/// Prevents JSON corruption and damage to user settings and preset files
/// on power loss or process crash.
///
/// If `create_backup` is true and the target file exists, creates a backup
/// in `config/backups/<filename>.<timestamp>.bak` (retaining up to 10 recent copies).
pub fn write_atomic(target_path: &Path, data: &[u8], create_backup: bool) -> Result<(), String> {
    let parent = target_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));

    std::fs::create_dir_all(parent)
        .map_err(|e| format!("Не удалось создать каталог {}: {}", parent.display(), e))?;

    // Create backup before overwriting
    if create_backup && target_path.exists() {
        if let Ok(app_dir) = get_app_dir() {
            let backups_dir = app_dir.join("config").join("backups");
            if std::fs::create_dir_all(&backups_dir).is_ok() {
                let file_name = target_path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("file");
                let timestamp = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0);
                let backup_path = backups_dir.join(format!("{}.{}.bak", file_name, timestamp));
                let _ = std::fs::copy(target_path, backup_path);

                // Cap backups at 10 per filename
                prune_backups(&backups_dir, file_name, 10);
            }
        }
    }

    let file_stem = target_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("tmp");
    let counter = ATOMIC_TEMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let temp_path = parent.join(format!(".{}.{}.{}.tmp", file_stem, std::process::id(), counter));

    let write_res = (|| {
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .open(&temp_path)
            .map_err(|e| format!("Не удалось открыть временный файл {}: {}", temp_path.display(), e))?;
        file.write_all(data)
            .map_err(|e| format!("Ошибка записи во временный файл {}: {}", temp_path.display(), e))?;
        file.sync_all()
            .map_err(|e| format!("Ошибка синхронизации временного файла {}: {}", temp_path.display(), e))?;
        // Close the file handle before calling MoveFileExW
        // to avoid Windows file sharing violations.
        drop(file);
        replace_file_atomic(&temp_path, target_path)
    })();

    if write_res.is_err() {
        let _ = std::fs::remove_file(&temp_path);
    }

    write_res
}


#[cfg(test)]
mod temp_cleanup_tests {
    use super::*;
    #[test]
    fn deferred_cleanup_preserves_fresh_atomic_writes() {
        let root = std::env::temp_dir().join(format!("lmpv-stale-temp-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let fresh = root.join(".settings.fresh.tmp");
        let old = root.join(".settings.old.tmp");
        std::fs::write(&fresh, "active").unwrap();
        std::fs::write(&old, "abandoned").unwrap();
        let old_time = std::time::SystemTime::now() - std::time::Duration::from_secs(48 * 60 * 60);
        std::fs::File::options().write(true).open(&old).unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(old_time)).unwrap();
        clean_stale_temp_files(&root);
        assert_eq!(std::fs::read_to_string(&fresh).unwrap(), "active");
        assert!(!old.exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}
