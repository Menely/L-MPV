//! Безопасное обновление иконки исполняемого файла `l-mpv.exe` в Проводнике Windows.
//!
//! Модуль обновляет PE-ресурсы `RT_ICON` (#1..#6) и `RT_GROUP_ICON` (#32512)
//! в исполняемом файле `l-mpv.exe` на диске и оповещает Windows Explorer (`SHChangeNotify`),
//! чтобы выбранная расцветка отображалась не только в панели задач и окнах,
//! но и у самого `.exe`-файла в папке.

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::super::presets::{
        build_grp_icon_dir, render_icon_frames_png, WIN32_ICON_LANG_ID, WIN32_MAIN_GROUP_ICON_ID,
    };
    use std::ffi::c_void;
    use std::fs;
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Mutex, OnceLock};
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{BOOL, HANDLE};
    use windows::Win32::System::LibraryLoader::{
        BeginUpdateResourceW, EndUpdateResourceW, UpdateResourceW,
    };
    use windows::Win32::UI::Shell::{
        SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNE_UPDATEITEM, SHCNF_FLUSHNOWAIT, SHCNF_IDLIST,
        SHCNF_PATHW,
    };

    /// Идентификатор ресурса `RT_ICON` в Win32 PE.
    const RT_ICON_ID: usize = 3;
    /// Идентификатор ресурса `RT_GROUP_ICON` в Win32 PE.
    const RT_GROUP_ICON_ID: usize = 14;

    static EXE_ICON_REQUEST_GEN: AtomicU64 = AtomicU64::new(0);
    static EXE_PATCH_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

    /// Преобразует путь в нуль-терминированную строку UTF-16 для Win32 API.
    fn to_wide_path(path: &Path) -> Vec<u16> {
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    /// Проверяет, запущен ли процесс в режиме разработки Cargo (`target/debug`).
    fn is_dev_target_exe(exe_path: &Path) -> bool {
        let lower = exe_path.to_string_lossy().to_ascii_lowercase();
        lower.contains("\\target\\debug\\") || lower.contains("/target/debug/")
    }

    /// Оповещает Windows Shell и Проводник об обновлении иконки файла и ассоциаций.
    fn notify_explorer_exe_icon_changed(exe_path: &Path) {
        let wide = to_wide_path(exe_path);
        unsafe {
            SHChangeNotify(
                SHCNE_UPDATEITEM,
                SHCNF_PATHW | SHCNF_FLUSHNOWAIT,
                Some(wide.as_ptr() as *const c_void),
                None,
            );
            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
        }
    }

    /// Записывает 6 кадров и заголовок `#32512` в открытый дескриптор ресурсов PE.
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

    /// Применяет 6 PNG-кадров и заголовок `#32512` к указанному файлу `.exe` через Win32 API.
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

    /// Атомарно заменяет иконку текущего `l-mpv.exe` на диске с откатом при любой ошибке.
    fn apply_exe_icon_blocking(exe_path: &Path, variant_id: &str) -> Result<(), String> {
        if !exe_path.is_file() {
            return Err("Исполняемый файл не найден на диске".to_string());
        }

        // Начиная со второго переключения в текущей сессии файл на диске уже
        // не удерживается процессом (процесс перенесён в .icon.<pid>.old),
        // поэтому обновляем ресурсы прямо на месте без создания нового бэкапа.
        if patch_pe_icon_resources(exe_path, variant_id).is_ok() {
            notify_explorer_exe_icon_changed(exe_path);
            return Ok(());
        }

        let parent = exe_path
            .parent()
            .ok_or_else(|| "Не удалось определить родительскую папку exe".to_string())?;
        let file_name = exe_path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| "Некорректное имя exe-файла".to_string())?;

        let pid = std::process::id();
        // Прячем временные файлы в подпапку data/cache (на том же томе для мгновенного rename),
        // чтобы в корневой папке рядом с l-mpv.exe никогда не появлялись .old/.tmp файлы.
        let staging_dir = {
            let cache_dir = parent.join("data").join("cache");
            if fs::create_dir_all(&cache_dir).is_ok() {
                cache_dir
            } else {
                parent.to_path_buf()
            }
        };
        let tmp_path = staging_dir.join(format!("{file_name}.icon.{pid}.tmp"));
        let old_path = staging_dir.join(format!("{file_name}.icon.{pid}.old"));

        if tmp_path.exists() {
            let _ = fs::remove_file(&tmp_path);
        }

        fs::copy(exe_path, &tmp_path)
            .map_err(|e| format!("Нет прав на обновление exe рядом с плеером: {e}"))?;

        if let Err(err) = patch_pe_icon_resources(&tmp_path, variant_id) {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }

        if old_path.exists() {
            let _ = fs::remove_file(&old_path);
        }

        if let Err(err) = fs::rename(exe_path, &old_path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("Не удалось переименовать текущий exe: {err}"));
        }

        if let Err(err) = fs::rename(&tmp_path, exe_path) {
            let _ = fs::rename(&old_path, exe_path);
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("Не удалось подменить обновлённый exe: {err}"));
        }

        notify_explorer_exe_icon_changed(exe_path);
        Ok(())
    }

    /// Планирует асинхронное обновление иконки `l-mpv.exe` на диске с отбрасыванием устаревших кликов.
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
                // Короткая пауза объединяет быстрые переключения расцветок в одну запись на диск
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
                        &format!("Не удалось обновить иконку файла exe: {err}"),
                    );
                }
            })
            .ok();
    }

    /// Удаляет оставшиеся от прошлых запусков временные файлы `*.icon.tmp` и `*.icon.*.old`.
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
                if entry.file_name().to_string_lossy().starts_with(&prefix) {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod windows_impl {
    pub fn schedule_exe_icon_update(_variant_id: &'static str) {}
    pub fn cleanup_stale_exe_icon_backups() {}
}

pub use windows_impl::{cleanup_stale_exe_icon_backups, schedule_exe_icon_update};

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
        fs::copy(&target_exe, &temp_copy).expect("копирование exe для теста");

        let res = patch_pe_icon_resources(&temp_copy, "sunset");
        let patched_size = fs::metadata(&temp_copy).map(|m| m.len()).unwrap_or(0);
        let _ = fs::remove_file(&temp_copy);

        assert!(res.is_ok(), "патч ресурсов PE должен завершиться без ошибок: {res:?}");
        assert!(patched_size > 1_000_000, "размер exe должен оставаться валидным");
    }
}
