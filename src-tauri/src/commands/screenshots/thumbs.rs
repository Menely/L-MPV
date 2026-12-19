//! Streaming thumbnail decoding, SIMD resizing with reusable worker buffers,
//! BLAKE3 disk caching, and asynchronous cache persistence/pruning.

use super::manifest::is_file_tracked_for_root;
use super::naming::{is_supported_image, to_slash_string};
use super::shell::{modified_ms, resolve_inside_root, MAX_DECODE_ALLOC_BYTES};
use crate::commands::types::get_app_dir;
use fast_image_resize::{
    images::{TypedImage, TypedImageRef},
    pixels::U8x3,
    FilterType, ResizeAlg, ResizeOptions, Resizer,
};
use std::cell::RefCell;
use std::fs;
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, SyncSender, TrySendError};
use std::sync::OnceLock;
use std::thread;
use std::time::Duration;

pub(crate) const DEFAULT_THUMB_WIDTH: u32 = 480;
pub(crate) const MIN_THUMB_WIDTH: u32 = 240;
pub(crate) const MAX_THUMB_WIDTH: u32 = 1440;

const THUMB_JPEG_QUALITY: u8 = 84;
const STAGE_JPEG_QUALITY: u8 = 90;
const THUMB_CACHE_SUBDIR: &str = "data/cache/screenshot_thumbs";
const MAX_DECODE_PIXELS: u64 = 16_384 * 16_384;
const MAX_THUMB_CACHE_FILES: usize = 2000;
const MAX_THUMB_CACHE_BYTES: u64 = 96 * 1024 * 1024;
const PRUNE_EVERY_N_WRITES: u64 = 64;
const CACHE_QUEUE_CAPACITY: usize = 128;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);
static CACHE_WRITE_COUNTER: AtomicU64 = AtomicU64::new(0);
static CACHE_WRITER_TX: OnceLock<SyncSender<(PathBuf, Vec<u8>)>> = OnceLock::new();

thread_local! {
    static WORKER_RESIZER: RefCell<Resizer> = RefCell::new(Resizer::new());
}

fn cache_writer_sender() -> &'static SyncSender<(PathBuf, Vec<u8>)> {
    CACHE_WRITER_TX.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel::<(PathBuf, Vec<u8>)>(CACHE_QUEUE_CAPACITY);
        let builder = thread::Builder::new().name("lmpv-thumb-cache-io".into());
        if let Err(err) = builder.spawn(move || {
            for (path, bytes) in rx {
                write_cache_atomic(&path, &bytes);
            }
        }) {
            crate::logging::log_warn(
                "screenshots-cache",
                &format!("Failed to start thumbnail cache writer thread: {err}"),
            );
        }
        tx
    })
}

fn enqueue_cache_write(path: PathBuf, bytes: Vec<u8>) {
    match cache_writer_sender().try_send((path, bytes)) {
        Ok(()) => {}
        Err(TrySendError::Full(_)) => {
            // Bounded backpressure intentionally sheds non-critical cache writes during rapid bursts.
        }
        Err(TrySendError::Disconnected(_)) => {
            crate::logging::log_warn(
                "screenshots-cache",
                "Thumbnail cache writer channel closed unexpectedly",
            );
        }
    }
}

fn encode_thumbnail_jpeg(source_path: &Path, max_width: u32) -> Result<Vec<u8>, String> {
    let file = fs::File::open(source_path)
        .map_err(|e| format!("Не удалось открыть изображение: {e}"))?;
    let mut reader = image::ImageReader::new(BufReader::new(file))
        .with_guessed_format()
        .map_err(|e| format!("Не удалось определить формат изображения: {e}"))?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16_384);
    limits.max_image_height = Some(16_384);
    limits.max_alloc = Some(MAX_DECODE_ALLOC_BYTES);
    reader.limits(limits);
    let img = reader
        .decode()
        .map_err(|e| format!("Не удалось декодировать изображение: {e}"))?;

    let src_w = img.width();
    let src_h = img.height();
    if src_w == 0 || src_h == 0 || (src_w as u64) * (src_h as u64) > MAX_DECODE_PIXELS {
        return Err("Недопустимые размеры изображения".into());
    }

    let rgb = img.into_rgb8();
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
            WORKER_RESIZER.with(|cell| {
                cell.borrow_mut()
                    .resize_typed(&src_view, &mut dst_image, &options)
            })
            .map_err(|e| e.to_string())?;
        }
        drop(rgb);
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
    let writes = CACHE_WRITE_COUNTER.fetch_add(1, Ordering::Relaxed).saturating_add(1);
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
        let Ok(ftype) = entry.file_type() else {
            continue;
        };
        if !ftype.is_file() || ftype.is_symlink() {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let is_temp = path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|name| name.contains(".tmp-"));
        if is_temp {
            let stale = meta
                .modified()
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age >= Duration::from_secs(3600));
            if stale {
                let _ = fs::remove_file(&path);
            }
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

pub(crate) fn load_or_encode_thumbnail(
    root: &Path,
    rel_path: &str,
    max_width: u32,
) -> Result<Vec<u8>, String> {
    let (rel, canonical) = resolve_inside_root(root, rel_path)?;
    let rel_slash = to_slash_string(&rel);
    if !is_file_tracked_for_root(root, &rel_slash)? {
        return Err("Файл не принадлежит галерее плеера".into());
    }
    let meta = fs::metadata(&canonical).map_err(|e| format!("Файл недоступен: {e}"))?;
    if !meta.is_file() || !is_supported_image(&canonical) {
        return Err("Неподдерживаемый файл изображения".into());
    }

    let mut hasher = blake3::Hasher::new();
    hasher.update(canonical.to_string_lossy().as_bytes());
    hasher.update(&[0]);
    hasher.update(&meta.len().to_le_bytes());
    hasher.update(&modified_ms(&meta).to_le_bytes());
    hasher.update(&max_width.to_le_bytes());
    let key = hasher.finalize().to_hex();

    let cache_path = get_app_dir()?
        .join(THUMB_CACHE_SUBDIR)
        .join(format!("{key}.jpg"));

    if let Ok(cached) = fs::read(&cache_path) {
        if !cached.is_empty() {
            return Ok(cached);
        }
    }

    let jpeg = encode_thumbnail_jpeg(&canonical, max_width)?;
    enqueue_cache_write(cache_path, jpeg.clone());
    Ok(jpeg)
}
