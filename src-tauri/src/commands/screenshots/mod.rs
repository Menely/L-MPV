//! Modular IPC backend for the in-player screenshots gallery.
//!
//! Architecture of `commands/screenshots/`:
//! - `types.rs` — serializable DTO contracts and internal capture targets;
//! - `naming.rs` — pure title extraction, path sanitization, pattern matching, and non-overwriting numbering;
//! - `manifest.rs` — player-owned manifest (`data/screenshots_manifest.json`), O(1) index, one-time BFS, background persistence;
//! - `thumbs.rs` — streaming decoder, thread-local SIMD resizer, BLAKE3 disk cache + async writer;
//! - `shell.rs` — root resolution cache, sandbox traversal checks, clipboard, Recycle Bin, and Explorer/Viewer shell actions.

mod manifest;
mod naming;
mod shell;
mod thumbs;
pub mod types;

pub use manifest::{flush_screenshots_manifest, register_player_screenshot};
pub use naming::{
    derive_title_folder_name, resolve_title_screenshot_target,
    resolve_title_screenshot_target_for_mpv,
};
pub use types::{
    DeleteScreenshotsResult, ResolvedScreenshotTarget, ScreenshotFileItem, ScreenshotFolderNode,
    ScreenshotsFolderSnapshot,
};

use self::manifest::{
    compute_root_snapshot, is_file_tracked_for_root, is_folder_tracked_for_root,
    remove_deleted_from_manifest,
};
use self::naming::{is_supported_image, to_slash_string};
use self::shell::{
    copy_image_file_to_clipboard, open_file_in_viewer, open_path_in_explorer,
    resolve_inside_root, resolve_screenshots_root_from_mpv, strip_windows_verbatim,
};
use self::thumbs::{
    load_or_encode_thumbnail, DEFAULT_THUMB_WIDTH, MAX_THUMB_WIDTH, MIN_THUMB_WIDTH,
};
use crate::commands::types::PlayerState;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::State;

/// Scans and returns only folders and images created by L-MPV inside the
/// configured screenshots directory (using `data/screenshots_manifest.json`).
#[tauri::command]
pub async fn get_screenshots_folder_snapshot(
    state: State<'_, PlayerState>,
    rel_path: Option<String>,
    recursive: Option<bool>,
    force_refresh: Option<bool>,
) -> Result<ScreenshotsFolderSnapshot, String> {
    let mpv = Arc::clone(&state.mpv);
    let requested = rel_path.unwrap_or_default();
    let is_recursive = recursive.unwrap_or(false);
    let refresh = force_refresh.unwrap_or(false);

    tauri::async_runtime::spawn_blocking(move || -> Result<ScreenshotsFolderSnapshot, String> {
        let root = resolve_screenshots_root_from_mpv(&mpv)?;
        let (active_rel, folders, files, truncated_folders) =
            compute_root_snapshot(&root, &requested, is_recursive, refresh)?;

        let root_name = root
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "screenshots".to_string());

        Ok(ScreenshotsFolderSnapshot {
            root_path: strip_windows_verbatim(&root),
            root_name,
            current_rel_path: active_rel,
            folders,
            files,
            truncated_folders,
        })
    })
    .await
    .map_err(|e| format!("Ошибка сканирования папки скриншотов: {e}"))?
}

/// Returns a resized JPEG thumbnail for an image created by L-MPV.
#[tauri::command]
pub async fn get_screenshot_thumbnail(
    state: State<'_, PlayerState>,
    rel_path: String,
    max_width: Option<u32>,
) -> Result<tauri::ipc::Response, String> {
    let mpv = Arc::clone(&state.mpv);
    let width = max_width
        .unwrap_or(DEFAULT_THUMB_WIDTH)
        .clamp(MIN_THUMB_WIDTH, MAX_THUMB_WIDTH);

    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let root = resolve_screenshots_root_from_mpv(&mpv)?;
        load_or_encode_thumbnail(&root, &rel_path, width)
    })
    .await
    .map_err(|e| format!("Ошибка генерации миниатюры: {e}"))??;

    Ok(tauri::ipc::Response::new(bytes))
}

/// Copies a full-resolution L-MPV screenshot image from disk into the system clipboard.
#[tauri::command]
pub async fn copy_screenshot_to_clipboard(
    state: State<'_, PlayerState>,
    rel_path: String,
) -> Result<(), String> {
    let mpv = Arc::clone(&state.mpv);
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let root = resolve_screenshots_root_from_mpv(&mpv)?;
        let (rel, canonical) = resolve_inside_root(&root, &rel_path)?;
        let rel_slash = to_slash_string(&rel);
        if !is_file_tracked_for_root(&root, &rel_slash)? {
            return Err("Файл не принадлежит галерее плеера".into());
        }
        copy_image_file_to_clipboard(&canonical)
    })
    .await
    .map_err(|e| format!("Ошибка копирования в буфер: {e}"))?
}

/// Moves selected screenshots inside the screenshots directory to the Recycle Bin.
#[tauri::command]
pub async fn delete_screenshots(
    state: State<'_, PlayerState>,
    rel_paths: Vec<String>,
) -> Result<DeleteScreenshotsResult, String> {
    let mpv = Arc::clone(&state.mpv);
    tauri::async_runtime::spawn_blocking(move || -> Result<DeleteScreenshotsResult, String> {
        let root = resolve_screenshots_root_from_mpv(&mpv)?;
        let mut resolved: Vec<(String, PathBuf)> = Vec::new();
        let mut failed: Vec<String> = Vec::new();

        for rel in rel_paths {
            match resolve_inside_root(&root, &rel) {
                Ok((norm_rel, abs))
                    if abs != root
                        && abs.is_file()
                        && is_supported_image(&abs)
                        && is_file_tracked_for_root(&root, &to_slash_string(&norm_rel))
                            .unwrap_or(false) =>
                {
                    resolved.push((to_slash_string(&norm_rel), abs));
                }
                _ => failed.push(rel),
            }
        }

        if resolved.is_empty() {
            return Ok(DeleteScreenshotsResult {
                deleted: Vec::new(),
                failed,
            });
        }

        #[cfg(windows)]
        {
            let abs_paths: Vec<PathBuf> = resolved.iter().map(|(_, p)| p.clone()).collect();
            shell::delete_paths_to_recycle_bin(&abs_paths)?;
            let deleted: Vec<String> = resolved.into_iter().map(|(r, _)| r).collect();
            remove_deleted_from_manifest(&root, &deleted);
            Ok(DeleteScreenshotsResult { deleted, failed })
        }

        #[cfg(not(windows))]
        {
            let mut deleted = Vec::new();
            for (rel, abs) in resolved {
                match std::fs::remove_file(&abs) {
                    Ok(()) => deleted.push(rel),
                    Err(_) => failed.push(rel),
                }
            }
            remove_deleted_from_manifest(&root, &deleted);
            Ok(DeleteScreenshotsResult { deleted, failed })
        }
    })
    .await
    .map_err(|e| format!("Ошибка удаления скриншотов: {e}"))?
}

/// Opens a screenshot file in the default OS image viewer without blocking UI threads.
#[tauri::command]
pub async fn open_screenshot_in_viewer(
    state: State<'_, PlayerState>,
    rel_path: String,
) -> Result<(), String> {
    let mpv = Arc::clone(&state.mpv);
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let root = resolve_screenshots_root_from_mpv(&mpv)?;
        let (norm_rel, canonical) = resolve_inside_root(&root, &rel_path)?;
        if !is_file_tracked_for_root(&root, &to_slash_string(&norm_rel))? {
            return Err("Файл не принадлежит галерее плеера".into());
        }
        if !canonical.is_file() || !is_supported_image(&canonical) {
            return Err("Файл скриншота не найден".into());
        }
        open_file_in_viewer(&canonical)
    })
    .await
    .map_err(|e| format!("Ошибка запуска просмотрщика: {e}"))?
}

/// Opens a directory or selects a screenshot file inside Windows Explorer asynchronously.
#[tauri::command]
pub async fn open_screenshot_in_explorer(
    state: State<'_, PlayerState>,
    rel_path: Option<String>,
    select_file: bool,
) -> Result<(), String> {
    let mpv = Arc::clone(&state.mpv);
    let requested = rel_path.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let root = resolve_screenshots_root_from_mpv(&mpv)?;
        let canonical = if requested.trim().is_empty() {
            root.clone()
        } else {
            let (norm_rel, abs) = resolve_inside_root(&root, &requested)?;
            let slash = to_slash_string(&norm_rel);
            let tracked = if select_file && abs.is_file() {
                is_file_tracked_for_root(&root, &slash)?
            } else {
                is_folder_tracked_for_root(&root, &slash)?
            };
            if tracked {
                abs
            } else {
                root.clone()
            }
        };
        open_path_in_explorer(&root, &canonical, select_file)
    })
    .await
    .map_err(|e| format!("Ошибка запуска Проводника: {e}"))?
}
