//! Safe executable icon updating for `l-mpv.exe` in Windows Explorer.
//!
//! Updates PE resources `RT_ICON` (#1..#6) and `RT_GROUP_ICON` (#32512)
//! inside `l-mpv.exe` on disk and notifies Windows Explorer (`SHChangeNotify`).
//! If the OS or antivirus blocks renaming the running `l-mpv.exe`,
//! the patched copy is saved as a deferred `.pending.exe` and atomically
//! applied right after the process exits on player close.

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::super::presets::{
        build_grp_icon_dir, render_icon_frames_png, WIN32_ICON_LANG_ID, WIN32_MAIN_GROUP_ICON_ID,
    };
    use std::ffi::c_void;
    use std::fs;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Mutex, OnceLock};
    use std::time::UNIX_EPOCH;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{BOOL, HANDLE};
    use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING};
    use windows::Win32::System::LibraryLoader::{
        BeginUpdateResourceW, EndUpdateResourceW, UpdateResourceW,
    };
    use windows::Win32::UI::Shell::{
        SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNE_UPDATEDIR, SHCNE_UPDATEITEM, SHCNF_FLUSH,
        SHCNF_FLUSHNOWAIT, SHCNF_IDLIST, SHCNF_PATHW,
    };

    const RT_ICON_ID: usize = 3;
    const RT_GROUP_ICON_ID: usize = 14;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    static EXE_ICON_REQUEST_GEN: AtomicU64 = AtomicU64::new(0);
    static EXE_DETACHED_FROM_DISK: AtomicBool = AtomicBool::new(false);
    static EXIT_APPLY_DISPATCHED: AtomicBool = AtomicBool::new(false);
    static EXE_PATCH_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

    fn to_wide_path(path: &Path) -> Vec<u16> {
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn is_dev_target_exe(exe_path: &Path) -> bool {
        let lower = exe_path.to_string_lossy().to_ascii_lowercase();
        lower.contains("\\target\\debug\\") || lower.contains("/target/debug/")
    }

    fn move_file_replace(src: &Path, dst: &Path) -> Result<(), String> {
        let src_w = to_wide_path(src);
        let dst_w = to_wide_path(dst);
        unsafe {
            MoveFileExW(
                PCWSTR(src_w.as_ptr()),
                PCWSTR(dst_w.as_ptr()),
                MOVEFILE_REPLACE_EXISTING,
            )
        }
        .map_err(|e| format!("{e}"))
    }

    /// Returns the working directory for temporary exe icon files (`data/cache` or exe folder).
    fn resolve_staging_dir(exe_path: &Path) -> Result<PathBuf, String> {
        let parent = exe_path
            .parent()
            .ok_or_else(|| "Не удалось определить родительскую папку exe".to_string())?;
        let cache_dir = parent.join("data").join("cache");
        if fs::create_dir_all(&cache_dir).is_ok() {
            Ok(cache_dir)
        } else {
            Ok(parent.to_path_buf())
        }
    }

    fn exe_file_name(exe_path: &Path) -> Result<String, String> {
        exe_path
            .file_name()
            .and_then(|n| n.to_str())
            .map(ToOwned::to_owned)
            .ok_or_else(|| "Некорректное имя exe-файла".to_string())
    }

    fn pending_paths(staging_dir: &Path, file_name: &str) -> (PathBuf, PathBuf, PathBuf) {
        (
            staging_dir.join(format!("{file_name}.icon.pending.exe")),
            staging_dir.join(format!("{file_name}.icon.pending.variant")),
            staging_dir.join(format!("{file_name}.icon.applied")),
        )
    }

    /// Computes the fingerprint of the current file on disk (`<variant>|<size>|<mtime>`).
    fn build_applied_state_value(exe_path: &Path, variant_id: &str) -> Option<String> {
        let meta = fs::metadata(exe_path).ok()?;
        let secs = meta
            .modified()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_secs();
        Some(format!("{variant_id}|{}|{secs}", meta.len()))
    }

    fn write_applied_state(state_file: &Path, exe_path: &Path, variant_id: &str) {
        if let Some(value) = build_applied_state_value(exe_path, variant_id) {
            let _ = fs::write(state_file, value);
        }
    }

    /// Notifies Windows Shell and Explorer about file and directory icon updates.
    fn notify_explorer_exe_icon_changed(exe_path: &Path) {
        let wide_exe = to_wide_path(exe_path);
        unsafe {
            SHChangeNotify(
                SHCNE_UPDATEITEM,
                SHCNF_PATHW | SHCNF_FLUSH,
                Some(wide_exe.as_ptr() as *const c_void),
                None,
            );
            if let Some(parent) = exe_path.parent() {
                let wide_dir = to_wide_path(parent);
                SHChangeNotify(
                    SHCNE_UPDATEDIR,
                    SHCNF_PATHW | SHCNF_FLUSHNOWAIT,
                    Some(wide_dir.as_ptr() as *const c_void),
                    None,
                );
            }
            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST | SHCNF_FLUSHNOWAIT, None, None);
        }
    }

    /// Writes 6 frames and the `#32512` header into an open PE resource handle.
    fn write_icon_resources(
        handle: HANDLE,
        frames: &[super::super::presets::EncodedIconFrame],
        grp_dir: &[u8],
    ) -> Result<(), String> {
        for frame in frames {
            unsafe {
                UpdateResourceW(
                    handle,
                    PCWSTR(RT_ICON_ID as *const u16),
                    PCWSTR(frame.resource_id as usize as *const u16),
                    WIN32_ICON_LANG_ID,
                    Some(frame.png_bytes.as_ptr() as *const c_void),
                    frame.png_bytes.len() as u32,
                )
            }
            .map_err(|e| format!("Ошибка UpdateResourceW RT_ICON #{}: {e}", frame.resource_id))?;
        }

        unsafe {
            UpdateResourceW(
                handle,
                PCWSTR(RT_GROUP_ICON_ID as *const u16),
                PCWSTR(WIN32_MAIN_GROUP_ICON_ID as usize as *const u16),
                WIN32_ICON_LANG_ID,
                Some(grp_dir.as_ptr() as *const c_void),
                grp_dir.len() as u32,
            )
        }
        .map_err(|e| format!("Ошибка UpdateResourceW RT_GROUP_ICON #32512: {e}"))
    }

    /// Applies 6 PNG frames and the `#32512` header to the specified `.exe` file via Win32 API.
    pub fn patch_pe_icon_resources(target_exe: &Path, variant_id: &str) -> Result<(), String> {
        let frames = render_icon_frames_png(variant_id)?;
        let grp_dir = build_grp_icon_dir(&frames);
        let wide_target = to_wide_path(target_exe);

        let handle = unsafe { BeginUpdateResourceW(PCWSTR(wide_target.as_ptr()), BOOL(0)) }
            .map_err(|e| format!("BeginUpdateResourceW не выполнен: {e}"))?;

        if let Err(err) = write_icon_resources(handle, &frames, &grp_dir) {
            let _ = unsafe { EndUpdateResourceW(handle, BOOL(1)) };
            return Err(err);
        }

        unsafe { EndUpdateResourceW(handle, BOOL(0)) }
            .map_err(|e| format!("EndUpdateResourceW не выполнен: {e}"))
    }

    /// Attempts to free `exe_path` by renaming the running image into cache or alongside it.
    fn try_detach_running_exe(
        exe_path: &Path,
        parent: &Path,
        staging_dir: &Path,
        file_name: &str,
        pid: u32,
    ) -> Result<PathBuf, String> {
        let candidates = [
            staging_dir.join(format!("{file_name}.icon.{pid}.old")),
            parent.join(format!("{file_name}.icon.{pid}.old")),
        ];
        let mut last_err = String::new();

        for candidate in candidates {
            for attempt in 0..2 {
                if candidate.exists() {
                    let _ = fs::remove_file(&candidate);
                }
                match move_file_replace(exe_path, &candidate) {
                    Ok(()) => return Ok(candidate),
                    Err(err) => {
                        last_err = err;
                        if attempt == 0 {
                            std::thread::sleep(std::time::Duration::from_millis(120));
                        }
                    }
                }
            }
        }

        Err(last_err)
    }

    /// Atomically replaces the `l-mpv.exe` icon on disk or prepares a deferred swap on exit.
    fn apply_exe_icon_blocking(exe_path: &Path, variant_id: &str) -> Result<(), String> {
        if !exe_path.is_file() {
            return Err("Исполняемый файл не найден на диске".to_string());
        }

        let parent = exe_path
            .parent()
            .ok_or_else(|| "Не удалось определить родительскую папку exe".to_string())?;
        let file_name = exe_file_name(exe_path)?;
        let staging_dir = resolve_staging_dir(exe_path)?;
        let (pending_exe, pending_var, state_file) = pending_paths(&staging_dir, &file_name);

        // If the running process was already moved to .old in this session, update exe in place
        if EXE_DETACHED_FROM_DISK.load(Ordering::SeqCst)
            && patch_pe_icon_resources(exe_path, variant_id).is_ok()
        {
            let _ = fs::remove_file(&pending_exe);
            let _ = fs::remove_file(&pending_var);
            write_applied_state(&state_file, exe_path, variant_id);
            notify_explorer_exe_icon_changed(exe_path);
            return Ok(());
        }

        let pid = std::process::id();
        let tmp_path = staging_dir.join(format!("{file_name}.icon.{pid}.tmp"));
        if tmp_path.exists() {
            let _ = fs::remove_file(&tmp_path);
        }

        fs::copy(exe_path, &tmp_path)
            .map_err(|e| format!("Нет прав на обновление exe рядом с плеером: {e}"))?;

        if let Err(err) = patch_pe_icon_resources(&tmp_path, variant_id) {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }

        match try_detach_running_exe(exe_path, parent, &staging_dir, &file_name, pid) {
            Ok(old_path) => {
                if let Err(err) = move_file_replace(&tmp_path, exe_path) {
                    let _ = move_file_replace(&old_path, exe_path);
                    let _ = fs::remove_file(&tmp_path);
                    return Err(format!("Не удалось подменить обновлённый exe: {err}"));
                }
                EXE_DETACHED_FROM_DISK.store(true, Ordering::SeqCst);
                let _ = fs::remove_file(&pending_exe);
                let _ = fs::remove_file(&pending_var);
                write_applied_state(&state_file, exe_path, variant_id);
                notify_explorer_exe_icon_changed(exe_path);
                Ok(())
            }
            Err(detach_err) => {
                // File is held by the system while the process is active: save a ready copy
                // for automatic replacement right after the player closes.
                let _ = fs::remove_file(&pending_exe);
                if move_file_replace(&tmp_path, &pending_exe).is_ok() {
                    let _ = fs::write(&pending_var, variant_id);
                    crate::logging::log_info(
                        "app-icon-exe",
                        &format!(
                            "Executable icon ({variant_id}) staged for replacement when the player exits: {detach_err}"
                        ),
                    );
                    Ok(())
                } else {
                    let _ = fs::remove_file(&tmp_path);
                    Err(format!("Не удалось подготовить отложенное обновление exe: {detach_err}"))
                }
            }
        }
    }

    /// Schedules an asynchronous icon update for `l-mpv.exe` on disk, dropping stale clicks.
    pub fn schedule_exe_icon_update(variant_id: &'static str) {
        let Ok(exe_path) = std::env::current_exe() else {
            return;
        };
        if is_dev_target_exe(&exe_path) {
            return;
        }

        let gen = EXE_ICON_REQUEST_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        let path_owned: PathBuf = exe_path;

        std::thread::Builder::new()
            .name("lmpv-exe-icon".to_string())
            .spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(160));
                if EXE_ICON_REQUEST_GEN.load(Ordering::SeqCst) != gen {
                    return;
                }

                let lock = EXE_PATCH_LOCK.get_or_init(|| Mutex::new(()));
                let Ok(_guard) = lock.lock() else {
                    return;
                };

                if EXE_ICON_REQUEST_GEN.load(Ordering::SeqCst) != gen {
                    return;
                }

                if let Err(err) = apply_exe_icon_blocking(&path_owned, variant_id) {
                    crate::logging::log_warn(
                        "app-icon-exe",
                        &format!("Failed to update the executable icon: {err}"),
                    );
                }
            })
            .ok();
    }

    /// Checks the exe state marker at startup and syncs the file icon on mismatch.
    pub fn ensure_exe_icon_matches_saved(variant_id: &'static str) {
        let Ok(exe_path) = std::env::current_exe() else {
            return;
        };
        if is_dev_target_exe(&exe_path) {
            return;
        }
        let Ok(file_name) = exe_file_name(&exe_path) else {
            return;
        };
        let Ok(staging_dir) = resolve_staging_dir(&exe_path) else {
            return;
        };
        let (pending_exe, pending_var, state_file) = pending_paths(&staging_dir, &file_name);

        let expected = build_applied_state_value(&exe_path, variant_id);
        let stored = fs::read_to_string(&state_file).ok();
        let has_matching_pending = pending_exe.is_file()
            && fs::read_to_string(&pending_var).ok().as_deref() == Some(variant_id);

        if expected.is_some() && stored == expected && !pending_exe.is_file() {
            return;
        }
        if has_matching_pending {
            return;
        }

        schedule_exe_icon_update(variant_id);
    }

    /// If `.exe` could not be replaced on the fly while the player was running, launches a hidden
    /// helper script that finishes replacing the file right after the process exits.
    pub fn apply_pending_exe_icon_on_exit() {
        if EXIT_APPLY_DISPATCHED.swap(true, Ordering::SeqCst) {
            return;
        }
        let Ok(exe_path) = std::env::current_exe() else {
            return;
        };
        if is_dev_target_exe(&exe_path) {
            return;
        }
        let Ok(file_name) = exe_file_name(&exe_path) else {
            return;
        };
        let Ok(staging_dir) = resolve_staging_dir(&exe_path) else {
            return;
        };
        let (pending_exe, pending_var, state_file) = pending_paths(&staging_dir, &file_name);
        if !pending_exe.is_file() {
            return;
        }

        let variant = fs::read_to_string(&pending_var).unwrap_or_else(|_| "aqua".to_string());
        let script_path = staging_dir.join(format!("{file_name}.icon.apply.ps1"));
        let script_body = r#"param(
  [int]$ParentPid,
  [string]$TargetExe,
  [string]$PendingExe,
  [string]$PendingVar,
  [string]$StateFile,
  [string]$VariantId
)
$ErrorActionPreference = 'SilentlyContinue'
Wait-Process -Id $ParentPid -Timeout 15
for ($i = 0; $i -lt 20; $i++) {
  try {
    if (Test-Path -LiteralPath $PendingExe) {
      [System.IO.File]::Copy($PendingExe, $TargetExe, $true)
      Remove-Item -LiteralPath $PendingExe -Force
      Remove-Item -LiteralPath $PendingVar -Force
      $item = Get-Item -LiteralPath $TargetExe
      $mtime = ([DateTimeOffset]$item.LastWriteTimeUtc).ToUnixTimeSeconds()
      [System.IO.File]::WriteAllText($StateFile, "$VariantId|$($item.Length)|$mtime")
      Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class LmpvShellNotify {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);
}
"@
      $pExe = [System.Runtime.InteropServices.Marshal]::StringToHGlobalUni($TargetExe)
      $pDir = [System.Runtime.InteropServices.Marshal]::StringToHGlobalUni((Split-Path -Parent $TargetExe))
      [LmpvShellNotify]::SHChangeNotify(0x00002000, 0x1005, $pExe, [IntPtr]::Zero)
      [LmpvShellNotify]::SHChangeNotify(0x00001000, 0x1005, $pDir, [IntPtr]::Zero)
      [LmpvShellNotify]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)
      [System.Runtime.InteropServices.Marshal]::FreeHGlobal($pExe)
      [System.Runtime.InteropServices.Marshal]::FreeHGlobal($pDir)
      break
    }
  } catch {
    Start-Sleep -Milliseconds 150
  }
}
Remove-Item -LiteralPath $PSCommandPath -Force
"#;

        if fs::write(&script_path, script_body).is_err() {
            return;
        }

        let pid_str = std::process::id().to_string();
        let _ = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"])
            .arg(&script_path)
            .arg("-ParentPid")
            .arg(&pid_str)
            .arg("-TargetExe")
            .arg(&exe_path)
            .arg("-PendingExe")
            .arg(&pending_exe)
            .arg("-PendingVar")
            .arg(&pending_var)
            .arg("-StateFile")
            .arg(&state_file)
            .arg("-VariantId")
            .arg(variant.trim())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
    }

    /// Removes leftover temporary files `*.icon.*.tmp`, `*.icon.*.old`, and `*.icon.apply.ps1` from previous runs.
    pub fn cleanup_stale_exe_icon_backups() {
        let Ok(exe_path) = std::env::current_exe() else {
            return;
        };
        let Some(parent) = exe_path.parent() else {
            return;
        };
        let Some(file_name) = exe_path.file_name().and_then(|n| n.to_str()) else {
            return;
        };

        let prefix = format!("{file_name}.icon.");
        for dir in [parent.to_path_buf(), parent.join("data").join("cache")] {
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name_str = name.to_string_lossy();
                if name_str.starts_with(&prefix)
                    && (name_str.ends_with(".tmp")
                        || name_str.ends_with(".old")
                        || name_str.ends_with(".apply.ps1"))
                {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod windows_impl {
    pub fn schedule_exe_icon_update(_variant_id: &'static str) {}
    pub fn ensure_exe_icon_matches_saved(_variant_id: &'static str) {}
    pub fn apply_pending_exe_icon_on_exit() {}
    pub fn cleanup_stale_exe_icon_backups() {}
}

pub use windows_impl::{
    apply_pending_exe_icon_on_exit, cleanup_stale_exe_icon_backups, ensure_exe_icon_matches_saved,
    schedule_exe_icon_update,
};

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::windows_impl::patch_pe_icon_resources;
    use std::fs;

    #[test]
    fn patches_portable_exe_copy_without_corruption() {
        let src_exe = std::path::Path::new("Portable-L-MPV/l-mpv.exe");
        let target_exe = if src_exe.is_file() {
            src_exe.to_path_buf()
        } else {
            let parent_src = std::path::Path::new("../Portable-L-MPV/l-mpv.exe");
            if !parent_src.is_file() {
                return;
            }
            parent_src.to_path_buf()
        };

        let temp_copy = std::env::temp_dir().join("lmpv_test_icon_patch.exe");
        fs::copy(&target_exe, &temp_copy).expect("Test executable should copy successfully");

        let res = patch_pe_icon_resources(&temp_copy, "sunset");
        let patched_size = fs::metadata(&temp_copy).map(|m| m.len()).unwrap_or(0);
        let _ = fs::remove_file(&temp_copy);

        assert!(res.is_ok(), "патч ресурсов PE должен завершиться без ошибок: {res:?}");
        assert!(patched_size > 1_000_000, "размер exe должен оставаться валидным");
    }
}
