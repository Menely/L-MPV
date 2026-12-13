//! Windows OS system integration module for L-MPV.
//!
//! Responsible for:
//! - Registering and removing file associations (ProgID, OpenWith, Default Programs) in the Windows registry.
//! - Adding and removing the Windows Explorer context menu item ("Open in L-MPV MediaInfo").
//! - Retrieving the Windows system accent color (DWM ColorizationColor).
//! - Opening Windows 10/11 system Default Apps settings.
//! - Notifying Windows Shell (SHChangeNotify) for immediate icon and menu cache refresh.

use std::path::{Path, PathBuf};
use serde::{Deserialize, Serialize};
use tauri::State;
use crate::commands::PlayerState;

/// List of supported video formats for Explorer association.
pub const VIDEO_EXTENSIONS: &[&str] = &[
    ".mp4", ".mkv", ".avi", ".mov", ".webm", ".ts", ".m4v", ".flv", ".wmv", ".3gp",
    ".mpeg", ".mpg", ".yuv",
];

/// List of supported audio formats for Explorer association.
pub const AUDIO_EXTENSIONS: &[&str] = &[
    ".mp3", ".flac", ".wav", ".aac", ".ogg", ".m4a", ".opus", ".wma",
];

/// Notifies Windows Shell about updated file associations and icon cache.
#[cfg(target_os = "windows")]
fn notify_shell_associations_changed() {
    unsafe {
        windows::Win32::UI::Shell::SHChangeNotify(
            windows::Win32::UI::Shell::SHCNE_ASSOCCHANGED,
            windows::Win32::UI::Shell::SHCNF_IDLIST,
            None,
            None,
        );
    }
}

const VIDEO_PROG_ID: &str = "L-MPV.Video";
const AUDIO_PROG_ID: &str = "L-MPV.Audio";
const LMPV_PROG_IDS: [&str; 2] = [VIDEO_PROG_ID, AUDIO_PROG_ID];

/// Abstraction over per-extension association entries (`(Default)` and `OpenWithProgids`),
/// decoupling association rules from live Windows Registry calls for sandbox-safe unit testing.
trait ExtensionAssociationStore {
    fn read_default(&self, ext: &str) -> Option<String>;
    fn delete_default(&mut self, ext: &str);
    fn add_open_with_progid(&mut self, ext: &str, prog_id: &str) -> std::io::Result<()>;
    fn remove_open_with_progids(&mut self, ext: &str, prog_ids: &[&str]) -> bool;
}

#[cfg(target_os = "windows")]
struct WinRegAssociationStore<'a> {
    classes: &'a winreg::RegKey,
}

#[cfg(target_os = "windows")]
impl ExtensionAssociationStore for WinRegAssociationStore<'_> {
    fn read_default(&self, ext: &str) -> Option<String> {
        use winreg::enums::KEY_READ;
        self.classes
            .open_subkey_with_flags(ext, KEY_READ)
            .ok()
            .and_then(|key| key.get_value::<String, _>("").ok())
    }

    fn delete_default(&mut self, ext: &str) {
        use winreg::enums::KEY_ALL_ACCESS;
        if let Ok(ext_key) = self.classes.open_subkey_with_flags(ext, KEY_ALL_ACCESS) {
            let _ = ext_key.delete_value("");
        }
    }

    fn add_open_with_progid(&mut self, ext: &str, prog_id: &str) -> std::io::Result<()> {
        let (ext_key, _) = self.classes.create_subkey(ext)?;
        let (open_with, _) = ext_key.create_subkey("OpenWithProgids")?;
        open_with.set_value(prog_id, &"")
    }

    fn remove_open_with_progids(&mut self, ext: &str, prog_ids: &[&str]) -> bool {
        use winreg::enums::KEY_ALL_ACCESS;
        let Ok(ext_key) = self.classes.open_subkey_with_flags(ext, KEY_ALL_ACCESS) else {
            return false;
        };
        if let Ok(open_with) = ext_key.open_subkey_with_flags("OpenWithProgids", KEY_ALL_ACCESS) {
            for prog_id in prog_ids {
                let _ = open_with.delete_value(prog_id);
            }
        }
        true
    }
}

/// Lists L-MPV under "Open with" for `ext` without overwriting the extension key's default value.
fn offer_for_extension<S: ExtensionAssociationStore>(
    store: &mut S,
    ext: &str,
    prog_id: &str,
) -> std::io::Result<()> {
    store.add_open_with_progid(ext, prog_id)
}

/// Removes L-MPV entries for `ext`, clearing the default value only when it holds an L-MPV ProgID.
fn withdraw_from_extension<S: ExtensionAssociationStore>(store: &mut S, ext: &str) -> bool {
    if let Some(current) = store.read_default(ext) {
        if LMPV_PROG_IDS.contains(&current.as_str()) {
            store.delete_default(ext);
        }
    }
    store.remove_open_with_progids(ext, &LMPV_PROG_IDS)
}

/// Retrieves the Windows accent color from DWM registry settings.
#[tauri::command]
pub fn get_windows_accent_color() -> Result<String, String> {
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(dwm) = hkcu.open_subkey("Software\\Microsoft\\Windows\\DWM") {
            if let Ok(color_val) = dwm.get_value::<u32, _>("ColorizationColor") {
                let r = ((color_val >> 16) & 0xFF) as u8;
                let g = ((color_val >> 8) & 0xFF) as u8;
                let b = (color_val & 0xFF) as u8;
                return Ok(format!("#{:02x}{:02x}{:02x}", r, g, b));
            }
        }
    }
    Ok("#7fc7ff".to_string())
}

/// Registers file associations in Windows (Portable and installed versions).
#[tauri::command]
pub fn register_file_associations(locale: Option<String>) -> Result<Vec<String>, String> {
    let is_ru = locale.as_deref().unwrap_or("ru").starts_with("ru");
    let mut logs = Vec::new();
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        use winreg::RegKey;

        let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe_path_str = exe_path.to_str().unwrap_or_default();

        logs.push(if is_ru {
            format!("[INFO] Путь к исполняемому файлу: {}", exe_path_str)
        } else {
            format!("[INFO] Executable path: {}", exe_path_str)
        });

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let classes = match hkcu.open_subkey_with_flags("Software\\Classes", KEY_ALL_ACCESS) {
            Ok(key) => key,
            Err(e) => {
                logs.push(if is_ru {
                    format!("[ERROR] Ошибка доступа к Software\\Classes: {}", e)
                } else {
                    format!("[ERROR] Failed to access Software\\Classes: {}", e)
                });
                return Ok(logs);
            }
        };

        let video_prog_id = VIDEO_PROG_ID;
        let audio_prog_id = AUDIO_PROG_ID;
        let active_variant = crate::app_icon::get_saved_app_icon_variant();
        let assoc_icon_spec = crate::app_icon::resolve_assoc_icon_spec(active_variant, &exe_path_str);
        let menu_icon_spec = assoc_icon_spec
            .strip_suffix(",0")
            .map(|p| format!("\"{p}\",0"))
            .unwrap_or_else(|| format!("\"{exe_path_str}\",0"));

        // 1. Create ProgID for video
        match classes.create_subkey(video_prog_id) {
            Ok((prog_key, _)) => {
                let video_desc = if is_ru { "Видеофайл L-MPV" } else { "L-MPV Video File" };
                let _ = prog_key.set_value("", &video_desc);
                if let Ok((icon_key, _)) = prog_key.create_subkey("DefaultIcon") {
                    let _ = icon_key.set_value("", &assoc_icon_spec);
                }
                if let Ok((cmd_key, _)) = prog_key.create_subkey("shell\\open\\command") {
                    let _ = cmd_key.set_value("", &format!("\"{}\" \"%1\"", exe_path_str));
                }
                logs.push(if is_ru {
                    format!("[OK] Зарегистрирован ProgID видео: {}", video_prog_id)
                } else {
                    format!("[OK] Registered video ProgID: {}", video_prog_id)
                });
            }
            Err(e) => {
                logs.push(if is_ru {
                    format!("[ERROR] Ошибка создания ProgID видео: {}", e)
                } else {
                    format!("[ERROR] Failed to create video ProgID: {}", e)
                });
                return Ok(logs);
            }
        }

        // 2. Create ProgID for audio
        match classes.create_subkey(audio_prog_id) {
            Ok((prog_key, _)) => {
                let audio_desc = if is_ru { "Аудиофайл L-MPV" } else { "L-MPV Audio File" };
                let _ = prog_key.set_value("", &audio_desc);
                if let Ok((icon_key, _)) = prog_key.create_subkey("DefaultIcon") {
                    let _ = icon_key.set_value("", &assoc_icon_spec);
                }
                if let Ok((cmd_key, _)) = prog_key.create_subkey("shell\\open\\command") {
                    let _ = cmd_key.set_value("", &format!("\"{}\" \"%1\"", exe_path_str));
                }
                logs.push(if is_ru {
                    format!("[OK] Зарегистрирован ProgID аудио: {}", audio_prog_id)
                } else {
                    format!("[OK] Registered audio ProgID: {}", audio_prog_id)
                });
            }
            Err(e) => {
                logs.push(if is_ru {
                    format!("[ERROR] Ошибка создания ProgID аудио: {}", e)
                } else {
                    format!("[ERROR] Failed to create audio ProgID: {}", e)
                });
            }
        }

        // 3. Register Capabilities for Windows 10/11 system settings
        if let Ok((software, _)) = hkcu.create_subkey("Software") {
            if let Ok((lmpv_key, _)) = software.create_subkey("L-MPV") {
                if let Ok((cap_key, _)) = lmpv_key.create_subkey("Capabilities") {
                    let _ = cap_key.set_value("ApplicationName", &"L-MPV");
                    let app_desc = if is_ru {
                        "Современный медиаплеер L-MPV"
                    } else {
                        "L-MPV Modern Media Player"
                    };
                    let _ = cap_key.set_value("ApplicationDescription", &app_desc);
                    if let Ok((assoc_key, _)) = cap_key.create_subkey("FileAssociations") {
                        for &ext in VIDEO_EXTENSIONS {
                            let _ = assoc_key.set_value(ext, &video_prog_id);
                        }
                        for &ext in AUDIO_EXTENSIONS {
                            let _ = assoc_key.set_value(ext, &audio_prog_id);
                        }
                    }
                }
            }
            if let Ok((reg_apps, _)) = software.create_subkey("RegisteredApplications") {
                let _ = reg_apps.set_value("L-MPV", &"Software\\L-MPV\\Capabilities");
                logs.push(if is_ru {
                    "[OK] Зарегистрировано в 'Приложениях по умолчанию' Windows".to_string()
                } else {
                    "[OK] Registered in Windows Default Apps".to_string()
                });
            }
        }

        // 4-5. Offer L-MPV in "Open with" for video and audio extensions without overwriting existing defaults
        let mut assoc_store = WinRegAssociationStore { classes: &classes };
        let offers = VIDEO_EXTENSIONS
            .iter()
            .map(|&ext| (ext, video_prog_id))
            .chain(AUDIO_EXTENSIONS.iter().map(|&ext| (ext, audio_prog_id)));
        for (ext, prog_id) in offers {
            match offer_for_extension(&mut assoc_store, ext, prog_id) {
                Ok(()) => logs.push(if is_ru {
                    format!("[OK] Добавлено в «Открыть с помощью»: {}", ext)
                } else {
                    format!("[OK] Added to 'Open with': {}", ext)
                }),
                Err(e) => logs.push(if is_ru {
                    format!("[WARN] Ошибка привязки {}: {}", ext, e)
                } else {
                    format!("[WARN] Failed to associate {}: {}", ext, e)
                }),
            }
        }

        // 6. Register item in the Windows Explorer context menu
        if let Ok((shell_key, _)) = classes.create_subkey("*\\shell\\LMPV.MediaInfo") {
            let _ = shell_key.set_value("", &"L-MPV MediaInfo");
            let _ = shell_key.set_value("Icon", &menu_icon_spec);
            if let Ok((cmd_key, _)) = shell_key.create_subkey("command") {
                let _ = cmd_key.set_value("", &format!("\"{}\" --mediainfo \"%1\"", exe_path_str));
            }
            logs.push(if is_ru {
                "[OK] Зарегистрирован пункт контекстного меню Explorer: 'L-MPV MediaInfo'".to_string()
            } else {
                "[OK] Registered Explorer context menu item: 'L-MPV MediaInfo'".to_string()
            });
        }

        // 7. Notify Windows Shell about updated associations and icons
        notify_shell_associations_changed();
        logs.push(if is_ru {
            "[OK] Кэш иконок Windows Explorer обновлен".to_string()
        } else {
            "[OK] Windows Explorer icon cache refreshed".to_string()
        });
        logs.push(if is_ru {
            "[DONE] Все ассоциации файлов успешно зарегистрированы!".to_string()
        } else {
            "[DONE] All file associations registered successfully!".to_string()
        });
    }

    #[cfg(not(target_os = "windows"))]
    {
        logs.push(if is_ru {
            "[WARN] Ассоциации файлов поддерживаются только в Windows.".to_string()
        } else {
            "[WARN] File associations are supported on Windows only.".to_string()
        });
    }

    Ok(logs)
}

/// Removes file associations in Windows (registry cleanup).
#[tauri::command]
pub fn unregister_file_associations(locale: Option<String>) -> Result<Vec<String>, String> {
    let is_ru = locale.as_deref().unwrap_or("ru").starts_with("ru");
    let mut logs = Vec::new();
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        use winreg::RegKey;

        logs.push(if is_ru {
            "[INFO] Начало процесса удаления ассоциаций файлов...".to_string()
        } else {
            "[INFO] Starting file association removal...".to_string()
        });

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(classes) = hkcu.open_subkey_with_flags("Software\\Classes", KEY_ALL_ACCESS) {
            let _ = classes.delete_subkey_all("L-MPV.Video");
            let _ = classes.delete_subkey_all("L-MPV.Audio");
            let _ = classes.delete_subkey_all("*\\shell\\LMPV.MediaInfo");
            logs.push(if is_ru {
                "[OK] ProgID L-MPV.Video, L-MPV.Audio и пункт меню MediaInfo удалены".to_string()
            } else {
                "[OK] Removed L-MPV.Video, L-MPV.Audio ProgIDs and MediaInfo menu item".to_string()
            });

            let mut assoc_store = WinRegAssociationStore { classes: &classes };
            for &ext in VIDEO_EXTENSIONS.iter().chain(AUDIO_EXTENSIONS.iter()) {
                if withdraw_from_extension(&mut assoc_store, ext) {
                    logs.push(if is_ru {
                        format!("[OK] Очищено расширение: {}", ext)
                    } else {
                        format!("[OK] Cleared extension: {}", ext)
                    });
                }
            }
        }

        if let Ok(software) = hkcu.open_subkey_with_flags("Software", KEY_ALL_ACCESS) {
            let _ = software.delete_subkey_all("L-MPV");
            if let Ok(reg_apps) = software.open_subkey_with_flags("RegisteredApplications", KEY_ALL_ACCESS) {
                let _ = reg_apps.delete_value("L-MPV");
            }
            logs.push(if is_ru {
                "[OK] Записи RegisteredApplications удалены".to_string()
            } else {
                "[OK] RegisteredApplications entries removed".to_string()
            });
        }

        // Notify Windows Shell
        notify_shell_associations_changed();
        logs.push(if is_ru {
            "[OK] Кэш иконок Windows Explorer обновлен".to_string()
        } else {
            "[OK] Windows Explorer icon cache refreshed".to_string()
        });
        logs.push(if is_ru {
            "[DONE] Ассоциации файлов полностью удалены из системы!".to_string()
        } else {
            "[DONE] File associations completely removed from the system!".to_string()
        });
    }

    #[cfg(not(target_os = "windows"))]
    {
        logs.push(if is_ru {
            "[WARN] Поддерживается только в Windows.".to_string()
        } else {
            "[WARN] Supported on Windows only.".to_string()
        });
    }

    Ok(logs)
}

/// Checks whether the "Open in L-MPV MediaInfo" item is present in the Windows Explorer context menu.
#[tauri::command]
pub fn is_explorer_context_menu_registered() -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(classes) = hkcu.open_subkey("Software\\Classes") {
            if classes.open_subkey("*\\shell\\LMPV.MediaInfo\\command").is_ok() {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Registers the "Open in L-MPV MediaInfo" item in the Windows Explorer context menu.
#[tauri::command]
pub fn register_explorer_context_menu(locale: Option<String>) -> Result<Vec<String>, String> {
    let is_ru = locale.as_deref().unwrap_or("ru").starts_with("ru");
    let mut logs = Vec::new();
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        use winreg::RegKey;

        let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe_path_str = exe_path.to_str().unwrap_or_default();
        logs.push(if is_ru {
            format!("[INFO] Путь к исполняемому файлу: {}", exe_path_str)
        } else {
            format!("[INFO] Executable path: {}", exe_path_str)
        });

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let classes = hkcu
            .open_subkey_with_flags("Software\\Classes", KEY_ALL_ACCESS)
            .map_err(|e| {
                if is_ru {
                    format!("Не удалось открыть ветку Software\\Classes: {e}")
                } else {
                    format!("Failed to open Software\\Classes: {e}")
                }
            })?;

        let (shell_key, _) = classes
            .create_subkey("*\\shell\\LMPV.MediaInfo")
            .map_err(|e| {
                if is_ru {
                    format!("Ошибка создания ключа *\\shell\\LMPV.MediaInfo: {e}")
                } else {
                    format!("Failed to create *\\shell\\LMPV.MediaInfo key: {e}")
                }
            })?;

        shell_key
            .set_value("", &"L-MPV MediaInfo")
            .map_err(|e| {
                if is_ru {
                    format!("Ошибка установки названия пункта: {e}")
                } else {
                    format!("Failed to set menu item label: {e}")
                }
            })?;

        let _ = shell_key.set_value("Icon", &format!("\"{}\",0", exe_path_str));

        let (cmd_key, _) = shell_key
            .create_subkey("command")
            .map_err(|e| {
                if is_ru {
                    format!("Ошибка создания subkey command: {e}")
                } else {
                    format!("Failed to create command subkey: {e}")
                }
            })?;

        cmd_key
            .set_value("", &format!("\"{}\" --mediainfo \"%1\"", exe_path_str))
            .map_err(|e| {
                if is_ru {
                    format!("Ошибка установки команды запуска: {e}")
                } else {
                    format!("Failed to set launch command: {e}")
                }
            })?;

        logs.push(if is_ru {
            "[OK] Пункт 'L-MPV MediaInfo' успешно зарегистрирован в контекстном меню Windows!".to_string()
        } else {
            "[OK] 'L-MPV MediaInfo' item registered in Windows context menu!".to_string()
        });

        notify_shell_associations_changed();
        logs.push(if is_ru {
            "[OK] Кэш оболочки Windows Explorer обновлен.".to_string()
        } else {
            "[OK] Windows Explorer shell cache refreshed.".to_string()
        });
    }

    #[cfg(not(target_os = "windows"))]
    {
        logs.push(if is_ru {
            "[WARN] Контекстное меню Windows поддерживается только на ОС Windows.".to_string()
        } else {
            "[WARN] Windows context menu is supported on Windows only.".to_string()
        });
    }

    Ok(logs)
}

/// Removes the "Open in L-MPV MediaInfo" item from the Windows Explorer context menu.
#[tauri::command]
pub fn unregister_explorer_context_menu(locale: Option<String>) -> Result<Vec<String>, String> {
    let is_ru = locale.as_deref().unwrap_or("ru").starts_with("ru");
    let mut logs = Vec::new();
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(classes) = hkcu.open_subkey_with_flags("Software\\Classes", KEY_ALL_ACCESS) {
            let _ = classes.delete_subkey_all("*\\shell\\LMPV.MediaInfo");
            logs.push(if is_ru {
                "[OK] Пункт 'L-MPV MediaInfo' удален из реестра Windows.".to_string()
            } else {
                "[OK] 'L-MPV MediaInfo' item removed from Windows registry.".to_string()
            });
        }

        notify_shell_associations_changed();
        logs.push(if is_ru {
            "[OK] Кэш оболочки Windows Explorer обновлен.".to_string()
        } else {
            "[OK] Windows Explorer shell cache refreshed.".to_string()
        });
    }

    #[cfg(not(target_os = "windows"))]
    {
        logs.push(if is_ru {
            "[WARN] Поддерживается только в Windows.".to_string()
        } else {
            "[WARN] Supported on Windows only.".to_string()
        });
    }

    Ok(logs)
}

/// Opens the Windows "Default Apps" system settings window.
#[tauri::command]
pub fn open_default_apps_settings() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use windows::core::w;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        unsafe {
            ShellExecuteW(
                None,
                w!("open"),
                w!("ms-settings:defaultapps"),
                None,
                None,
                SW_SHOWNORMAL,
            );
        }
    }
    Ok(())
}

/// Structured diagnostic data about all system, player, and OS components.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemDiagnosticsInfo {
    /// L-MPV application version (e.g., "2.7.2")
    pub app_version: String,
    /// Build architecture ("x86_64")
    pub app_arch: String,
    /// Directory where the executable is located
    pub app_exe_dir: String,
    /// Whether running in portable mode
    pub is_portable: bool,

    /// libmpv-2.dll library version
    pub libmpv_version: String,
    /// Whether libmpv-2.dll is available on disk
    pub libmpv_available: bool,
    /// Whether the compiled vf_animejanai video filter is present in libmpv
    pub libmpv_has_animejanai: bool,
    /// Path to libmpv-2.dll
    pub libmpv_path: String,

    /// FFmpeg binary version
    pub ffmpeg_version: String,
    /// Whether ffmpeg.exe is available on disk or in PATH
    pub ffmpeg_available: bool,
    /// Path to ffmpeg.exe
    pub ffmpeg_path: String,

    /// MediaInfo library version
    pub mediainfo_version: String,
    /// Whether mediainfo.dll is available
    pub mediainfo_available: bool,
    /// Path to mediainfo.dll
    pub mediainfo_path: String,

    /// Whether bridge library aji.dll is available
    pub aji_available: bool,
    /// Whether TensorRT plugin aji_trt.dll is available
    pub aji_trt_available: bool,
    /// Whether DirectML plugin aji_dml.dll is available
    pub aji_dml_available: bool,
    /// Whether TensorRT runtime (nvinfer_11.dll or trtexec.exe) is available
    pub tensorrt_available: bool,
    /// Whether DirectML runtime (DirectML.dll or onnxruntime.dll) is available
    pub directml_available: bool,
    /// Number of available ONNX models in models/onnx
    pub models_count: usize,
    /// Number of compiled TensorRT .engine files
    pub compiled_engines_count: usize,

    /// GPU name
    pub gpu_name: String,
    /// GPU vendor (NVIDIA, AMD, Intel, etc.)
    pub gpu_vendor: String,
    /// Dedicated VRAM size in megabytes
    pub gpu_vram_mb: u64,
    /// Compute SM architecture (e.g., "sm120", "sm89", "sm86")
    pub gpu_sm_arch: String,
    /// Recommended inference backend ("TensorRT" or "DirectML")
    pub gpu_recommended_backend: String,
    /// TensorRT hardware acceleration support
    pub gpu_supports_tensorrt: bool,

    /// Explorer context menu registration status
    pub context_menu_registered: bool,
    /// Operating system name
    pub os_name: String,
    /// WebView2 Runtime version (critical for Tauri)
    #[serde(default)]
    pub webview2_version: String,
    /// Windows build number (e.g., "22631")
    #[serde(default)]
    pub os_build: String,
    /// Free / total space on the player's drive, MB
    #[serde(default)]
    pub disk_free_mb: u64,
    #[serde(default)]
    pub disk_total_mb: u64,
    /// Fonts: bundled / user-installed
    #[serde(default)]
    pub fonts_builtin: usize,
    #[serde(default)]
    pub fonts_custom: usize,
    /// Whether the player directory is writable
    #[serde(default)]
    pub exe_dir_writable: bool,
    /// Contract version of the aji inference bridge
    #[serde(default)]
    pub aji_version: String,
    /// Whether libmpv-2.dll differs from the packaged build hash
    #[serde(default)]
    pub player_update_required: bool,
    /// Whether TensorRT runtime stamp matches the current contract and GPU SM
    #[serde(default)]
    pub tensorrt_valid: bool,
    /// Whether TensorRT builder supports the detected GPU SM architecture
    #[serde(default)]
    pub tensorrt_sm_supported: bool,
    /// Whether DirectML runtime stamp matches the current contract
    #[serde(default)]
    pub directml_valid: bool,
    /// Path to configuration directory (config/)
    #[serde(default)]
    pub config_dir: String,
    /// Path to ONNX models directory (models/onnx/)
    #[serde(default)]
    pub models_dir: String,
    /// Path to AI inference libraries directory (inference/)
    #[serde(default)]
    pub inference_dir: String,
    /// Active logs directory
    #[serde(default)]
    pub logs_dir: String,
    /// Whether logs are currently written to a fallback directory
    #[serde(default)]
    pub logs_fallback_active: bool,
}

/// Searches standard locations for the libmpv library path.
fn find_libmpv_dll(root: &Path) -> Option<PathBuf> {
    let candidates = [
        root.join("libmpv-2.dll"),
        root.join("mpv-2.dll"),
        root.join("resources").join("libmpv-2.dll"),
        root.join("src-tauri").join("binaries").join("libmpv-2.dll"),
        root.join("src-tauri").join("libmpv-2.dll"),
        root.join("Portable-L-MPV").join("libmpv-2.dll"),
        PathBuf::from("libmpv-2.dll"),
    ];
    candidates.into_iter().find(|p| p.is_file())
}

static HAS_ANIMEJANAI_FILTER: std::sync::OnceLock<bool> = std::sync::OnceLock::new();

fn slice_contains_marker(haystack: &[u8], needle: &[u8], anchor_offset: usize) -> bool {
    if haystack.len() < needle.len() || needle.is_empty() || anchor_offset >= needle.len() {
        return false;
    }
    let anchor = needle[anchor_offset];
    let tail_len = needle.len() - anchor_offset;
    let mut search_from = anchor_offset;
    while search_from + tail_len <= haystack.len() {
        let Some(rel_idx) = haystack[search_from..=haystack.len() - tail_len]
            .iter()
            .position(|&b| b == anchor)
        else {
            return false;
        };
        let anchor_pos = search_from + rel_idx;
        let start = anchor_pos - anchor_offset;
        if &haystack[start..start + needle.len()] == needle {
            return true;
        }
        search_from = anchor_pos + 1;
    }
    false
}

fn scan_reader_for_marker(
    reader: &mut impl std::io::Read,
    needle: &[u8],
    anchor_offset: usize,
    chunk_size: usize,
) -> bool {
    if needle.is_empty() || chunk_size == 0 || anchor_offset >= needle.len() {
        return false;
    }
    let overlap = needle.len() - 1;
    let mut buf = vec![0u8; chunk_size + overlap];
    let mut carry = 0usize;
    while let Ok(n) = reader.read(&mut buf[carry..]) {
        if n == 0 {
            break;
        }
        let total = carry + n;
        if slice_contains_marker(&buf[..total], needle, anchor_offset) {
            return true;
        }
        carry = overlap.min(total);
        buf.copy_within(total - carry..total, 0);
    }
    false
}

/// Checks for the vf_animejanai binary marker in libmpv-2.dll without per-chunk heap allocations.
fn check_libmpv_has_animejanai(dll_path: Option<&Path>) -> bool {
    *HAS_ANIMEJANAI_FILTER.get_or_init(|| {
        let Some(path) = dll_path else {
            return false;
        };
        let Ok(mut file) = std::fs::File::open(path) else {
            return false;
        };
        scan_reader_for_marker(&mut file, b"animejanai", 5, 256 * 1024)
    })
}

/// Collects diagnostic information about libmpv.
fn collect_libmpv_diagnostics(
    root: &Path,
    mpv: &crate::mpv_manager::MpvManager,
) -> (bool, String, bool, String) {
    let libmpv_found = find_libmpv_dll(root);
    let libmpv_available = libmpv_found.is_some();
    let libmpv_path = libmpv_found
        .as_ref()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|| "missing".to_string());
    let libmpv_has_animejanai = check_libmpv_has_animejanai(libmpv_found.as_deref());
    let libmpv_version = mpv
        .get_property_string("mpv-version")
        .unwrap_or_else(|_| {
            if libmpv_available {
                "active_fallback".to_string()
            } else {
                "not_loaded".to_string()
            }
        });
    (libmpv_available, libmpv_version, libmpv_has_animejanai, libmpv_path)
}

struct InferenceDiagnostics {
    aji_available: bool,
    aji_trt_available: bool,
    aji_dml_available: bool,
    tensorrt_available: bool,
    directml_available: bool,
    models_count: usize,
    compiled_engines_count: usize,
}

struct RuntimeValidity {
    aji_version: String,
    player_update_required: bool,
    tensorrt_valid: bool,
    tensorrt_sm_supported: bool,
    directml_valid: bool,
}

/// Collects details about inference components, plugins, and ONNX models.
fn collect_inference_diagnostics() -> InferenceDiagnostics {
    let inf_dir = crate::upscale::get_inference_dir();
    let aji_available = inf_dir.join("aji.dll").is_file();
    let aji_trt_available = inf_dir.join("aji_trt.dll").is_file();
    let aji_dml_available = inf_dir.join("aji_dml.dll").is_file();
    let tensorrt_available =
        inf_dir.join("nvinfer_11.dll").is_file() || inf_dir.join("trtexec.exe").is_file();
    let directml_available =
        inf_dir.join("DirectML.dll").is_file() || inf_dir.join("onnxruntime.dll").is_file();

    let models_dir = crate::upscale::get_models_dir();
    let models_count = count_files_with_extension(&models_dir, "onnx");
    let compiled_engines_count = count_files_with_extension(&models_dir, "engine");

    InferenceDiagnostics {
        aji_available,
        aji_trt_available,
        aji_dml_available,
        tensorrt_available,
        directml_available,
        models_count,
        compiled_engines_count,
    }
}

fn count_files_with_extension(dir: &Path, ext: &str) -> usize {
    std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .filter(|e| e.path().extension().is_some_and(|v| v.eq_ignore_ascii_case(ext)))
                .count()
        })
        .unwrap_or(0)
}

fn collect_runtime_validity(
    root: &Path,
    gpu: &crate::upscale::GpuHardwareInfo,
    inf: &InferenceDiagnostics,
) -> RuntimeValidity {
    let player_update_required = !crate::upscale::compatibility::native_matches_package(root);
    let tensorrt_sm_supported = !gpu.supports_tensorrt
        || crate::upscale::compatibility::runtime_supports_gpu_sm(root, &gpu.sm_architecture);
    let tensorrt_valid = inf.tensorrt_available
        && inf.aji_available
        && inf.aji_trt_available
        && !player_update_required
        && crate::upscale::compatibility::runtime_current(root, "TensorRT")
        && tensorrt_sm_supported;
    let directml_valid = inf.directml_available
        && inf.aji_available
        && inf.aji_dml_available
        && !player_update_required
        && crate::upscale::compatibility::runtime_current(root, "DirectML");
    let aji_version = if inf.aji_available {
        read_contract_aji_version()
    } else {
        String::new()
    };

    RuntimeValidity {
        aji_version,
        player_update_required,
        tensorrt_valid,
        tensorrt_sm_supported,
        directml_valid,
    }
}

#[derive(Clone)]
struct CachedFfmpegDiagnostics {
    stamp: (PathBuf, Option<std::time::SystemTime>, u64),
    result: (bool, String, String),
}

static FFMPEG_DIAG_CACHE: std::sync::OnceLock<std::sync::Mutex<Option<CachedFfmpegDiagnostics>>> =
    std::sync::OnceLock::new();

/// Collects diagnostic information about the FFmpeg utility, caching successful resolved-binary probes by file stamp.
fn get_ffmpeg_diagnostics(root: &Path) -> (bool, String, String) {
    let candidates = [
        root.join("ffmpeg.exe"),
        root.join("resources").join("ffmpeg.exe"),
        root.join("src-tauri").join("binaries").join("ffmpeg.exe"),
        root.join("Portable-L-MPV").join("ffmpeg.exe"),
        PathBuf::from("ffmpeg.exe"),
    ];

    let found_path = candidates.into_iter().find(|p| p.is_file());
    let current_stamp = found_path.as_ref().and_then(|path| {
        std::fs::metadata(path)
            .ok()
            .map(|meta| (path.clone(), meta.modified().ok(), meta.len()))
    });

    let cache_mutex = FFMPEG_DIAG_CACHE.get_or_init(|| std::sync::Mutex::new(None));
    if let Some(ref stamp) = current_stamp {
        let guard = cache_mutex
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(cached) = guard.as_ref() {
            if &cached.stamp == stamp {
                return cached.result.clone();
            }
        }
    }

    let (exe_name, resolved_path) = match &found_path {
        Some(p) => (p.as_os_str(), p.display().to_string()),
        None => (std::ffi::OsStr::new("ffmpeg.exe"), "ffmpeg.exe (PATH)".to_string()),
    };

    let store_if_verified = |res: (bool, String, String)| -> (bool, String, String) {
        if let Some(ref stamp) = current_stamp {
            if res.0 && res.1 != "installed_unknown" {
                let mut guard = cache_mutex
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                *guard = Some(CachedFfmpegDiagnostics {
                    stamp: stamp.clone(),
                    result: res.clone(),
                });
            }
        }
        res
    };

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = std::process::Command::new(exe_name);
        cmd.arg("-version");
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        if let Ok(output) = crate::upscale::hardware::run_command_with_timeout(
            cmd,
            std::time::Duration::from_secs(2),
        ) {
            if output.status.success() {
                let text = String::from_utf8_lossy(&output.stdout);
                if let Some(line) = text.lines().next() {
                    return store_if_verified((true, line.trim().to_string(), resolved_path));
                }
            }
        }
    }

    #[cfg(not(windows))]
    {
        if let Ok(output) = std::process::Command::new(exe_name).arg("-version").output() {
            if output.status.success() {
                let text = String::from_utf8_lossy(&output.stdout);
                if let Some(line) = text.lines().next() {
                    return store_if_verified((true, line.trim().to_string(), resolved_path));
                }
            }
        }
    }

    if found_path.is_some() {
        (true, "installed_unknown".to_string(), resolved_path)
    } else {
        (false, "missing".to_string(), "missing".to_string())
    }
}

/// Command to retrieve full system diagnostics for the player, components, and environment.
#[tauri::command]
pub async fn get_system_diagnostics(
    state: State<'_, PlayerState>,
) -> Result<SystemDiagnosticsInfo, String> {
    let mpv = state.mpv.clone();
    tauri::async_runtime::spawn_blocking(move || collect_system_diagnostics(&mpv))
        .await
        .map_err(|e| format!("System diagnostics failed: {e}"))?
}

/// Reads the expected aji bridge version from the bundled dependency manifest.
fn read_contract_aji_version() -> String {
    serde_json::from_str::<serde_json::Value>(include_str!(
        "../../scripts/animejanai-dependencies.json"
    ))
    .ok()
    .and_then(|json| json.get("aji").and_then(|v| v.as_str()).map(str::to_string))
    .unwrap_or_default()
}

/// Normalizes Windows product name when registry still reports Windows 10 on build >= 22000.
fn normalize_windows_product_name(product: &str, build: &str) -> String {
    let build_num = build.trim().parse::<u32>().unwrap_or(0);
    if build_num >= 22000 && product.contains("Windows 10") {
        product.replacen("Windows 10", "Windows 11", 1)
    } else {
        product.to_string()
    }
}

fn collect_system_diagnostics(
    mpv: &crate::mpv_manager::MpvManager,
) -> Result<SystemDiagnosticsInfo, String> {
    let root = crate::upscale::get_app_root_dir();
    let app_version = env!("CARGO_PKG_VERSION").to_string();
    let app_arch = std::env::consts::ARCH.to_string();
    let app_exe_dir = root.display().to_string();
    let exe_dir_writable = check_dir_writable(&root);
    let logging_status = crate::logging::get_logging_status();
    let is_portable = exe_dir_writable
        && logging_status.configured_mode == "portable"
        && !logging_status.is_fallback_active;

    let (libmpv_available, libmpv_version, libmpv_has_animejanai, libmpv_path) =
        collect_libmpv_diagnostics(&root, mpv);

    let (ffmpeg_available, ffmpeg_version, ffmpeg_path) = get_ffmpeg_diagnostics(&root);

    let (mediainfo_available, mediainfo_version, mediainfo_path) =
        match crate::mediainfo::find_mediainfo_dll() {
            Ok(path) => {
                let ver = crate::mediainfo::get_mediainfo_version()
                    .unwrap_or_else(|_| "MediaInfo (C-API)".to_string());
                (true, ver, path.display().to_string())
            }
            Err(_) => (false, "missing".to_string(), "missing".to_string()),
        };

    let inf = collect_inference_diagnostics();
    let gpu = crate::upscale::detect_system_gpu();
    let gpu_vram_mb = gpu.vram_bytes / (1024 * 1024);
    let validity = collect_runtime_validity(&root, &gpu, &inf);

    let config_dir = root.join("config");
    if !config_dir.exists() {
        let _ = std::fs::create_dir_all(&config_dir);
    }
    let models_dir = crate::upscale::get_models_dir();
    let inference_dir = crate::upscale::get_inference_dir();

    let context_menu_registered = is_explorer_context_menu_registered().unwrap_or(false);
    let (os_name, os_build) = collect_os_diagnostics();
    let webview2_version = collect_webview2_version();
    let (disk_free_mb, disk_total_mb) = collect_disk_diagnostics(&root);
    let (fonts_builtin, fonts_custom) = collect_fonts_diagnostics(&root);

    Ok(SystemDiagnosticsInfo {
        app_version,
        app_arch,
        app_exe_dir,
        is_portable,
        libmpv_version,
        libmpv_available,
        libmpv_has_animejanai,
        libmpv_path,
        ffmpeg_version,
        ffmpeg_available,
        ffmpeg_path,
        mediainfo_version,
        mediainfo_available,
        mediainfo_path,
        aji_available: inf.aji_available,
        aji_trt_available: inf.aji_trt_available,
        aji_dml_available: inf.aji_dml_available,
        tensorrt_available: inf.tensorrt_available,
        directml_available: inf.directml_available,
        models_count: inf.models_count,
        compiled_engines_count: inf.compiled_engines_count,
        gpu_name: gpu.name,
        gpu_vendor: gpu.vendor,
        gpu_vram_mb,
        gpu_sm_arch: gpu.sm_architecture,
        gpu_recommended_backend: gpu.recommended_backend,
        gpu_supports_tensorrt: gpu.supports_tensorrt,
        context_menu_registered,
        os_name,
        webview2_version,
        os_build,
        disk_free_mb,
        disk_total_mb,
        fonts_builtin,
        fonts_custom,
        exe_dir_writable,
        aji_version: validity.aji_version,
        player_update_required: validity.player_update_required,
        tensorrt_valid: validity.tensorrt_valid,
        tensorrt_sm_supported: validity.tensorrt_sm_supported,
        directml_valid: validity.directml_valid,
        config_dir: config_dir.display().to_string(),
        models_dir: models_dir.display().to_string(),
        inference_dir: inference_dir.display().to_string(),
        logs_dir: logging_status.active_directory,
        logs_fallback_active: logging_status.is_fallback_active,
    })
}

/// OS name and build number from the registry (without extra dependencies).
fn collect_os_diagnostics() -> (String, String) {
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_LOCAL_MACHINE;
        use winreg::RegKey;
        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        if let Ok(cv) = hklm.open_subkey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion") {
            let product: String = cv.get_value("ProductName").unwrap_or_else(|_| "Windows".into());
            let build: String = cv
                .get_value::<String, _>("CurrentBuildNumber")
                .or_else(|_| cv.get_value::<u32, _>("CurrentBuildNumber").map(|n| n.to_string()))
                .unwrap_or_default();
            let normalized = normalize_windows_product_name(&product, &build);
            let arch = std::env::consts::ARCH;
            return (format!("{normalized} ({arch})"), build);
        }
    }
    ("Windows (x86_64)".to_string(), String::new())
}

/// WebView2 Runtime version from the EdgeUpdate registry.
fn collect_webview2_version() -> String {
    #[cfg(windows)]
    {
        use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
        use winreg::RegKey;
        // WebView2 client keys are registered in both hives.
        for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            let hk = RegKey::predef(root);
            if let Ok(clients) = hk.open_subkey("SOFTWARE\\Microsoft\\EdgeUpdate\\Clients") {
                for name in clients.enum_keys().flatten() {
                    // GUID Evergreen WebView2 Runtime: F3017226-FE2A-4295-8BDF-00C3A9A7E4C5
                    if !name.to_uppercase().contains("F3017226") {
                        continue;
                    }
                    if let Ok(app) = clients.open_subkey(&name) {
                        if let Ok(ver) = app.get_value::<String, _>("pv") {
                            if !ver.trim().is_empty() {
                                return ver;
                            }
                        }
                    }
                }
            }
        }
        // Fallback: installed Edge contains a compatible runtime.
        let hk = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(blink) = hk.open_subkey("SOFTWARE\\Microsoft\\Edge\\BLBeacon") {
            if let Ok(ver) = blink.get_value::<String, _>("version") {
                if !ver.trim().is_empty() {
                    return format!("{ver} (Edge)");
                }
            }
        }
    }
    // Localization is on the frontend (empty string -> "—") so Russian is not hardcoded in the API.
    "unknown".to_string()
}

/// Free / total space on the player directory's volume, MB.
fn collect_disk_diagnostics(root: &Path) -> (u64, u64) {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
        let wide: Vec<u16> = root.as_os_str().encode_wide().chain([0]).collect();
        let mut avail: u64 = 0;
        let mut total: u64 = 0;
        let mut free: u64 = 0;
        // SAFETY: pointers to local u64, wide stays alive until the call completes.
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                windows::core::PCWSTR(wide.as_ptr()),
                Some(&mut avail),
                Some(&mut total),
                Some(&mut free),
            )
        };
        if ok.is_ok() {
            return (free / (1024 * 1024), total / (1024 * 1024));
        }
    }
    (0, 0)
}

/// Counts bundled and user fonts next to the exe.
fn collect_fonts_diagnostics(root: &Path) -> (usize, usize) {
    const BUILTIN: [&str; 5] = [
        "Inter-Variable.ttf",
        "Outfit-Variable.ttf",
        "PlusJakartaSans-Variable.ttf",
        "Manrope-Variable.ttf",
        "JetBrainsMono-Variable.ttf",
    ];
    let mut builtin = 0usize;
    let mut custom = 0usize;
    if let Ok(entries) = std::fs::read_dir(root.join("fonts")) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let ext_ok = path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| matches!(
                    e.to_ascii_lowercase().as_str(),
                    "ttf" | "otf" | "woff" | "woff2"
                ));
            if !ext_ok {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if BUILTIN.contains(&name.as_str()) {
                builtin += 1;
            } else {
                custom += 1;
            }
        }
    }
    (builtin, custom)
}

fn check_dir_writable(root: &Path) -> bool {
    let probe = root.join(".lmpv-write-check.tmp");
    match std::fs::write(&probe, b"ok") {
        Ok(()) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// Opens an arbitrary player path in Explorer (only inside the application directory).
#[tauri::command]
pub fn open_path_in_explorer(path: String) -> Result<(), String> {
    let root = crate::upscale::get_app_root_dir();
    let target = PathBuf::from(&path);
    let resolved = if target.is_absolute() {
        target
    } else {
        root.join(target)
    };
    // Guard: do not escape outside the player directory and system paths.
    let canonical_root = root.canonicalize().unwrap_or(root.clone());
    let canonical_target = resolved.canonicalize().unwrap_or(resolved.clone());
    if !canonical_target.starts_with(&canonical_root) {
        return Err("Путь вне каталога плеера".into());
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(canonical_target)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        return Err("Только Windows".into());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_windows_product_name() {
        assert_eq!(
            normalize_windows_product_name("Windows 10 Pro", "22631"),
            "Windows 11 Pro"
        );
        assert_eq!(
            normalize_windows_product_name("Windows 10 Pro", "19045"),
            "Windows 10 Pro"
        );
        assert_eq!(
            normalize_windows_product_name("Windows 11 Home", "26100"),
            "Windows 11 Home"
        );
    }

    #[test]
    fn test_read_contract_aji_version_not_empty() {
        assert!(!read_contract_aji_version().is_empty());
    }
}

#[cfg(test)]
mod association_tests {
    use super::*;
    use std::collections::{BTreeMap, BTreeSet};

    #[derive(Default)]
    struct ExtEntry {
        default: Option<String>,
        open_with: BTreeSet<String>,
    }

    #[derive(Default)]
    struct InMemoryAssociationStore {
        entries: BTreeMap<String, ExtEntry>,
    }

    impl InMemoryAssociationStore {
        fn ext_with(&mut self, ext: &str, default: Option<&str>, open_with: &[&str]) {
            let entry = self.entries.entry(ext.to_string()).or_default();
            entry.default = default.map(str::to_string);
            for prog_id in open_with {
                entry.open_with.insert((*prog_id).to_string());
            }
        }

        fn default_of(&self, ext: &str) -> Option<&str> {
            self.entries.get(ext).and_then(|e| e.default.as_deref())
        }

        fn open_with_of(&self, ext: &str) -> Vec<String> {
            self.entries
                .get(ext)
                .map(|e| e.open_with.iter().cloned().collect())
                .unwrap_or_default()
        }
    }

    impl ExtensionAssociationStore for InMemoryAssociationStore {
        fn read_default(&self, ext: &str) -> Option<String> {
            self.entries.get(ext).and_then(|e| e.default.clone())
        }

        fn delete_default(&mut self, ext: &str) {
            if let Some(entry) = self.entries.get_mut(ext) {
                entry.default = None;
            }
        }

        fn add_open_with_progid(&mut self, ext: &str, prog_id: &str) -> std::io::Result<()> {
            self.entries
                .entry(ext.to_string())
                .or_default()
                .open_with
                .insert(prog_id.to_string());
            Ok(())
        }

        fn remove_open_with_progids(&mut self, ext: &str, prog_ids: &[&str]) -> bool {
            let Some(entry) = self.entries.get_mut(ext) else {
                return false;
            };
            for prog_id in prog_ids {
                entry.open_with.remove(*prog_id);
            }
            true
        }
    }

    #[test]
    fn offering_keeps_another_programs_default() {
        let mut store = InMemoryAssociationStore::default();
        store.ext_with(".ts", Some("VSCode.ts"), &["VSCode.ts"]);

        offer_for_extension(&mut store, ".ts", VIDEO_PROG_ID).unwrap();

        assert_eq!(store.default_of(".ts"), Some("VSCode.ts"));
        assert_eq!(store.open_with_of(".ts"), ["L-MPV.Video", "VSCode.ts"]);
    }

    #[test]
    fn offering_a_new_extension_sets_no_default() {
        let mut store = InMemoryAssociationStore::default();

        offer_for_extension(&mut store, ".flv", VIDEO_PROG_ID).unwrap();

        assert_eq!(store.default_of(".flv"), None);
        assert_eq!(store.open_with_of(".flv"), ["L-MPV.Video"]);
    }

    #[test]
    fn offer_then_withdraw_leaves_extension_intact() {
        let mut store = InMemoryAssociationStore::default();
        store.ext_with(".mp4", Some("VLC.mp4"), &["VLC.mp4", "SomePlayer.mp4"]);

        offer_for_extension(&mut store, ".mp4", VIDEO_PROG_ID).unwrap();
        assert!(withdraw_from_extension(&mut store, ".mp4"));

        assert_eq!(store.default_of(".mp4"), Some("VLC.mp4"));
        assert_eq!(store.open_with_of(".mp4"), ["SomePlayer.mp4", "VLC.mp4"]);
    }

    #[test]
    fn withdrawing_clears_legacy_lmpv_default() {
        let mut store = InMemoryAssociationStore::default();
        store.ext_with(".mp3", Some("L-MPV.Audio"), &["L-MPV.Audio", "VLC.mp3"]);

        assert!(withdraw_from_extension(&mut store, ".mp3"));

        assert_eq!(store.default_of(".mp3"), None);
        assert_eq!(store.open_with_of(".mp3"), ["VLC.mp3"]);
    }

    #[test]
    fn withdrawing_unregistered_extension_is_noop() {
        let mut store = InMemoryAssociationStore::default();

        assert!(!withdraw_from_extension(&mut store, ".wma"));
        assert!(!store.entries.contains_key(".wma"));
    }

    #[test]
    fn listed_extensions_are_valid_dotted_names() {
        for ext in VIDEO_EXTENSIONS.iter().chain(AUDIO_EXTENSIONS.iter()) {
            assert!(ext.starts_with('.') && ext.len() > 1, "{ext}");
            assert!(!ext.contains(['\\', '/', ' ']), "{ext}");
        }
    }

    #[test]
    fn marker_scanner_detects_all_alignments_and_chunk_boundaries() {
        for pad_len in 0..=32 {
            let mut payload = vec![b'_'; pad_len];
            payload.extend_from_slice(b"animej");
            payload.extend_from_slice(b"zzzzanimejana");
            payload.extend_from_slice(b"_animejanai_tail");

            for chunk_size in [10, 11, 16, 32, 64] {
                let mut cursor = std::io::Cursor::new(&payload);
                assert!(
                    scan_reader_for_marker(&mut cursor, b"animejanai", 5, chunk_size),
                    "pad_len={pad_len}, chunk_size={chunk_size}"
                );
            }
        }

        let negative = b"animej_animejana_anxmejanai_jjjjjjjjjj";
        for chunk_size in [10, 13, 32] {
            let mut cursor = std::io::Cursor::new(&negative[..]);
            assert!(!scan_reader_for_marker(&mut cursor, b"animejanai", 5, chunk_size));
        }
    }
}
