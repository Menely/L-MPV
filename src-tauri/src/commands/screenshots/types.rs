//! Data transfer objects and internal target types for the screenshots gallery.

use serde::Serialize;
use std::path::PathBuf;

/// Tree node describing a player-owned screenshot subfolder.
#[derive(Debug, Clone, Serialize)]
pub struct ScreenshotFolderNode {
    pub rel_path: String,
    pub parent_rel_path: Option<String>,
    pub name: String,
    pub direct_file_count: u32,
    pub total_file_count: u32,
    pub latest_modified_ms: u64,
}

/// Metadata for a single player-created screenshot file.
#[derive(Debug, Clone, Serialize)]
pub struct ScreenshotFileItem {
    pub rel_path: String,
    pub name: String,
    pub size_bytes: u64,
    pub modified_ms: u64,
    pub ext: String,
}

/// Gallery snapshot returned to the frontend for the active directory or recursive view.
#[derive(Debug, Clone, Serialize)]
pub struct ScreenshotsFolderSnapshot {
    pub root_path: String,
    pub root_name: String,
    pub current_rel_path: String,
    pub folders: Vec<ScreenshotFolderNode>,
    pub files: Vec<ScreenshotFileItem>,
    pub truncated_folders: bool,
}

/// Summary of deleted vs failed paths from a recycle-bin deletion request.
#[derive(Debug, Clone, Serialize)]
pub struct DeleteScreenshotsResult {
    pub deleted: Vec<String>,
    pub failed: Vec<String>,
}

/// Concrete capture destination resolved before invoking mpv screenshot output.
#[derive(Debug, Clone)]
pub struct ResolvedScreenshotTarget {
    pub root: PathBuf,
    pub folder_rel_path: String,
    pub file_rel_path: String,
    pub abs_path: PathBuf,
}
