//! `.ico` icon management for video and audio file associations in Windows Explorer.
//!
//! When changing the logo colorway, generates a distinct `lmpv_assoc_<variant>.ico` file
//! and updates `DefaultIcon` for already registered keys `L-MPV.Video`, `L-MPV.Audio`,
//! and `*\shell\LMPV.MediaInfo` so Explorer flushes its cache and updates file icons immediately.

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::super::presets::{build_ico_bytes, normalize_variant_id};
    use std::fs;
    use std::path::PathBuf;
    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_FLUSH, SHCNF_IDLIST};
    use winreg::enums::*;
    use winreg::RegKey;

    const ASSOC_ICON_PREFIX: &str = "lmpv_assoc_";

    /// Selects a writable directory for storing association `.ico` files.
    fn resolve_icons_dir() -> Option<PathBuf> {
        if let Ok(exe_path) = std::env::current_exe() {
            let lower = exe_path.to_string_lossy().to_ascii_lowercase();
            let is_dev = lower.contains("\\target\\debug\\") || lower.contains("/target/debug/");
            if !is_dev {
                if let Some(parent) = exe_path.parent() {
                    let portable_dir = parent.join("data").join("icons");
                    if fs::create_dir_all(&portable_dir).is_ok() {
                        return Some(portable_dir);
                    }
                }
            }
        }
        let local_app = std::env::var_os("LOCALAPPDATA")?;
        let fallback = PathBuf::from(local_app).join("L-MPV").join("icons");
        fs::create_dir_all(&fallback).ok()?;
        Some(fallback)
    }

    /// Ensures an up-to-date `.ico` file exists for the chosen colorway and cleans up old ones.
    pub fn ensure_assoc_ico_path(variant_id: &str) -> Option<PathBuf> {
        let normalized = normalize_variant_id(variant_id);
        let dir = resolve_icons_dir()?;
        let target_name = format!("{ASSOC_ICON_PREFIX}{normalized}.ico");
        let target_path = dir.join(&target_name);

        let needs_write = fs::metadata(&target_path)
            .map(|m| m.len() < 128)
            .unwrap_or(true);
        if needs_write {
            let ico_bytes = build_ico_bytes(normalized).ok()?;
            fs::write(&target_path, &ico_bytes).ok()?;
        }

        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name_str = name.to_string_lossy();
                if name_str.starts_with(ASSOC_ICON_PREFIX)
                    && name_str.ends_with(".ico")
                    && name_str != target_name
                {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }

        Some(target_path)
    }

    /// Returns the `DefaultIcon` string for `system_integration::register_file_associations`.
    pub fn resolve_assoc_icon_spec(variant_id: &str, exe_fallback: &str) -> String {
        if let Some(ico_path) = ensure_assoc_ico_path(variant_id) {
            return format!("{},0", ico_path.display());
        }
        format!("{exe_fallback},0")
    }

    /// Updates `DefaultIcon` on already registered player ProgIDs and notifies Explorer.
    pub fn update_registered_file_associations_icon(variant_id: &str) {
        let Some(ico_path) = ensure_assoc_ico_path(variant_id) else {
            return;
        };
        let icon_spec = format!("{},0", ico_path.display());
        let menu_icon_spec = format!("\"{}\",0", ico_path.display());

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let Ok(classes) = hkcu.open_subkey_with_flags("Software\\Classes", KEY_READ | KEY_WRITE)
        else {
            return;
        };

        let mut changed = false;

        for prog_id in ["L-MPV.Video", "L-MPV.Audio"] {
            if let Ok(prog_key) = classes.open_subkey_with_flags(prog_id, KEY_READ | KEY_WRITE) {
                if let Ok((icon_key, _)) = prog_key.create_subkey("DefaultIcon") {
                    let prev: String = icon_key.get_value("").unwrap_or_default();
                    if prev != icon_spec && icon_key.set_value("", &icon_spec).is_ok() {
                        changed = true;
                    }
                }
            }
        }

        if let Ok(shell_key) =
            classes.open_subkey_with_flags("*\\shell\\LMPV.MediaInfo", KEY_READ | KEY_WRITE)
        {
            let prev: String = shell_key.get_value("Icon").unwrap_or_default();
            if prev != menu_icon_spec && shell_key.set_value("Icon", &menu_icon_spec).is_ok() {
                changed = true;
            }
        }

        if changed {
            unsafe {
                SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST | SHCNF_FLUSH, None, None);
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod windows_impl {
    use std::path::PathBuf;

    pub fn ensure_assoc_ico_path(_variant_id: &str) -> Option<PathBuf> {
        None
    }

    pub fn resolve_assoc_icon_spec(_variant_id: &str, exe_fallback: &str) -> String {
        format!("{exe_fallback},0")
    }

    pub fn update_registered_file_associations_icon(_variant_id: &str) {}
}

pub use windows_impl::{resolve_assoc_icon_spec, update_registered_file_associations_icon};
