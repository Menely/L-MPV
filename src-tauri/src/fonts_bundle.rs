//! UI font management module for L-MPV.
//!
//! Handles automatic extraction of bundled variable fonts,
//! opening the fonts directory in Windows Explorer, dynamic
//! discovery of user fonts (.ttf, .otf, .woff, .woff2),
//! and streaming font data to the frontend for native FontFace API registration.

use std::path::{Path, PathBuf};
use serde::{Deserialize, Serialize};
use base64::Engine;

const INTER_FONT: &[u8] = include_bytes!("../../src/assets/fonts/Inter-Variable.ttf");
const OUTFIT_FONT: &[u8] = include_bytes!("../../src/assets/fonts/Outfit-Variable.ttf");
const JAKARTA_FONT: &[u8] = include_bytes!("../../src/assets/fonts/PlusJakartaSans-Variable.ttf");
const MANROPE_FONT: &[u8] = include_bytes!("../../src/assets/fonts/Manrope-Variable.ttf");
const MONO_FONT: &[u8] = include_bytes!("../../src/assets/fonts/JetBrainsMono-Variable.ttf");
const MARKER_FONT: &[u8] = include_bytes!("../../src/assets/fonts/PermanentMarker-Regular.ttf");
const README_TXT: &[u8] = include_bytes!("../../src/assets/fonts/README.txt");
static FONT_INSTALL_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
static VERIFIED_FONTS_EXE_DIR: std::sync::OnceLock<
    std::sync::Mutex<Option<std::path::PathBuf>>,
> = std::sync::OnceLock::new();

fn verified_fonts_cache() -> &'static std::sync::Mutex<Option<std::path::PathBuf>> {
    VERIFIED_FONTS_EXE_DIR.get_or_init(|| std::sync::Mutex::new(None))
}

fn is_fonts_dir_verified(exe_dir: &Path, fonts_dir: &Path) -> bool {
    if !fonts_dir.is_dir() {
        return false;
    }
    let guard = verified_fonts_cache()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.as_deref() == Some(exe_dir)
}

/// Font item descriptor passed to the frontend.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct CustomFontItem {
    /// Unique string font identifier (e.g., "inter" or "custom:MyFont.ttf").
    pub id: String,
    /// Human-readable name displayed in the settings UI.
    pub name: String,
    /// CSS font-family name (e.g., "LMPV_Custom_MyFont").
    pub family: String,
    /// Filename on disk inside the fonts/ directory.
    pub file_name: String,
    /// Font format for CSS @font-face ("truetype", "opentype", "woff", "woff2").
    pub format: String,
    /// Flag indicating a built-in default font.
    pub is_builtin: bool,
}

/// Ensures the `fonts/` folder and font files exist next to the player executable.
/// Runs both on first portable launch and after a user updates only l-mpv.exe.
pub fn ensure_fonts_installed(exe_dir: &Path) {
    let fonts_dir = exe_dir.join("fonts");
    if is_fonts_dir_verified(exe_dir, &fonts_dir) {
        return;
    }
    let _installation = FONT_INSTALL_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if is_fonts_dir_verified(exe_dir, &fonts_dir) {
        return;
    }
    if let Err(e) = std::fs::create_dir_all(&fonts_dir) {
        eprintln!("[Fonts] Failed to create the fonts directory: {e}");
        return;
    }

    let files: &[(&str, &[u8])] = &[
        ("Inter-Variable.ttf", INTER_FONT),
        ("Outfit-Variable.ttf", OUTFIT_FONT),
        ("PlusJakartaSans-Variable.ttf", JAKARTA_FONT),
        ("Manrope-Variable.ttf", MANROPE_FONT),
        ("JetBrainsMono-Variable.ttf", MONO_FONT),
        ("PermanentMarker-Regular.ttf", MARKER_FONT),
        ("README.txt", README_TXT),
    ];

    let mut all_ok = true;
    for &(filename, bytes) in files {
        let dest = fonts_dir.join(filename);
        let need_write = match std::fs::metadata(&dest) {
            Ok(meta) => meta.len() == 0,
            Err(_) => true,
        };

        if need_write {
            if let Err(e) = std::fs::write(&dest, bytes) {
                eprintln!("[Fonts] Failed to write font {filename}: {e}");
                all_ok = false;
            }
        }
    }
    if all_ok {
        let mut guard = verified_fonts_cache()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = Some(exe_dir.to_path_buf());
    }
}

/// Returns the absolute path to the portable fonts/ directory next to l-mpv.exe.
pub fn get_fonts_dir() -> Result<PathBuf, String> {
    let app_dir = crate::commands::get_app_dir()?;
    let fonts_dir = app_dir.join("fonts");
    if !fonts_dir.exists() {
        let _ = std::fs::create_dir_all(&fonts_dir);
    }
    Ok(fonts_dir)
}

/// Opens the fonts/ folder in Windows Explorer.
#[tauri::command]
pub fn open_fonts_folder() -> Result<(), String> {
    let dir = get_fonts_dir()?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("Не удалось открыть папку шрифтов в Проводнике: {e}"))?;
    }
    Ok(())
}

/// Sanitizes a name for safe use as a CSS Font Family.
fn sanitize_font_family(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '_' })
        .collect();
    format!("LMPV_Custom_{cleaned}")
}

fn collect_custom_fonts_sync() -> Result<Vec<CustomFontItem>, String> {
    ensure_fonts_installed(&crate::commands::get_app_dir()?);
    let fonts_dir = get_fonts_dir()?;
    let mut fonts = Vec::new();

    if let Ok(entries) = std::fs::read_dir(&fonts_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }

            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();

            let format = match ext.as_str() {
                "ttf" => "truetype",
                "otf" => "opentype",
                "woff" => "woff",
                "woff2" => "woff2",
                _ => continue,
            };

            let file_name = entry.file_name().to_string_lossy().to_string();
            let stem = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(&file_name)
                .to_string();

            let is_builtin = matches!(
                file_name.as_str(),
                "Inter-Variable.ttf"
                    | "Outfit-Variable.ttf"
                    | "PlusJakartaSans-Variable.ttf"
                    | "Manrope-Variable.ttf"
                    | "JetBrainsMono-Variable.ttf"
                    | "PermanentMarker-Regular.ttf"
            );

            let (id, display_name, family) = if is_builtin {
                match file_name.as_str() {
                    "Inter-Variable.ttf" => (
                        "inter".to_string(),
                        "Inter".to_string(),
                        "Inter".to_string(),
                    ),
                    "Outfit-Variable.ttf" => (
                        "outfit".to_string(),
                        "Outfit".to_string(),
                        "Outfit".to_string(),
                    ),
                    "PlusJakartaSans-Variable.ttf" => (
                        "jakarta".to_string(),
                        "Plus Jakarta Sans".to_string(),
                        "Plus Jakarta Sans".to_string(),
                    ),
                    "Manrope-Variable.ttf" => (
                        "manrope".to_string(),
                        "Manrope".to_string(),
                        "Manrope".to_string(),
                    ),
                    "JetBrainsMono-Variable.ttf" => (
                        "mono".to_string(),
                        "JetBrains Mono".to_string(),
                        "JetBrains Mono".to_string(),
                    ),
                    "PermanentMarker-Regular.ttf" => (
                        "permanent-marker".to_string(),
                        "Permanent Marker".to_string(),
                        "Permanent Marker".to_string(),
                    ),
                    _ => (
                        format!("custom:{}", file_name),
                        stem.replace(['-', '_'], " "),
                        sanitize_font_family(&stem),
                    ),
                }
            } else {
                (
                    format!("custom:{}", file_name),
                    stem.replace(['-', '_'], " "),
                    sanitize_font_family(&stem),
                )
            };

            fonts.push(CustomFontItem {
                id,
                name: display_name,
                family,
                file_name,
                format: format.to_string(),
                is_builtin,
            });
        }
    }

    // Sort user fonts alphabetically by name
    fonts.sort_by_key(|a| a.name.to_lowercase());

    Ok(fonts)
}

/// Lists all available fonts from fonts/ (both built-in and user-added) off the main UI thread.
#[tauri::command]
pub async fn get_custom_fonts() -> Result<Vec<CustomFontItem>, String> {
    tauri::async_runtime::spawn_blocking(collect_custom_fonts_sync)
        .await
        .map_err(|e| format!("Ошибка чтения списка шрифтов: {e}"))?
}

fn load_font_data_sync(file_name: String) -> Result<String, String> {
    // Strict validation against Path Traversal attacks
    if file_name.contains("..") || file_name.contains('/') || file_name.contains('\\') {
        return Err("Недопустимое имя файла шрифта".to_string());
    }

    // Also wait for a concurrent deferred installation before reading its files.
    ensure_fonts_installed(&crate::commands::get_app_dir()?);
    let fonts_dir = get_fonts_dir()?;
    let font_path = fonts_dir.join(&file_name);

    if !font_path.is_file() {
        return Err(format!("Файл шрифта не найден: {file_name}"));
    }

    let meta = std::fs::metadata(&font_path)
        .map_err(|e| format!("Не удалось получить метаданные файла шрифта: {e}"))?;

    // 25 MB limit to protect against excessive RAM consumption
    if meta.len() > 25 * 1024 * 1024 {
        return Err("Размер файла шрифта превышает допустимый предел (25 МБ)".to_string());
    }

    let bytes = std::fs::read(&font_path)
        .map_err(|e| format!("Не удалось прочитать файл шрифта: {e}"))?;

    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(encoded)
}

/// Reads and base64-encodes a font file for dynamic registration via the FontFace API.
#[tauri::command]
pub async fn load_font_data(file_name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || load_font_data_sync(file_name))
        .await
        .map_err(|e| format!("Ошибка загрузки файла шрифта: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::ensure_fonts_installed;

    #[test]
    fn ensure_fonts_installed_writes_fonts_independently_per_directory() {
        let base = std::env::temp_dir().join(format!(
            "lmpv_fonts_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let dir_a = base.join("a");
        let dir_b = base.join("b");
        std::fs::create_dir_all(&dir_a).unwrap();
        std::fs::create_dir_all(&dir_b).unwrap();

        ensure_fonts_installed(&dir_a);
        assert!(dir_a.join("fonts").join("Inter-Variable.ttf").is_file());

        // Switching to another directory must not falsely hit a global session flag.
        ensure_fonts_installed(&dir_b);
        assert!(dir_b.join("fonts").join("Inter-Variable.ttf").is_file());

        let _ = std::fs::remove_dir_all(&base);
    }
}
