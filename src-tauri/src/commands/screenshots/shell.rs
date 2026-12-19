//! Infrastructure utilities for resolving root paths safely within sandboxed
//! screenshot directories, reading filesystem metadata, clipboard integration,
//! and interacting with Windows Explorer / Recycle Bin / default OS viewer.

use super::naming::{is_supported_image, normalize_rel_path};
use crate::commands::types::{get_app_dir, AppSettings, PlayerState};
use crate::mpv_manager::MpvManager;
use std::fs;
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;

pub(crate) const MAX_DECODE_ALLOC_BYTES: u64 = 256 * 1024 * 1024;
const MAX_IMAGE_DIM: u32 = 16_384;

static ROOT_CANON_CACHE: OnceLock<Mutex<Option<(String, PathBuf)>>> = OnceLock::new();

pub(crate) fn is_hidden_or_link(meta: &fs::Metadata, name: &str) -> bool {
    if name.starts_with('.') {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // FILE_ATTRIBUTE_REPARSE_POINT (0x400) | FILE_ATTRIBUTE_HIDDEN (0x2)
        if meta.file_attributes() & (0x400 | 0x2) != 0 {
            return true;
        }
    }
    #[cfg(not(windows))]
    {
        if meta.file_type().is_symlink() {
            return true;
        }
    }
    false
}

pub(crate) fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(windows)]
pub(crate) fn strip_windows_verbatim(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(stripped) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{stripped}")
    } else if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        stripped.to_string()
    } else {
        raw.into_owned()
    }
}

#[cfg(not(windows))]
pub(crate) fn strip_windows_verbatim(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

pub(crate) fn normalize_root_key(root: &Path) -> String {
    #[cfg(windows)]
    {
        strip_windows_verbatim(root)
            .replace('\\', "/")
            .trim_end_matches('/')
            .to_lowercase()
    }
    #[cfg(not(windows))]
    {
        root.to_string_lossy().trim_end_matches('/').to_string()
    }
}

pub(crate) fn resolve_screenshots_root_from_mpv(mpv: &MpvManager) -> Result<PathBuf, String> {
    let mpv_dir = mpv
        .get_property_string("screenshot-directory")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let configured = mpv_dir.or_else(|| {
        AppSettings::load_portable()
            .screenshot_directory
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    });

    let cache_key = configured.as_deref().unwrap_or("__default__");
    let cache = ROOT_CANON_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((ref prev_key, ref cached_root)) = *guard {
            if prev_key == cache_key && cached_root.is_dir() {
                return Ok(cached_root.clone());
            }
        }
    }

    let raw_path = match configured {
        Some(ref dir) => {
            let p = PathBuf::from(dir);
            if p.is_absolute() {
                p
            } else {
                get_app_dir()?.join(p)
            }
        }
        None => get_app_dir()?.join("screenshots"),
    };

    if !raw_path.exists() {
        fs::create_dir_all(&raw_path)
            .map_err(|e| format!("Не удалось создать папку скриншотов: {e}"))?;
    }

    let canonical = raw_path
        .canonicalize()
        .map_err(|e| format!("Не удалось разрешить путь папки скриншотов: {e}"))?;

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((cache_key.to_string(), canonical.clone()));
    }
    Ok(canonical)
}

#[allow(dead_code)]
pub(crate) fn resolve_screenshots_root(state: &PlayerState) -> Result<PathBuf, String> {
    resolve_screenshots_root_from_mpv(&state.mpv)
}

pub(crate) fn is_default_screenshots_root(root: &Path) -> bool {
    let Ok(app_dir) = get_app_dir() else {
        return false;
    };
    let default_dir = app_dir.join("screenshots");
    let resolved_default = default_dir.canonicalize().unwrap_or(default_dir);
    normalize_root_key(&resolved_default) == normalize_root_key(root)
}

/// Validates every component of `rel_raw` under `root` to reject symlinks,
/// NTFS reparse points, and path-traversal escapes.
pub(crate) fn resolve_inside_root(root: &Path, rel_raw: &str) -> Result<(PathBuf, PathBuf), String> {
    let rel = normalize_rel_path(rel_raw)?;
    let mut current = root.to_path_buf();
    for component in rel.components() {
        current.push(component);
        let meta = fs::symlink_metadata(&current)
            .map_err(|e| format!("Путь недоступен: {e}"))?;
        if meta.file_type().is_symlink() {
            return Err("Символические ссылки не поддерживаются".into());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err("Точки повторной обработки не поддерживаются".into());
            }
        }
    }
    let canonical = current
        .canonicalize()
        .map_err(|e| format!("Не удалось разрешить путь: {e}"))?;
    if !canonical.starts_with(root) {
        return Err("Путь выходит за пределы папки скриншотов".into());
    }
    Ok((rel, canonical))
}

pub(crate) fn copy_image_file_to_clipboard(canonical: &Path) -> Result<(), String> {
    if !canonical.is_file() || !is_supported_image(canonical) {
        return Err("Неподдерживаемый файл изображения".into());
    }
    let file = fs::File::open(canonical)
        .map_err(|e| format!("Не удалось открыть изображение: {e}"))?;
    let mut reader = image::ImageReader::new(BufReader::new(file))
        .with_guessed_format()
        .map_err(|e| format!("Не удалось определить формат: {e}"))?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_DIM);
    limits.max_image_height = Some(MAX_IMAGE_DIM);
    limits.max_alloc = Some(MAX_DECODE_ALLOC_BYTES);
    reader.limits(limits);
    let img = reader
        .decode()
        .map_err(|e| format!("Не удалось декодировать изображение: {e}"))?;
    let rgba = img.into_rgba8();
    let data = arboard::ImageData {
        width: rgba.width() as usize,
        height: rgba.height() as usize,
        bytes: std::borrow::Cow::Owned(rgba.into_raw()),
    };
    let mut clipboard =
        arboard::Clipboard::new().map_err(|e| format!("Ошибка буфера обмена: {e}"))?;
    clipboard
        .set_image(data)
        .map_err(|e| format!("Ошибка копирования изображения: {e}"))?;
    Ok(())
}

#[cfg(windows)]
pub(crate) fn delete_paths_to_recycle_bin(paths: &[PathBuf]) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FO_DELETE,
        SHFILEOPSTRUCTW,
    };

    if paths.is_empty() {
        return Ok(());
    }

    let mut wide: Vec<u16> = Vec::new();
    for path in paths {
        let clean = strip_windows_verbatim(path);
        wide.extend(OsStr::new(&clean).encode_wide());
        wide.push(0);
    }
    wide.push(0);

    let mut op = SHFILEOPSTRUCTW {
        hwnd: Default::default(),
        wFunc: FO_DELETE,
        pFrom: PCWSTR(wide.as_ptr()),
        pTo: PCWSTR::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI).0 as u16,
        fAnyOperationsAborted: Default::default(),
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: PCWSTR::null(),
    };

    // SAFETY: `wide` is a valid double-null-terminated UTF-16 buffer that outlives the call,
    // and `op.pFrom` points into it while `pTo` and `lpszProgressTitle` are null.
    let status = unsafe { SHFileOperationW(&mut op) };
    if status != 0 {
        return Err(format!("Ошибка перемещения в корзину (код {status})"));
    }
    if op.fAnyOperationsAborted.as_bool() {
        return Err("Операция удаления была отменена".into());
    }
    Ok(())
}

pub(crate) fn open_file_in_viewer(canonical: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows::core::{w, PCWSTR};
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let clean = strip_windows_verbatim(canonical);
        let wide: Vec<u16> = OsStr::new(&clean).encode_wide().chain(Some(0)).collect();
        // SAFETY: `wide` is null-terminated UTF-16 and lives for the duration of ShellExecuteW.
        let result = unsafe {
            ShellExecuteW(
                None,
                w!("open"),
                PCWSTR(wide.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (result.0 as isize) <= 32 {
            return Err("Не удалось открыть файл в просмотрщике Windows".into());
        }
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = canonical;
        Err("Поддерживается только в Windows".into())
    }
}

pub(crate) fn open_path_in_explorer(
    root: &Path,
    canonical: &Path,
    select_file: bool,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        let clean = strip_windows_verbatim(canonical);
        if select_file && canonical.is_file() {
            std::process::Command::new("explorer.exe")
                .arg(format!("/select,{clean}"))
                .spawn()
                .map_err(|e| format!("Не удалось открыть Проводник: {e}"))?;
        } else {
            let folder = if canonical.is_dir() {
                clean
            } else {
                canonical
                    .parent()
                    .map(strip_windows_verbatim)
                    .unwrap_or_else(|| strip_windows_verbatim(root))
            };
            std::process::Command::new("explorer.exe")
                .arg(folder)
                .spawn()
                .map_err(|e| format!("Не удалось открыть Проводник: {e}"))?;
        }
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = (root, canonical, select_file);
        Err("Поддерживается только в Windows".into())
    }
}
