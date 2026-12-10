//! Management of settings presets, context menu layout,
//! and auxiliary file read/write operations.
//!
//! Presets are stored as individual JSON files in `config/presets/`.

use super::types::get_config_dir;

// ─── Preset Utilities ────────────────────────────────────

/// Sanitizes a preset name for safe use as a Windows filename.
fn sanitize_filename(name: &str) -> String {
    let invalid_chars =
        ['\\', '/', ':', '*', '?', '"', '<', '>', '|'];
    let mut clean: String = name
        .chars()
        .map(|c| {
            if invalid_chars.contains(&c)
                || c.is_control()
            {
                '_'
            } else {
                c
            }
        })
        .collect();
    clean = clean.trim().trim_matches('.').to_string();
    if clean.is_empty() {
        clean = "preset".to_string();
    }
    clean
}

/// Returns the absolute path to the portable config/presets/ directory.
fn get_presets_dir(
) -> Result<std::path::PathBuf, String> {
    let dir = get_config_dir()?.join("presets");
    if !dir.exists() {
        std::fs::create_dir_all(&dir).map_err(|e| {
            format!(
                "Не удалось создать папку пресетов {}: {}",
                dir.display(), e
            )
        })?;
    }
    Ok(dir)
}

/// Automatically migrates legacy config/presets.json into individual config/presets/<name>.json files.
fn migrate_legacy_presets_if_needed(
    presets_dir: &std::path::Path,
) {
    if let Some(config_dir) = presets_dir.parent() {
        let legacy_file =
            config_dir.join("presets.json");
        if legacy_file.is_file() {
            let mut migrated = 0usize;
            match std::fs::read_to_string(&legacy_file) {
                Ok(content) => match serde_json::from_str::<
                    serde_json::Value,
                >(&content)
                {
                    Ok(parsed) => {
                        if let Some(list) = parsed.as_array()
                        {
                            for item in list {
                                if let Some(name) = item
                                    .get("name")
                                    .and_then(|n| n.as_str())
                                {
                                    let safe_name =
                                        sanitize_filename(
                                            name,
                                        );
                                    let file_path =
                                        presets_dir.join(
                                            format!(
                                                "{safe_name}\
                                                 .json"
                                            ),
                                        );
                                    if !file_path.exists() {
                                        if let Ok(
                                            item_str,
                                        ) = serde_json::to_string_pretty(item) {
                                            match super::types::write_atomic(&file_path, item_str.as_bytes(), false) {
                                                Ok(()) => migrated += 1,
                                                Err(e) => crate::logging::log_warn(
                                                    "presets",
                                                    &format!("не удалось перенести пресет {name} при миграции: {e}"),
                                                ),
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    Err(e) => crate::logging::log_warn(
                        "presets",
                        &format!(
                            "не удалось разобрать legacy {} при миграции: {e}",
                            legacy_file.display()
                        ),
                    ),
                },
                Err(e) => crate::logging::log_warn(
                    "presets",
                    &format!(
                        "не удалось прочитать legacy {} при миграции: {e}",
                        legacy_file.display()
                    ),
                ),
            }
            if migrated == 0 {
                crate::logging::log_warn(
                    "presets",
                    &format!(
                        "миграция legacy {} не перенесла ни одного пресета",
                        legacy_file.display()
                    ),
                );
            }
            // Delete the legacy monolithic file after successful migration
            let _ =
                std::fs::remove_file(&legacy_file);
        }
    }
}

// ─── Preset IPC Commands ─────────────────────────────────

/// Reads all saved settings presets from config/presets/.
///
/// Scans all *.json files, reads them, and returns them as a combined JSON array.
#[tauri::command]
pub fn get_settings_presets() -> Result<String, String> {
    let presets_dir = get_presets_dir()?;
    migrate_legacy_presets_if_needed(&presets_dir);

    let mut presets = Vec::new();
    if let Ok(entries) =
        std::fs::read_dir(&presets_dir)
    {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file()
                && path
                    .extension()
                    .and_then(|ext| ext.to_str())
                    == Some("json")
            {
                if let Ok(content) =
                    std::fs::read_to_string(&path)
                {
                    if let Ok(val) =
                        serde_json::from_str::<
                            serde_json::Value,
                        >(
                            &content
                        )
                    {
                        presets.push(val);
                    } else {
                        crate::logging::log_warn_throttled(
                            "presets",
                            &format!("пропущен повреждённый пресет {}: ошибка разбора JSON", path.display()),
                            300,
                        );
                    }
                } else {
                    crate::logging::log_warn_throttled(
                        "presets",
                        &format!("не удалось прочитать файл пресета {}", path.display()),
                        300,
                    );
                }
            }
        }
    }

    presets.sort_by(|a, b| {
        let a_time = a
            .get("updatedAt")
            .or_else(|| a.get("createdAt"))
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let b_time = b
            .get("updatedAt")
            .or_else(|| b.get("createdAt"))
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        b_time.cmp(&a_time)
    });

    serde_json::to_string(&presets).map_err(|e| {
        format!(
            "Ошибка сериализации списка пресетов: {e}"
        )
    })
}

/// Saves a preset list: each preset is written to its own config/presets/<name>.json file.
#[tauri::command]
pub fn save_settings_presets(
    presets_json: String,
) -> Result<(), String> {
    let presets_dir = get_presets_dir()?;
    let list = serde_json::from_str::<Vec<serde_json::Value>>(
        &presets_json,
    )
    .map_err(|e| {
        format!(
            "Некорректный JSON списка пресетов: {}",
            e
        )
    })?;
    let mut active_files =
        std::collections::HashSet::new();

    for item in &list {
        let name = item
            .get("name")
            .and_then(|value| value.as_str())
            .ok_or_else(|| {
                "Пресет без поля name".to_string()
            })?;
        let file_name = format!(
            "{}.json", sanitize_filename(name)
        );
        let file_path = presets_dir.join(&file_name);
        let item_json =
            serde_json::to_string_pretty(item)
                .map_err(|e| e.to_string())?;
        super::types::write_atomic(&file_path, item_json.as_bytes(), false)
            .map_err(|e| {
                format!(
                    "Не удалось сохранить пресет {}: {}",
                    file_path.display(), e
                )
            })?;
        active_files.insert(file_name);
    }

    if let Ok(entries) = std::fs::read_dir(&presets_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(file_name) = path
                .file_name()
                .and_then(|value| value.to_str())
            else {
                continue;
            };
            if file_name.ends_with(".json")
                && !active_files.contains(file_name)
            {
                match std::fs::remove_file(&path) {
                    Ok(()) => {}
                    Err(error)
                        if error.kind()
                            == std::io::ErrorKind::NotFound => {}
                    Err(error) => {
                        return Err(format!(
                            "Не удалось удалить пресет {}: {}",
                            path.display(), error
                        ));
                    }
                }
            }
        }
    }

    Ok(())
}

/// Saves an individual preset to its own config/presets/<name>.json file.
#[tauri::command]
pub fn save_single_preset(
    file_name: String,
    preset_json: String,
) -> Result<String, String> {
    let presets_dir = get_presets_dir()?;
    let safe_name = sanitize_filename(&file_name);
    let target_path =
        presets_dir.join(format!("{safe_name}.json"));

    super::types::write_atomic(&target_path, preset_json.as_bytes(), false).map_err(
        |e| {
            format!(
                "Ошибка записи файла пресета {:?}: {e}",
                target_path
            )
        },
    )?;

    Ok(safe_name)
}

/// Deletes a preset file from config/presets/<name>.json.
#[tauri::command]
pub fn delete_preset_file(
    file_name: String,
) -> Result<(), String> {
    let presets_dir = get_presets_dir()?;
    let safe_name = sanitize_filename(&file_name);
    let target_path =
        presets_dir.join(format!("{safe_name}.json"));

    if target_path.exists() {
        std::fs::remove_file(&target_path).map_err(
            |e| {
                format!(
                    "Ошибка удаления файла \
                     пресета {:?}: {e}",
                    target_path
                )
            },
        )?;
    }
    Ok(())
}

/// Renames a preset file in config/presets/.
#[tauri::command]
pub fn rename_preset_file(
    old_name: String,
    new_name: String,
) -> Result<String, String> {
    let presets_dir = get_presets_dir()?;
    let safe_old = sanitize_filename(&old_name);
    let safe_new = sanitize_filename(&new_name);
    let old_path =
        presets_dir.join(format!("{safe_old}.json"));
    let new_path =
        presets_dir.join(format!("{safe_new}.json"));

    if old_path.exists() && old_path != new_path {
        std::fs::rename(&old_path, &new_path).map_err(
            |e| {
                format!(
                    "Ошибка переименования файла \
                     пресета: {e}"
                )
            },
        )?;
    }
    Ok(safe_new)
}

/// Opens config/presets/ folder in Windows Explorer.
#[tauri::command]
pub fn open_presets_folder() -> Result<(), String> {
    let dir = get_presets_dir()?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| {
                format!(
                    "Не удалось открыть папку пресетов \
                     в Проводнике: {e}"
                )
            })?;
    }
    Ok(())
}

// ─── Auxiliary IO ────────────────────────────────────────

/// Writes arbitrary bytes to the specified path for dialog export.
fn write_bytes_to_path(path: &str, bytes: &[u8]) -> Result<(), String> {
    let p = std::path::Path::new(path);
    super::types::write_atomic(p, bytes, false).map_err(|e| {
        format!("Ошибка записи файла по пути {path}: {e}")
    })
}

/// Writes a text/JSON file to the specified path (for native export).
#[tauri::command]
pub fn write_text_file(
    path: String,
    content: String,
) -> Result<(), String> {
    write_bytes_to_path(&path, content.as_bytes())
}

/// Writes a binary file (e.g., PNG) to the specified path (for native export).
#[tauri::command]
pub fn write_binary_file(
    path: String,
    bytes: Vec<u8>,
) -> Result<(), String> {
    write_bytes_to_path(&path, &bytes)
}

/// Reads text file contents from the specified path (for native preset import).
#[tauri::command]
pub fn read_text_file(
    path: String,
) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| {
        format!(
            "Ошибка чтения файла по пути {path}: {e}"
        )
    })
}

// ─── Context Menu Layout ─────────────────────────────────

/// Reads context menu layout from portable config/context_menu.json.
#[tauri::command]
pub fn get_context_menu_layout() -> Result<String, String>
{
    let config_dir = get_config_dir()?;
    let layout_file =
        config_dir.join("context_menu.json");
    if layout_file.is_file() {
        std::fs::read_to_string(&layout_file).map_err(
            |e| {
                format!(
                    "Ошибка чтения \
                     config/context_menu.json: {e}"
                )
            },
        )
    } else {
        Ok(String::new())
    }
}

/// Saves context menu layout to portable config/context_menu.json.
#[tauri::command]
pub fn save_context_menu_layout(
    layout_json: String,
) -> Result<(), String> {
    let config_dir = get_config_dir()?;
    let layout_file =
        config_dir.join("context_menu.json");
    super::types::write_atomic(&layout_file, layout_json.as_bytes(), true).map_err(
        |e| {
            format!(
                "Ошибка сохранения \
                 config/context_menu.json: {e}"
            )
        },
    )
}
