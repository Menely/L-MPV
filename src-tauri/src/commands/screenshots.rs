//! IPC commands for the in-player screenshots gallery.
//!
//! Strictly operates within the configured `screenshot-directory` (real folder
//! hierarchy and image files), caching resized JPEG thumbnails under
//! `data/cache/screenshot_thumbs/` and serving them as binary IPC responses
//! to satisfy the strict `'self' data: blob:` CSP.

use super::types::{get_app_dir, AppSettings, PlayerState};
use fast_image_resize::{
    images::{TypedImage, TypedImageRef},
    pixels::U8x3,
    FilterType, ResizeAlg, ResizeOptions, Resizer,
};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::UNIX_EPOCH;
use tauri::State;

const MAX_SCAN_DEPTH: usize = 8;
const MAX_SCAN_FOLDERS: usize = 500;
const MAX_RECURSIVE_FILES: usize = 2000;
const DEFAULT_THUMB_WIDTH: u32 = 480;
const MIN_THUMB_WIDTH: u32 = 240;
const MAX_THUMB_WIDTH: u32 = 1440;
const THUMB_JPEG_QUALITY: u8 = 84;
const STAGE_JPEG_QUALITY: u8 = 90;
const THUMB_CACHE_SUBDIR: &str = "data/cache/screenshot_thumbs";
const MAX_DECODE_PIXELS: u64 = 16_384 * 16_384;
const MAX_DECODE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_THUMB_CACHE_FILES: usize = 2000;
const MAX_THUMB_CACHE_BYTES: u64 = 96 * 1024 * 1024;
const PRUNE_EVERY_N_WRITES: u64 = 64;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);
static CACHE_WRITE_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize)]
pub struct ScreenshotFolderNode {
    pub rel_path: String,
    pub parent_rel_path: Option<String>,
    pub name: String,
    pub direct_file_count: u32,
    pub total_file_count: u32,
    pub latest_modified_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScreenshotFileItem {
    pub rel_path: String,
    pub name: String,
    pub size_bytes: u64,
    pub modified_ms: u64,
    pub ext: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScreenshotsFolderSnapshot {
    pub root_path: String,
    pub root_name: String,
    pub current_rel_path: String,
    pub folders: Vec<ScreenshotFolderNode>,
    pub files: Vec<ScreenshotFileItem>,
    pub truncated_folders: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DeleteScreenshotsResult {
    pub deleted: Vec<String>,
    pub failed: Vec<String>,
}

fn is_supported_image(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "avif" | "gif" | "tif" | "tiff"
    )
}

fn is_hidden_or_link(meta: &fs::Metadata, name: &str) -> bool {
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

fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn normalize_rel_path(raw: &str) -> Result<PathBuf, String> {
    let cleaned = raw.replace('\\', "/");
    let trimmed = cleaned.trim().trim_matches('/');
    if trimmed.is_empty() {
        return Ok(PathBuf::new());
    }
    let mut out = PathBuf::new();
    for component in Path::new(trimmed).components() {
        match component {
            Component::Normal(part) => out.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("Недопустимый относительный путь".into());
            }
        }
    }
    Ok(out)
}

fn to_slash_string(path: &Path) -> String {
    path.components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn resolve_screenshots_root(state: &PlayerState) -> Result<PathBuf, String> {
    let mpv_dir = state
        .mpv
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

    let raw_path = match configured {
        Some(dir) => {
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

    raw_path
        .canonicalize()
        .map_err(|e| format!("Не удалось разрешить путь папки скриншотов: {e}"))
}

fn is_windows_reserved_name(name: &str) -> bool {
    let base = name
        .split('.')
        .next()
        .unwrap_or(name)
        .trim()
        .to_ascii_uppercase();
    matches!(
        base.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn sanitize_path_segment(raw: &str, max_chars: usize) -> String {
    let mut cleaned = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_control()
            || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
        {
            cleaned.push(' ');
        } else {
            cleaned.push(ch);
        }
    }
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut trimmed = collapsed
        .trim_matches(|c: char| c.is_whitespace() || matches!(c, '.' | '-' | '–' | '—' | '_' | ','))
        .to_string();

    if trimmed.chars().count() > max_chars {
        trimmed = trimmed.chars().take(max_chars).collect();
        trimmed = trimmed
            .trim_matches(|c: char| {
                c.is_whitespace() || matches!(c, '.' | '-' | '–' | '—' | '_' | ',')
            })
            .to_string();
    }

    if trimmed.is_empty() || is_windows_reserved_name(&trimmed) {
        return String::new();
    }
    trimmed
}

fn strip_brackets(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut square_depth: usize = 0;
    let mut paren_buf = String::new();
    let mut in_paren = false;

    for ch in input.chars() {
        match ch {
            '[' => {
                square_depth += 1;
            }
            ']' => {
                if square_depth > 0 {
                    square_depth -= 1;
                    out.push(' ');
                }
            }
            '(' if square_depth == 0 && !in_paren => {
                in_paren = true;
                paren_buf.clear();
            }
            ')' if in_paren => {
                in_paren = false;
                let lower = paren_buf.to_ascii_lowercase();
                let is_year_only = paren_buf.len() == 4
                    && paren_buf.chars().all(|c| c.is_ascii_digit())
                    && (1900..=2100).contains(&paren_buf.parse::<u32>().unwrap_or(0));
                let is_tech_tag = lower.contains("1080")
                    || lower.contains("2160")
                    || lower.contains("720")
                    || lower.contains("480")
                    || lower.contains("x264")
                    || lower.contains("x265")
                    || lower.contains("hevc")
                    || lower.contains("bdrip")
                    || lower.contains("bluray")
                    || lower.contains("web")
                    || lower.contains("hdr")
                    || lower.contains("flac")
                    || lower.contains("aac")
                    || lower.contains("10bit")
                    || lower.contains("8bit");
                if is_year_only || !is_tech_tag {
                    out.push('(');
                    out.push_str(&paren_buf);
                    out.push(')');
                } else {
                    out.push(' ');
                }
            }
            _ => {
                if square_depth > 0 {
                    continue;
                } else if in_paren {
                    paren_buf.push(ch);
                } else {
                    out.push(ch);
                }
            }
        }
    }
    if in_paren && !paren_buf.is_empty() {
        out.push('(');
        out.push_str(&paren_buf);
    }
    out
}

fn is_season_or_episode_token(token: &str) -> bool {
    let lower = token.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    // S01E02, S1E12, S01, S2
    if bytes.first() == Some(&b's') && bytes.len() >= 2 && bytes.len() <= 8 {
        let rest = &bytes[1..];
        let season_digits = rest.iter().take_while(|b| b.is_ascii_digit()).count();
        if (1..=2).contains(&season_digits) {
            let after_s = &rest[season_digits..];
            if after_s.is_empty() {
                return true;
            }
            if after_s.first() == Some(&b'e') {
                let ep_rest = &after_s[1..];
                let ep_digits = ep_rest.iter().take_while(|b| b.is_ascii_digit()).count();
                if (1..=4).contains(&ep_digits) {
                    return true;
                }
            }
        }
    }
    // 1x02, 12x04
    if let Some(x_pos) = lower.find('x') {
        let left = &lower[..x_pos];
        let right = &lower[x_pos + 1..];
        if !left.is_empty()
            && left.len() <= 2
            && left.chars().all(|c| c.is_ascii_digit())
            && !right.is_empty()
            && right.len() <= 3
            && right.chars().all(|c| c.is_ascii_digit())
        {
            return true;
        }
    }
    // EP01, E01, Episode, Серия, Сезон
    if let Some(num) = lower.strip_prefix("ep") {
        if !num.is_empty() && num.chars().take_while(|c| c.is_ascii_digit()).count() == num.len() {
            return true;
        }
    }
    if let Some(num) = lower.strip_prefix('e') {
        if num.len() >= 2
            && num.len() <= 4
            && num.chars().all(|c| c.is_ascii_digit())
        {
            return true;
        }
    }
    matches!(
        lower.as_str(),
        "episode" | "ep" | "season" | "ova" | "oad" | "sp" | "special" | "серия" | "сезон"
    )
}

fn is_release_tag_token(token: &str) -> bool {
    let lower = token.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "2160p"
            | "1440p"
            | "1080p"
            | "720p"
            | "576p"
            | "480p"
            | "4k"
            | "uhd"
            | "hdr"
            | "hdr10"
            | "hdr10+"
            | "dv"
            | "dovi"
            | "sdr"
            | "bluray"
            | "blu-ray"
            | "bdrip"
            | "bdremux"
            | "brrip"
            | "web-dl"
            | "webdl"
            | "webrip"
            | "hdtv"
            | "remux"
            | "x264"
            | "x265"
            | "h264"
            | "h265"
            | "h.264"
            | "h.265"
            | "hevc"
            | "av1"
            | "10bit"
            | "8bit"
            | "flac"
            | "aac"
            | "ac3"
            | "eac3"
            | "dts"
            | "truehd"
            | "atmos"
    )
}

fn clean_title_candidate(raw: &str) -> String {
    let unbracketed = strip_brackets(raw);
    let mut normalized = unbracketed.replace('_', " ");
    // Replace dots with spaces only for dot-separated release filenames (no spaces present).
    if !normalized.contains(' ') && normalized.matches('.').count() >= 2 {
        normalized = normalized.replace('.', " ");
    }

    let tokens: Vec<&str> = normalized.split_whitespace().collect();
    let mut kept: Vec<&str> = Vec::with_capacity(tokens.len());

    for (idx, token) in tokens.iter().enumerate() {
        let trimmed = token.trim_matches(|c: char| matches!(c, ',' | ';'));
        if idx > 0 {
            if is_season_or_episode_token(trimmed) || is_release_tag_token(trimmed) {
                break;
            }
            // Match anime episode separator pattern: "Title - 14" / "Title – 02v2"
            if matches!(tokens[idx - 1], "-" | "–" | "—") {
                let ep_core = trimmed
                    .split('v')
                    .next()
                    .unwrap_or(trimmed);
                let is_ep_num = !ep_core.is_empty()
                    && ep_core.len() <= 4
                    && ep_core
                        .chars()
                        .all(|c| c.is_ascii_digit() || c == '.');
                if is_ep_num {
                    // Remove trailing separator before the episode number.
                    kept.pop();
                    break;
                }
            }
        }
        kept.push(trimmed);
    }

    sanitize_path_segment(&kept.join(" "), 80)
}

/// Derives a safe subfolder name representing the media title for auto-organizing screenshots.
pub fn derive_title_folder_name(media_stem: &str, media_title: &str) -> String {
    let stem_clean = clean_title_candidate(media_stem);
    if !stem_clean.is_empty() {
        return stem_clean;
    }
    let stem_raw = sanitize_path_segment(media_stem, 80);
    if !stem_raw.is_empty() {
        return stem_raw;
    }
    let title_clean = clean_title_candidate(media_title);
    if !title_clean.is_empty() {
        return title_clean;
    }
    let title_raw = sanitize_path_segment(media_title, 80);
    if !title_raw.is_empty() {
        return title_raw;
    }
    "Unsorted".to_string()
}

fn next_free_screenshot_path(dir: &Path, stem: &str) -> PathBuf {
    let safe_stem = sanitize_path_segment(stem, 96);
    let base_stem = if safe_stem.is_empty() {
        "frame".to_string()
    } else {
        safe_stem
    };
    let prefix = format!("{base_stem}-");
    let mut max_index: u32 = 0;

    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if let Some(rest) = name.strip_prefix(&prefix) {
                if let Some(num_str) = rest.strip_suffix(".png") {
                    if let Ok(idx) = num_str.parse::<u32>() {
                        if idx > max_index {
                            max_index = idx;
                        }
                    }
                }
            }
        }
    }

    let mut next_idx = max_index.saturating_add(1).max(1);
    loop {
        let candidate = dir.join(format!("{base_stem}-{next_idx:04}.png"));
        if !candidate.exists() {
            return candidate;
        }
        next_idx = next_idx.saturating_add(1);
    }
}

/// Resolves `<screenshots_root>/<Title>/<stem>-NNNN.png`, creating the title subfolder if needed.
pub fn resolve_title_screenshot_path(
    state: &PlayerState,
) -> Result<PathBuf, String> {
    let root = resolve_screenshots_root(state)?;
    let stem = state
        .mpv
        .get_property_string("filename/no-ext")
        .unwrap_or_default();
    let media_title = state
        .mpv
        .get_property_string("media-title")
        .unwrap_or_default();
    let folder_name = derive_title_folder_name(&stem, &media_title);
    let target_dir = root.join(folder_name);
    fs::create_dir_all(&target_dir)
        .map_err(|e| format!("Не удалось создать подпапку для скриншотов: {e}"))?;
    let file_stem = if stem.trim().is_empty() {
        media_title.as_str()
    } else {
        stem.as_str()
    };
    let path = next_free_screenshot_path(&target_dir, file_stem);
    #[cfg(windows)]
    {
        Ok(PathBuf::from(strip_windows_verbatim(&path)))
    }
    #[cfg(not(windows))]
    {
        Ok(path)
    }
}

fn resolve_inside_root(root: &Path, rel_raw: &str) -> Result<(PathBuf, PathBuf), String> {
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

struct ScanState {
    folders: Vec<ScreenshotFolderNode>,
    truncated: bool,
}

fn scan_directory_tree(
    abs_dir: &Path,
    rel_dir: &Path,
    parent_rel: Option<String>,
    depth: usize,
    scan: &mut ScanState,
) {
    if depth >= MAX_SCAN_DEPTH || scan.folders.len() >= MAX_SCAN_FOLDERS {
        if depth >= MAX_SCAN_DEPTH {
            return;
        }
        scan.truncated = true;
        return;
    }

    let Ok(entries) = fs::read_dir(abs_dir) else {
        return;
    };

    let mut subdirs: Vec<(PathBuf, String, u64)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_dir() || is_hidden_or_link(&meta, &name) {
            continue;
        }
        subdirs.push((path, name, modified_ms(&meta)));
    }
    subdirs.sort_by_key(|a| a.1.to_lowercase());

    for (sub_abs, sub_name, dir_mtime) in subdirs {
        if scan.folders.len() >= MAX_SCAN_FOLDERS {
            scan.truncated = true;
            break;
        }
        let sub_rel = rel_dir.join(&sub_name);
        let sub_rel_str = to_slash_string(&sub_rel);

        let mut direct_count: u32 = 0;
        let mut latest_ms: u64 = dir_mtime;
        if let Ok(inner) = fs::read_dir(&sub_abs) {
            for item in inner.flatten() {
                let item_path = item.path();
                let item_name = item.file_name().to_string_lossy().into_owned();
                let Ok(item_meta) = fs::symlink_metadata(&item_path) else {
                    continue;
                };
                if item_meta.is_file()
                    && !is_hidden_or_link(&item_meta, &item_name)
                    && is_supported_image(&item_path)
                {
                    direct_count = direct_count.saturating_add(1);
                    let m = modified_ms(&item_meta);
                    if m > latest_ms {
                        latest_ms = m;
                    }
                }
            }
        }

        scan.folders.push(ScreenshotFolderNode {
            rel_path: sub_rel_str.clone(),
            parent_rel_path: parent_rel.clone(),
            name: sub_name,
            direct_file_count: direct_count,
            total_file_count: direct_count,
            latest_modified_ms: latest_ms,
        });

        scan_directory_tree(&sub_abs, &sub_rel, Some(sub_rel_str), depth + 1, scan);
    }
}

fn rollup_folder_metrics(folders: &mut [ScreenshotFolderNode]) {
    let mut index_by_path: HashMap<String, usize> = HashMap::with_capacity(folders.len());
    for (idx, folder) in folders.iter().enumerate() {
        index_by_path.insert(folder.rel_path.clone(), idx);
    }

    // Process deepest nodes first so counts and latest timestamps propagate accurately upward.
    let mut order: Vec<usize> = (0..folders.len()).collect();
    order.sort_by_key(|&i| std::cmp::Reverse(folders[i].rel_path.matches('/').count()));

    for idx in order {
        let Some(parent_key) = folders[idx].parent_rel_path.clone() else {
            continue;
        };
        let child_total = folders[idx].total_file_count;
        let child_latest = folders[idx].latest_modified_ms;
        if let Some(&parent_idx) = index_by_path.get(&parent_key) {
            folders[parent_idx].total_file_count =
                folders[parent_idx].total_file_count.saturating_add(child_total);
            if child_latest > folders[parent_idx].latest_modified_ms {
                folders[parent_idx].latest_modified_ms = child_latest;
            }
        }
    }
}

fn read_direct_files(abs_dir: &Path, rel_dir: &Path) -> Vec<ScreenshotFileItem> {
    let Ok(entries) = fs::read_dir(abs_dir) else {
        return Vec::new();
    };

    let mut files = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file() || is_hidden_or_link(&meta, &name) || !is_supported_image(&path) {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        files.push(ScreenshotFileItem {
            rel_path: to_slash_string(&rel_dir.join(&name)),
            name,
            size_bytes: meta.len(),
            modified_ms: modified_ms(&meta),
            ext,
        });
    }
    files
}

fn encode_thumbnail_jpeg(source_path: &Path, max_width: u32) -> Result<Vec<u8>, String> {
    let raw_file = fs::read(source_path)
        .map_err(|e| format!("Не удалось открыть изображение: {e}"))?;
    let mut reader = image::ImageReader::new(std::io::Cursor::new(raw_file))
        .with_guessed_format()
        .map_err(|e| format!("Не удалось определить формат изображения: {e}"))?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16_384);
    limits.max_image_height = Some(16_384);
    limits.max_alloc = Some(MAX_DECODE_BYTES);
    reader.limits(limits);
    let img = reader
        .decode()
        .map_err(|e| format!("Не удалось декодировать изображение: {e}"))?;

    let src_w = img.width();
    let src_h = img.height();
    if src_w == 0 || src_h == 0 || (src_w as u64) * (src_h as u64) > MAX_DECODE_PIXELS {
        return Err("Недопустимые размеры изображения".into());
    }

    let rgb = img.to_rgb8();
    let (dst_w, dst_h) = if src_w > max_width {
        let ratio = max_width as f64 / src_w as f64;
        (max_width, (src_h as f64 * ratio).round().max(1.0) as u32)
    } else {
        (src_w, src_h)
    };

    let quality = if max_width > 640 {
        STAGE_JPEG_QUALITY
    } else {
        THUMB_JPEG_QUALITY
    };
    let mut jpeg = Vec::with_capacity(if max_width > 640 { 160 * 1024 } else { 32 * 1024 });

    if dst_w != src_w || dst_h != src_h {
        let src_view = TypedImageRef::<U8x3>::from_buffer(src_w, src_h, rgb.as_raw())
            .map_err(|e| e.to_string())?;
        let mut dst_buf = vec![0u8; (dst_w as usize) * (dst_h as usize) * 3];
        {
            let mut dst_image = TypedImage::<U8x3>::from_buffer(dst_w, dst_h, &mut dst_buf)
                .map_err(|e| e.to_string())?;
            let options = ResizeOptions::new()
                .resize_alg(ResizeAlg::Convolution(FilterType::Bilinear))
                .use_alpha(false);
            let mut resizer = Resizer::new();
            resizer
                .resize_typed(&src_view, &mut dst_image, &options)
                .map_err(|e| e.to_string())?;
        }
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, quality)
            .encode(&dst_buf, dst_w, dst_h, image::ExtendedColorType::Rgb8)
            .map_err(|e| format!("Ошибка кодирования миниатюры: {e}"))?;
    } else {
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, quality)
            .encode(rgb.as_raw(), dst_w, dst_h, image::ExtendedColorType::Rgb8)
            .map_err(|e| format!("Ошибка кодирования миниатюры: {e}"))?;
    }
    Ok(jpeg)
}

fn write_cache_atomic(path: &Path, bytes: &[u8]) {
    let Some(parent) = path.parent() else {
        return;
    };
    if let Err(err) = fs::create_dir_all(parent) {
        crate::logging::log_warn(
            "screenshots-cache",
            &format!("Failed to create thumbnail cache directory: {err}"),
        );
        return;
    }
    if path.exists() {
        return;
    }
    let nonce = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("jpg.tmp-{}-{nonce}", std::process::id()));
    if let Err(err) = fs::write(&tmp, bytes) {
        crate::logging::log_warn(
            "screenshots-cache",
            &format!("Failed to write temporary thumbnail file: {err}"),
        );
        let _ = fs::remove_file(&tmp);
        return;
    }
    if let Err(err) = fs::rename(&tmp, path) {
        if !path.exists() {
            crate::logging::log_warn(
                "screenshots-cache",
                &format!("Failed to commit thumbnail file to cache: {err}"),
            );
        }
        let _ = fs::remove_file(&tmp);
        return;
    }
    let writes = CACHE_WRITE_COUNTER.fetch_add(1, Ordering::Relaxed);
    if writes.is_multiple_of(PRUNE_EVERY_N_WRITES) {
        prune_thumb_cache(parent);
    }
}

fn prune_thumb_cache(cache_dir: &Path) {
    let Ok(entries) = fs::read_dir(cache_dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, u64, u64)> = Vec::new();
    let mut total_bytes: u64 = 0;

    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let size = meta.len();
        total_bytes = total_bytes.saturating_add(size);
        files.push((path, size, modified_ms(&meta)));
    }

    if files.len() <= MAX_THUMB_CACHE_FILES && total_bytes <= MAX_THUMB_CACHE_BYTES {
        return;
    }

    files.sort_by_key(|(_, _, mtime)| *mtime);
    let mut remaining_files = files.len();
    for (path, size, _) in files {
        if remaining_files <= MAX_THUMB_CACHE_FILES && total_bytes <= MAX_THUMB_CACHE_BYTES {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            remaining_files = remaining_files.saturating_sub(1);
            total_bytes = total_bytes.saturating_sub(size);
        }
    }
}

#[cfg(windows)]
fn delete_paths_to_recycle_bin(paths: &[PathBuf]) -> Result<(), String> {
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

#[cfg(windows)]
fn strip_windows_verbatim(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(stripped) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{stripped}")
    } else if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        stripped.to_string()
    } else {
        raw.into_owned()
    }
}

fn read_recursive_files(
    root: &Path,
    folders: &[ScreenshotFolderNode],
) -> Vec<ScreenshotFileItem> {
    let mut files = read_direct_files(root, Path::new(""));
    for folder in folders {
        if files.len() >= MAX_RECURSIVE_FILES {
            break;
        }
        let rel_path = Path::new(&folder.rel_path);
        let abs_dir = root.join(rel_path);
        for item in read_direct_files(&abs_dir, rel_path) {
            if files.len() >= MAX_RECURSIVE_FILES {
                break;
            }
            files.push(item);
        }
    }
    files
}

/// Scans the configured screenshots folder hierarchy and images of `rel_path`
/// (or recursively across all subfolders when `recursive` is true).
#[tauri::command]
pub async fn get_screenshots_folder_snapshot(
    state: State<'_, PlayerState>,
    rel_path: Option<String>,
    recursive: Option<bool>,
) -> Result<ScreenshotsFolderSnapshot, String> {
    let root = resolve_screenshots_root(&state)?;
    let requested = rel_path.unwrap_or_default();
    let is_recursive = recursive.unwrap_or(false);

    tauri::async_runtime::spawn_blocking(move || {
        let mut scan = ScanState {
            folders: Vec::new(),
            truncated: false,
        };
        scan_directory_tree(&root, Path::new(""), None, 0, &mut scan);
        rollup_folder_metrics(&mut scan.folders);

        let (active_rel, active_abs) = if is_recursive {
            (PathBuf::new(), root.clone())
        } else {
            match resolve_inside_root(&root, &requested) {
                Ok((rel, abs)) if abs.is_dir() => (rel, abs),
                _ => (PathBuf::new(), root.clone()),
            }
        };

        let files = if is_recursive {
            read_recursive_files(&root, &scan.folders)
        } else {
            read_direct_files(&active_abs, &active_rel)
        };
        let root_name = root
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "screenshots".to_string());

        Ok(ScreenshotsFolderSnapshot {
            root_path: {
                #[cfg(windows)]
                {
                    strip_windows_verbatim(&root)
                }
                #[cfg(not(windows))]
                {
                    root.to_string_lossy().into_owned()
                }
            },
            root_name,
            current_rel_path: to_slash_string(&active_rel),
            folders: scan.folders,
            files,
            truncated_folders: scan.truncated,
        })
    })
    .await
    .map_err(|e| format!("Ошибка сканирования папки скриншотов: {e}"))?
}

/// Returns a resized JPEG thumbnail for an image inside the screenshots directory.
#[tauri::command]
pub async fn get_screenshot_thumbnail(
    state: State<'_, PlayerState>,
    rel_path: String,
    max_width: Option<u32>,
) -> Result<tauri::ipc::Response, String> {
    let root = resolve_screenshots_root(&state)?;
    let width = max_width
        .unwrap_or(DEFAULT_THUMB_WIDTH)
        .clamp(MIN_THUMB_WIDTH, MAX_THUMB_WIDTH);

    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let (_, canonical) = resolve_inside_root(&root, &rel_path)?;
        let meta = fs::metadata(&canonical)
            .map_err(|e| format!("Файл недоступен: {e}"))?;
        if !meta.is_file() || !is_supported_image(&canonical) {
            return Err("Неподдерживаемый файл изображения".into());
        }

        let mut hasher = blake3::Hasher::new();
        hasher.update(canonical.to_string_lossy().as_bytes());
        hasher.update(&[0]);
        hasher.update(&meta.len().to_le_bytes());
        hasher.update(&modified_ms(&meta).to_le_bytes());
        hasher.update(&width.to_le_bytes());
        let key = hasher.finalize().to_hex();

        let cache_path = get_app_dir()?
            .join(THUMB_CACHE_SUBDIR)
            .join(format!("{key}.jpg"));

        if let Ok(cached) = fs::read(&cache_path) {
            if !cached.is_empty() {
                return Ok(cached);
            }
        }

        let jpeg = encode_thumbnail_jpeg(&canonical, width)?;
        write_cache_atomic(&cache_path, &jpeg);
        Ok(jpeg)
    })
    .await
    .map_err(|e| format!("Ошибка генерации миниатюры: {e}"))??;

    Ok(tauri::ipc::Response::new(bytes))
}

/// Copies a full-resolution screenshot image from disk into the system clipboard.
#[tauri::command]
pub async fn copy_screenshot_to_clipboard(
    state: State<'_, PlayerState>,
    rel_path: String,
) -> Result<(), String> {
    let root = resolve_screenshots_root(&state)?;
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let (_, canonical) = resolve_inside_root(&root, &rel_path)?;
        if !canonical.is_file() || !is_supported_image(&canonical) {
            return Err("Неподдерживаемый файл изображения".into());
        }
        let mut reader = image::ImageReader::open(&canonical)
            .map_err(|e| format!("Не удалось открыть изображение: {e}"))?
            .with_guessed_format()
            .map_err(|e| format!("Не удалось определить формат: {e}"))?;
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(16_384);
        limits.max_image_height = Some(16_384);
        limits.max_alloc = Some(MAX_DECODE_BYTES);
        reader.limits(limits);
        let img = reader
            .decode()
            .map_err(|e| format!("Не удалось декодировать изображение: {e}"))?;
        let rgba = img.to_rgba8();
        let data = arboard::ImageData {
            width: rgba.width() as usize,
            height: rgba.height() as usize,
            bytes: std::borrow::Cow::Owned(rgba.into_raw()),
        };
        let mut clipboard = arboard::Clipboard::new()
            .map_err(|e| format!("Ошибка буфера обмена: {e}"))?;
        clipboard
            .set_image(data)
            .map_err(|e| format!("Ошибка копирования изображения: {e}"))?;
        Ok(())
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
    let root = resolve_screenshots_root(&state)?;
    tauri::async_runtime::spawn_blocking(move || -> Result<DeleteScreenshotsResult, String> {
        let mut resolved: Vec<(String, PathBuf)> = Vec::new();
        let mut failed: Vec<String> = Vec::new();

        for rel in rel_paths {
            match resolve_inside_root(&root, &rel) {
                Ok((_, abs)) if abs != root && abs.is_file() && is_supported_image(&abs) => {
                    resolved.push((rel, abs));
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
            delete_paths_to_recycle_bin(&abs_paths)?;
            let deleted = resolved.into_iter().map(|(r, _)| r).collect();
            Ok(DeleteScreenshotsResult { deleted, failed })
        }

        #[cfg(not(windows))]
        {
            let mut deleted = Vec::new();
            for (rel, abs) in resolved {
                match fs::remove_file(&abs) {
                    Ok(()) => deleted.push(rel),
                    Err(_) => failed.push(rel),
                }
            }
            Ok(DeleteScreenshotsResult { deleted, failed })
        }
    })
    .await
    .map_err(|e| format!("Ошибка удаления скриншотов: {e}"))?
}

/// Opens a screenshot file in the default OS image viewer.
#[tauri::command]
pub fn open_screenshot_in_viewer(
    state: State<'_, PlayerState>,
    rel_path: String,
) -> Result<(), String> {
    let root = resolve_screenshots_root(&state)?;
    let (_, canonical) = resolve_inside_root(&root, &rel_path)?;
    if !canonical.is_file() || !is_supported_image(&canonical) {
        return Err("Файл скриншота не найден".into());
    }

    #[cfg(windows)]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows::core::{w, PCWSTR};
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let clean = strip_windows_verbatim(&canonical);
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

/// Opens a directory or selects a screenshot file inside Windows Explorer.
#[tauri::command]
pub fn open_screenshot_in_explorer(
    state: State<'_, PlayerState>,
    rel_path: Option<String>,
    select_file: bool,
) -> Result<(), String> {
    let root = resolve_screenshots_root(&state)?;
    let requested = rel_path.unwrap_or_default();
    let (_, canonical) = if requested.trim().is_empty() {
        (PathBuf::new(), root.clone())
    } else {
        resolve_inside_root(&root, &requested)?
    };

    #[cfg(windows)]
    {
        let clean = strip_windows_verbatim(&canonical);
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
                    .unwrap_or_else(|| strip_windows_verbatim(&root))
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
        let _ = (canonical, select_file);
        Err("Поддерживается только в Windows".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derives_clean_title_folders_for_episodes_and_movies() {
        assert_eq!(
            derive_title_folder_name("[SubsPlease] Sousou no Frieren - 14 (1080p) [1234ABCD]", ""),
            "Sousou no Frieren"
        );
        assert_eq!(
            derive_title_folder_name("Arcane.S02E09.1080p.WEB-DL.x265", ""),
            "Arcane"
        );
        assert_eq!(
            derive_title_folder_name("Suzume.no.Tojimari.2022.2160p.UHD.BluRay", ""),
            "Suzume no Tojimari 2022"
        );
        assert_eq!(
            derive_title_folder_name("Evangelion 3.0+1.0 (2021) [BDRip 1080p]", ""),
            "Evangelion 3.0+1.0 (2021)"
        );
        assert_eq!(
            derive_title_folder_name("Атака титанов - 05 [1080p]", ""),
            "Атака титанов"
        );
        assert_eq!(
            derive_title_folder_name(
                "[Erai-raws] Ao no Hako Season 2 - 01 [1080p NF WEB-DL AVC EAC3][MultiSub][54AB16DB]",
                ""
            ),
            "Ao no Hako"
        );
        assert_eq!(
            derive_title_folder_name("Black Clover - s2 - [03]", ""),
            "Black Clover"
        );
        assert_eq!(
            derive_title_folder_name(
                "Romelia War Chronicle - s1 - [01] [Flowers Media] 4K",
                ""
            ),
            "Romelia War Chronicle"
        );
        assert_eq!(derive_title_folder_name("CON", ""), "Unsorted");
        assert_eq!(
            derive_title_folder_name("", "Fallback:Title*Demo?"),
            "Fallback Title Demo"
        );
    }

    #[test]
    fn increments_free_screenshot_index_without_overwrite() {
        let dir = std::env::temp_dir().join(format!("lmpv-shot-idx-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("Demo-0001.png"), b"a").unwrap();
        fs::write(dir.join("Demo-0003.png"), b"b").unwrap();

        let next = next_free_screenshot_path(&dir, "Demo");
        assert_eq!(next.file_name().unwrap().to_string_lossy(), "Demo-0004.png");
        let _ = fs::remove_dir_all(&dir);
    }
}
