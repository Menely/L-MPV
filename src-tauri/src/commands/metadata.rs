//! IPC-команда для быстрого извлечения метаданных и обложек медиафайлов.

use crate::metadata::{extract_metadata, MediaMetadataInfo, MetadataExtractOptions};
use std::path::Path;

/// Возвращает метаданные медиафайла (название, автор, альбом, обложка) через Lofty.
#[tauri::command]
pub async fn get_media_metadata(
    path: String,
    include_cover: Option<bool>,
) -> Result<MediaMetadataInfo, String> {
    tokio::task::spawn_blocking(move || {
        let file_path = Path::new(&path);
        let options = MetadataExtractOptions {
            include_cover: include_cover.unwrap_or(false),
            ..Default::default()
        };
        extract_metadata(file_path, &options)
    })
    .await
    .map_err(|e| format!("Ошибка потока извлечения метаданных: {e}"))
}
