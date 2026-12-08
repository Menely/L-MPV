//! libmpv interaction manager.
//!
//! This module encapsulates working with the native
//! mpv-2.dll (or mpv-1.dll) library, loading it
//! dynamically at runtime.

use libloading::{Library, Symbol};
use std::ffi::{CStr, CString};
use std::io::Write;
use std::os::raw::{c_char, c_double, c_int, c_void};
use std::path::Path;
use std::sync::Mutex;

use crate::audio_filter::{audio_filter_chain, AudioNormalizeMode};

pub(crate) mod preview;
mod preview_image;
mod frame_capture;

// ─── FFI definitions for libmpv C API ───────────────────

#[repr(C)]
#[allow(dead_code)]
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum MpvFormat {
    None = 0,
    String = 1,
    OsdString = 2,
    Flag = 3,
    Int64 = 4,
    Double = 5,
    Node = 6,
    NodeArray = 7,
    NodeMap = 8,
    ByteArray = 9,
}

#[repr(C)]
pub struct MpvNodeList {
    pub num: c_int,
    pub values: *mut MpvNode,
    pub keys: *mut *mut c_char,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct MpvByteArray {
    pub data: *mut c_void,
    pub size: usize,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub union MpvNodeUnion {
    pub string: *mut c_char,
    pub flag: c_int,
    pub int64: i64,
    pub double_: c_double,
    pub list: *mut MpvNodeList,
    pub ba: *mut MpvByteArray,
}

#[repr(C)]
pub struct MpvNode {
    pub u: MpvNodeUnion,
    pub format: MpvFormat,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MpvRawFrame {
    pub width: usize,
    pub height: usize,
    pub stride: isize,
    pub format: String,
    pub data: Vec<u8>,
}

/// Status of the configured video output.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VideoOutputStatus {
    /// Actual video output width after filters and aspect ratio correction.
    pub width: i64,
    /// Actual video output height after filters and aspect ratio correction.
    pub height: i64,
    /// Raw encoded video stream width (`video-params/w` / `width`) without SAR or filter scaling.
    pub source_width: i64,
    /// Raw encoded video stream height (`video-params/h` / `height`) without SAR or filter scaling.
    pub source_height: i64,
    /// Whether a video track exists in the track list (`None` — list is still empty).
    pub video_track: Option<bool>,
    /// Whether a video track is selected (`vid` is not `no`).
    pub has_video: bool,
    /// Whether the dimensions belong to the expected file and the video output is ready.
    pub ready: bool,
}

fn positive_video_dimension(value: f64) -> i64 {
    if value.is_finite() && value > 0.0 {
        value.round() as i64
    } else {
        0
    }
}

fn video_paths_match(expected_path: &str, observed_path: &str) -> bool {
    let norm_expected = expected_path.replace('\\', "/");
    let norm_observed = observed_path.replace('\\', "/");
    !norm_expected.trim().is_empty()
        && norm_observed.trim().eq_ignore_ascii_case(norm_expected.trim())
}

fn video_output_status_from_properties(
    expected_path: &str,
    observed_path: &str,
    video_track_present: Option<bool>,
    video_track: &str,
    output_width: f64,
    output_height: f64,
    source_width: i64,
    source_height: i64,
) -> VideoOutputStatus {
    let normalized_track = video_track.trim();
    let has_video =
        !normalized_track.is_empty() && normalized_track != "no";
    let path_matches = video_paths_match(expected_path, observed_path);
    let width = positive_video_dimension(output_width);
    let height = positive_video_dimension(output_height);
    let (src_w, src_h) = if path_matches && source_width > 0 && source_height > 0 {
        (source_width, source_height)
    } else {
        (0, 0)
    };
    VideoOutputStatus {
        width,
        height,
        source_width: src_w,
        source_height: src_h,
        video_track: video_track_present,
        has_video,
        ready: path_matches
            && video_track_present == Some(true)
            && has_video
            && width > 0
            && height > 0,
    }
}

pub fn copy_bgr0_frame(
    data: &[u8],
    width: usize,
    height: usize,
    stride: isize,
) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 {
        return Err("screenshot-raw вернул пустой кадр".to_string());
    }
    if stride < 0 {
        return Err("screenshot-raw вернул отрицательный stride".to_string());
    }
    let source_row_bytes = width
        .checked_mul(4)
        .ok_or_else(|| "Переполнение размера строки screenshot-raw".to_string())?;
    let output_row_bytes = width
        .checked_mul(3)
        .ok_or_else(|| "Переполнение размера BGR0".to_string())?;
    let stride_abs = stride
        .checked_abs()
        .ok_or_else(|| "Некорректный stride screenshot-raw".to_string())?
        as usize;
    if stride_abs < source_row_bytes {
        return Err(format!(
            "stride {} меньше BGR0 строки {}",
            stride, source_row_bytes
        ));
    }
    let required = if height == 1 {
        source_row_bytes
    } else {
        (height - 1)
            .checked_mul(stride_abs)
            .and_then(|value| value.checked_add(source_row_bytes))
            .ok_or_else(|| "Переполнение границ screenshot-raw".to_string())?
    };
    if data.len() < required {
        return Err(format!(
            "screenshot-raw data: {} байт, требуется {}",
            data.len(),
            required
        ));
    }
    let capacity = output_row_bytes
        .checked_mul(height)
        .ok_or_else(|| "Переполнение owned BGR0".to_string())?;
    let mut result = Vec::new();
    result
        .try_reserve(capacity)
        .map_err(|_| "Недостаточно памяти для owned BGR0".to_string())?;
    for row in 0..height {
        let row_start = row
            .checked_mul(stride_abs)
            .ok_or_else(|| "Переполнение смещения screenshot-raw".to_string())?;
        let row_end = row_start
            .checked_add(source_row_bytes)
            .ok_or_else(|| "Переполнение границы строки screenshot-raw".to_string())?;
        if row_end > data.len() {
            return Err("screenshot-raw вышел за границы data".to_string());
        }
        for pixel in 0..width {
            let source = row_start + pixel * 4;
            result.push(data[source]);
            result.push(data[source + 1]);
            result.push(data[source + 2]);
        }
    }
    Ok(result)
}


#[repr(C)]
struct MpvHandle {
    _private: [u8; 0],
}

// ─── Dynamically loaded functions ────────────────────────
struct MpvApi {
    _lib: Library,
    create: Symbol<'static, unsafe extern "C" fn() -> *mut MpvHandle>,
    initialize: Symbol<'static, unsafe extern "C" fn(ctx: *mut MpvHandle) -> c_int>,
    destroy: Symbol<'static, unsafe extern "C" fn(ctx: *mut MpvHandle)>,
    command_string:
        Symbol<'static, unsafe extern "C" fn(ctx: *mut MpvHandle, args: *const c_char) -> c_int>,
    command_node: Symbol<
        'static,
        unsafe extern "C" fn(
            ctx: *mut MpvHandle,
            args: *mut MpvNode,
            result: *mut MpvNode,
        ) -> c_int,
    >,
    set_option_string: Symbol<
        'static,
        unsafe extern "C" fn(
            ctx: *mut MpvHandle,
            name: *const c_char,
            data: *const c_char,
        ) -> c_int,
    >,
    get_property_string: Symbol<
        'static,
        unsafe extern "C" fn(ctx: *mut MpvHandle, name: *const c_char) -> *mut c_char,
    >,
    get_property: Symbol<
        'static,
        unsafe extern "C" fn(
            ctx: *mut MpvHandle,
            name: *const c_char,
            format: MpvFormat,
            data: *mut c_void,
        ) -> c_int,
    >,
    free: Symbol<'static, unsafe extern "C" fn(data: *mut c_void)>,
    free_node_contents: Symbol<'static, unsafe extern "C" fn(node: *mut MpvNode)>,
    set_property: Symbol<
        'static,
        unsafe extern "C" fn(
            ctx: *mut MpvHandle,
            name: *const c_char,
            format: MpvFormat,
            data: *mut c_void,
        ) -> c_int,
    >,
    set_property_string: Symbol<
        'static,
        unsafe extern "C" fn(
            ctx: *mut MpvHandle,
            name: *const c_char,
            data: *const c_char,
        ) -> c_int,
    >,
}

unsafe impl Send for MpvApi {}
unsafe impl Sync for MpvApi {}

impl MpvApi {
    #[allow(clippy::missing_transmute_annotations)]
    unsafe fn load(dll_name: &str) -> Result<Self, String> {
        let lib = Library::new(dll_name)
            .map_err(|e| format!("Не удалось загрузить {}: {}", dll_name, e))?;

        let create = std::mem::transmute(
            lib.get::<unsafe extern "C" fn() -> *mut MpvHandle>(b"mpv_create\0")
                .map_err(|e| e.to_string())?,
        );
        let initialize = std::mem::transmute(
            lib.get::<unsafe extern "C" fn(ctx: *mut MpvHandle) -> c_int>(b"mpv_initialize\0")
                .map_err(|e| e.to_string())?,
        );
        let destroy = std::mem::transmute(
            lib.get::<unsafe extern "C" fn(ctx: *mut MpvHandle)>(b"mpv_destroy\0")
                .map_err(|e| e.to_string())?,
        );
        let command_string = std::mem::transmute(
            lib.get::<unsafe extern "C" fn(ctx: *mut MpvHandle, args: *const c_char) -> c_int>(
                b"mpv_command_string\0",
            )
            .map_err(|e| e.to_string())?,
        );
        let command_node = std::mem::transmute(
            lib.get::<unsafe extern "C" fn(
                ctx: *mut MpvHandle,
                args: *mut MpvNode,
                result: *mut MpvNode,
            ) -> c_int>(b"mpv_command_node\0")
                .map_err(|e| e.to_string())?,
        );
        let set_option_string = std::mem::transmute(
            lib.get::<unsafe extern "C" fn(
                ctx: *mut MpvHandle,
                name: *const c_char,
                data: *const c_char,
            ) -> c_int>(b"mpv_set_option_string\0")
                .map_err(|e| e.to_string())?,
        );
        let get_property_string = std::mem::transmute(lib.get::<unsafe extern "C" fn(ctx: *mut MpvHandle, name: *const c_char) -> *mut c_char>(b"mpv_get_property_string\0").map_err(|e| e.to_string())?);
        let get_property = std::mem::transmute(
            lib.get::<unsafe extern "C" fn(
                ctx: *mut MpvHandle,
                name: *const c_char,
                format: MpvFormat,
                data: *mut c_void,
            ) -> c_int>(b"mpv_get_property\0")
                .map_err(|e| e.to_string())?,
        );
        let free = std::mem::transmute(
            lib.get::<unsafe extern "C" fn(data: *mut c_void)>(b"mpv_free\0")
                .map_err(|e| e.to_string())?,
        );
        let free_node_contents = std::mem::transmute(
            lib.get::<unsafe extern "C" fn(node: *mut MpvNode)>(b"mpv_free_node_contents\0")
                .map_err(|e| e.to_string())?,
        );
        let set_property = std::mem::transmute(
            lib.get::<unsafe extern "C" fn(
                ctx: *mut MpvHandle,
                name: *const c_char,
                format: MpvFormat,
                data: *mut c_void,
            ) -> c_int>(b"mpv_set_property\0")
                .map_err(|e| e.to_string())?,
        );
        let set_property_string = std::mem::transmute(
            lib.get::<unsafe extern "C" fn(
                ctx: *mut MpvHandle,
                name: *const c_char,
                data: *const c_char,
            ) -> c_int>(b"mpv_set_property_string\0")
                .map_err(|e| e.to_string())?,
        );

        Ok(Self {
            _lib: lib,
            create,
            initialize,
            destroy,
            command_string,
            command_node,
            set_option_string,
            get_property_string,
            get_property,
            free,
            free_node_contents,
            set_property,
            set_property_string,
        })
    }
}

struct MpvNodeResultGuard<'a> {
    api: &'a MpvApi,
    node: *mut MpvNode,
}

impl Drop for MpvNodeResultGuard<'_> {
    fn drop(&mut self) {
        if !self.node.is_null() {
            unsafe {
                (self.api.free_node_contents)(self.node);
            }
        }
    }
}

/// Safe wrapper around the mpv context.
#[derive(Clone, Default)]
struct CachedTrackInfo {
    path: String,
    count: i64,
    video_present: Option<bool>,
}

pub struct MpvManager {
    handle: Mutex<*mut MpvHandle>,
    api: MpvApi,
    track_cache: Mutex<Option<CachedTrackInfo>>,
    ai_upscale_active: std::sync::atomic::AtomicBool,
}

unsafe impl Send for MpvManager {}
unsafe impl Sync for MpvManager {}

impl MpvManager {
    /// Loads the API from the first available mpv library.
    unsafe fn load_mpv_api(portable_dir: &Path) -> Result<MpvApi, String> {
        let dll_names = ["libmpv-2.dll", "mpv-2.dll", "libmpv-1.dll", "mpv-1.dll"];
        for dll_name in &dll_names {
            let candidate = portable_dir.join(dll_name);
            if candidate.exists() {
                if let Some(path_str) = candidate.to_str() {
                    if let Ok(loaded) = MpvApi::load(path_str) {
                        return Ok(loaded);
                    }
                }
            }
            if let Ok(loaded) = MpvApi::load(dll_name) {
                return Ok(loaded);
            }
        }
        Err("Не найдена библиотека libmpv-2.dll / \
             mpv-2.dll. Пожалуйста, скачайте её и \
             поместите рядом с исполняемым файлом."
            .to_string())
    }

    /// Creates a new mpv manager instance.
    pub fn new(portable_dir: &Path, saved_settings: &crate::commands::AppSettings) -> Result<Self, String> {
        unsafe {
            let api = Self::load_mpv_api(portable_dir)?;

            let handle = (api.create)();
            if handle.is_null() {
                return Err("Ошибка создания контекста mpv".to_string());
            }

            // Path to local configuration for portability
            let config_dir = portable_dir.join("config").to_string_lossy().to_string();
            Self::set_option(&api, handle, "config", "yes");
            Self::set_option(&api, handle, "config-dir", &config_dir);

            // Portable cache directories: GPU shaders and 3D color calibration LUTs
            let cache_dir = portable_dir.join("data").join("cache");
            let shader_cache_dir = cache_dir.join("shaders");
            let icc_cache_dir = cache_dir.join("icc");
            let _ = std::fs::create_dir_all(&shader_cache_dir);
            let _ = std::fs::create_dir_all(&icc_cache_dir);
            let shader_cache_path = shader_cache_dir
                .to_string_lossy()
                .replace('\\', "/");
            let icc_cache_path = icc_cache_dir
                .to_string_lossy()
                .replace('\\', "/");
            Self::set_option(
                &api,
                handle,
                "gpu-shader-cache-dir",
                &shader_cache_path,
            );
            Self::set_option(
                &api,
                handle,
                "icc-cache-dir",
                &icc_cache_path,
            );

            // Configure MPV logging to the current logs directory (saves errors only)
            let log_file = crate::logging::get_logs_dir()
                .join("mpv.log")
                .to_string_lossy()
                .to_string();
            Self::set_option(&api, handle, "log-file", &log_file);
            // Upscaling filter writes diagnostics at verbose level ([v][animejanai]):
            // without this, filter failure/inactivity is invisible ("logs are empty").
            // Other modules still log errors only to keep the log from bloating.
            Self::set_option(&api, handle, "msg-level", "all=error,vf=v,animejanai=v,aji=v");

            // Screenshot path (restored from config/settings.json)
            let screenshots_dir = saved_settings
                .screenshot_directory
                .clone()
                .unwrap_or_else(|| {
                    portable_dir
                        .join("screenshots")
                        .to_string_lossy()
                        .replace("\\", "/")
                });
            Self::set_option(&api, handle, "screenshot-directory", &screenshots_dir);
            Self::set_option(&api, handle, "screenshot-format", "png");
            // Use the video's basename and the first free number; mpv avoids overwrites.
            Self::set_option(&api, handle, "screenshot-template", "%F-%#04n");
            // HDR/Dolby Vision screenshots: convert to sRGB with tone mapping
            // instead of saving native BT.2020/ST.2084 (otherwise in SDR viewers
            // the frame looks overexposed). Full frame resolution is preserved.
            Self::set_option(&api, handle, "screenshot-tag-colorspace", "no");


            Self::set_option(&api, handle, "vo", "gpu-next");
            Self::set_option(&api, handle, "gpu-api", "d3d11,auto");
            Self::set_option(&api, handle, "hwdec", "auto-safe");

            // Disable console terminal to avoid spurious I/O
            Self::set_option(&api, handle, "terminal", "no");

            // ─── HDR support ────────────────────────────
            Self::set_option(&api, handle, "target-colorspace-hint", "yes");
            Self::set_option(&api, handle, "tone-mapping", "auto");
            Self::set_option(&api, handle, "hdr-compute-peak", "yes");
            Self::set_option(&api, handle, "gamut-mapping-mode", "perceptual");

            // ─── Background and buffer optimization ───────
            Self::set_option(&api, handle, "background-color", "#000000");
            Self::set_option(&api, handle, "border-background", "color");
            Self::set_option(&api, handle, "demuxer-max-bytes", "64MiB");
            // Start on the first decodable data, then prefetch within the byte cap.
            // mpv owns underrun recovery; user pause and the frontend startup hold
            // must never be toggled by a second, application-level buffer controller.
            Self::set_option(&api, handle, "cache", "yes");
            Self::set_option(&api, handle, "cache-secs", "20");
            Self::set_option(&api, handle, "demuxer-readahead-secs", "20");
            Self::set_option(&api, handle, "demuxer-cache-wait", "no");
            Self::set_option(&api, handle, "cache-pause-initial", "no");
            Self::set_option(&api, handle, "cache-pause-wait", "1");
            Self::set_option(&api, handle, "demuxer-max-back-bytes", "32MiB");
            // Allow dropping intermediate frames during seeking
            Self::set_option(&api, handle, "hr-seek-framedrop", "yes");
            Self::set_option(&api, handle, "cache-pause", "yes");

            // ─── High-quality responsive audio (WASAPI) ─
            Self::set_option(&api, handle, "ao", "wasapi"); // High-quality Windows WASAPI driver
            Self::set_option(&api, handle, "audio-buffer", "0.2"); // Responsive buffer size for smooth seeking
            Self::set_option(&api, handle, "audio-channels", "auto-safe"); // Auto-detect hardware channels
            Self::set_option(&api, handle, "audio-pitch-correction", "yes"); // Preserve pitch when changing speed
            Self::set_option(&api, handle, "audio-normalize-downmix", "yes"); // Prevent clipping on downmix, even with limiter disabled
            Self::set_option(&api, handle, "gapless-audio", "yes"); // Keep audio output open between compatible tracks
            Self::set_option(&api, handle, "volume-max", "150.0"); // Maximum volume with software boost (up to 150%)

            // ─── Sinc resampling and high-frequency triangular dithering ───
            Self::set_option(&api, handle, "audio-resample-filter-size", "32");
            Self::set_option(&api, handle, "audio-resample-phase-shift", "14");
            Self::set_option(&api, handle, "audio-resample-linear", "yes");
            Self::set_option(&api, handle, "audio-resample-cutoff", "0.97"); // Relative resampler cutoff frequency
            Self::set_option(&api, handle, "audio-swresample-o", "dither_method=triangular_hp"); // High-frequency triangular dithering


            // ─── Process priority and Windows Multimedia Class Scheduler (MMCSS) ───
            // Protects against micro-stutters and frame drops from OS background tasks (Defender, indexing, etc.)
            let priority = saved_settings
                .process_priority
                .as_deref()
                .filter(|p| matches!(*p, "normal" | "abovenormal" | "high"))
                .unwrap_or("abovenormal");
            Self::set_option(&api, handle, "priority", priority);
            Self::set_option(&api, handle, "vo-mmcss-profile", "Playback");

            // ─── Guaranteed A/V sync on startup ───
            // Explicitly pin defaults so user mpv.conf cannot override
            // them and break sync when opening a file.
            Self::set_option(&api, handle, "initial-audio-sync", "yes"); // Wait for aligned A/V before the first frame
            let use_display_sync = saved_settings
                .ui
                .player_interface_theme
                .as_deref()
                == Some("glass");
            Self::set_option(
                &api,
                handle,
                "video-sync",
                if use_display_sync {
                    "display-resample"
                } else {
                    "audio"
                },
            ); // In Liquid Glass mode, rendering is synchronized with the monitor refresh rate
            Self::set_option(
                &api,
                handle,
                "blend-subtitles",
                if use_display_sync { "yes" } else { "no" },
            ); // In Liquid Glass mode, subtitles are composited before the glass OUTPUT shader, staying under glass windows
            Self::set_option(&api, handle, "interpolation", "no"); // Preserve original frame cadence without interpolation
            Self::set_option(&api, handle, "hr-seek", "yes"); // Precise seek for ideal audio/video sync after seeking (and when resuming from a position)

            // ─── Subtitles and on-screen signs (Pristine Subtitle & Signs Rendering) ───
            // Guarantees 100% authentic, undistorted rendering of authored subtitles,
            // on-screen signs, karaoke, and vector typesetting elements:
            Self::set_option(&api, handle, "demuxer-mkv-subtitle-preroll", "yes");
            // Disable built-in mpv track auto-detection to prevent uncontrolled
            // pickup and automatic activation of external subtitle and audio files.
            // External file loading is strictly managed by L-MPV based on the auto_load_tracks setting.
            Self::set_option(&api, handle, "sub-auto", "no");
            Self::set_option(&api, handle, "audio-file-auto", "no");
            // 1. Constrain to frame boundaries: prevents spilling into letterbox/pillarbox bars and blur
            Self::set_option(&api, handle, "sub-ass-force-margins", "no");
            Self::set_option(&api, handle, "sub-use-margins", "no");
            // 2. Forbid distorting overrides: render subtitles exactly as specified by the author/typesetter
            Self::set_option(&api, handle, "sub-ass-override", "no");
            // 3. Protect on-screen signs: signs keep their original 1:1 scale relative to frame objects
            Self::set_option(&api, handle, "sub-scale-signs", "no");
            // 4. Subpixel precision without glyph distortion: disable hinting for vector graphics
            Self::set_option(&api, handle, "sub-ass-hinting", "none");
            // 5. Use original embedded fonts from the MKV container
            Self::set_option(&api, handle, "embeddedfonts", "yes");
            // 6. Advanced HarfBuzz shaper for ligatures, kerning, and complex scripts
            Self::set_option(&api, handle, "sub-ass-shaper", "harfbuzz");
            // 7. Protect image-based subtitles (PGS/VobSub) from geometric stretching
            Self::set_option(&api, handle, "stretch-image-subs-to-screen", "no");
            Self::set_option(&api, handle, "stretch-dvd-subs", "no");

            // ─── End-of-file behavior ────────────────────
            Self::set_option(&api, handle, "keep-open", "yes");

            // ─── Scaling and reference color reproduction without distortion ───
            Self::set_option(&api, handle, "auto-window-resize", "no");
            Self::set_option(&api, handle, "scaler-resizes-only", "yes"); // 1:1 without filtering when resolutions match
            Self::set_option(&api, handle, "scale", "spline36");
            Self::set_option(&api, handle, "cscale", "spline36");
            Self::set_option(&api, handle, "dscale", "mitchell");
            Self::set_option(&api, handle, "correct-downscaling", "yes");
            Self::set_option(&api, handle, "linear-downscaling", "yes");
            Self::set_option(&api, handle, "sigmoid-upscaling", "yes"); // Suppress ringing on high-contrast edges without softness
            Self::set_option(&api, handle, "sharpen", "0"); // Zero artificial sharpening
            Self::set_option(&api, handle, "brightness", "0");
            Self::set_option(&api, handle, "contrast", "0");
            Self::set_option(&api, handle, "saturation", "0");
            Self::set_option(&api, handle, "gamma", "0");
            Self::set_option(&api, handle, "hue", "0");
            Self::set_option(&api, handle, "deband", "no"); // Disable debanding for 0% FPS drop during normal playback

            // ─── User settings overrides on top of defaults ───
            // This block must come last so it overrides any default above.

            // HDR tone mapping
            if let Some(ref mapping) = saved_settings.tone_mapping {
                Self::set_option(&api, handle, "tone-mapping", mapping);
            }
            // HDR contrast recovery
            if let Some(recovery) = saved_settings.hdr_contrast_recovery {
                Self::set_option(
                    &api, handle,
                    "hdr-contrast-recovery",
                    &format!("{:.2}", recovery),
                );
            }
            // Dither depth (default auto is set automatically by mpv)
            if let Some(ref depth) = saved_settings.dither_depth {
                Self::set_option(&api, handle, "dither-depth", depth);
            }
            // Debanding: configure preset parameters and enable only on opt-in
            let preset = saved_settings.deband_preset.as_deref().unwrap_or("balanced");
            let (iters, thresh, range, grain) = Self::deband_preset_values(preset);
            Self::set_option(&api, handle, "deband-iterations", &iters.to_string());
            Self::set_option(&api, handle, "deband-threshold", &thresh.to_string());
            Self::set_option(&api, handle, "deband-range", &range.to_string());
            Self::set_option(&api, handle, "deband-grain", &grain.to_string());
            if saved_settings.deband_enabled.unwrap_or(false) {
                Self::set_option(&api, handle, "deband", "yes");
            }
            // Deinterlacing (basic modes before initialize; yadif/yadif2x are applied after initialize via vf @deint)
            if let Some(ref mode) = saved_settings.deinterlace_mode {
                match mode.as_str() {
                    "no" | "auto" => Self::set_option(&api, handle, "deinterlace", mode),
                    "yadif" | "yadif2x" => Self::set_option(&api, handle, "deinterlace", "no"),
                    _ => {}
                }
            }
            // Hardware decoding
            if let Some(ref mode) = saved_settings.hwdec_mode {
                if matches!(mode.as_str(), "auto-safe" | "auto-copy" | "no") {
                    Self::set_option(&api, handle, "hwdec", mode);
                }
            }
            // Loudness normalization and audio clipping protection (peak limiter)
            let limiter_on = saved_settings.audio_limiter_enabled.unwrap_or(true);
            let normalize_raw = saved_settings
                .audio_normalize
                .as_deref()
                .unwrap_or("no");
            let normalize_mode = AudioNormalizeMode::from_str_or_default(normalize_raw);
            let chain = audio_filter_chain(normalize_mode, limiter_on);
            if !chain.is_empty() {
                Self::set_option(&api, handle, "af", &chain);
            }
            // Demuxer buffer: user value overrides the 64MiB default
            if let Some(ref mb) = saved_settings.demuxer_cache_mb {
                if let Ok(parsed) = mb.parse::<u32>() {
                    if (16..=4096).contains(&parsed) {
                        Self::set_option(
                            &api, handle,
                            "demuxer-max-bytes",
                            &format!("{parsed}MiB"),
                        );
                    }
                }
            }

            // Disable built-in OSC and input handling (we use our own UI)
            Self::set_option(&api, handle, "osc", "no");
            Self::set_option(&api, handle, "osd-level", "0");
            Self::set_option(&api, handle, "input-default-bindings", "no");
            Self::set_option(&api, handle, "input-vo-keyboard", "no");
            Self::set_option(&api, handle, "input-drag-and-drop", "no");

            // Initialize mpv context
            let err = (api.initialize)(handle);
            if err < 0 {
                (api.destroy)(handle);
                return Err(format!("Ошибка инициализации mpv: код {}", err));
            }

            let manager = Self {
                handle: Mutex::new(handle),
                api,
                track_cache: Mutex::new(None),
                ai_upscale_active: std::sync::atomic::AtomicBool::new(false),
            };

            if let Some(ref mode) = saved_settings.deinterlace_mode {
                if matches!(mode.as_str(), "no" | "auto" | "yadif" | "yadif2x") {
                    let _ = manager.set_deinterlace_mode(mode);
                }
            }

            Ok(manager)
        }
    }

    unsafe fn set_option(api: &MpvApi, handle: *mut MpvHandle, name: &str, value: &str) {
        if let (Ok(c_name), Ok(c_value)) = (CString::new(name), CString::new(value)) {
            (api.set_option_string)(handle, c_name.as_ptr(), c_value.as_ptr());
        }
    }

    /// Helper: returns debanding parameters for a preset name.
    ///
    /// Presets: `"light"` — subtle (for scenes with mild banding),
    /// `"balanced"` — balanced (opt-in default),
    /// `"strong"` — maximum (only for heavy banding, may lose fine detail).
    fn deband_preset_values(preset: &str) -> (u8, u16, u8, u16) {
        // Returns (iterations, threshold, range, grain)
        match preset {
            "light" => (1, 32, 12, 16),
            "strong" => (2, 64, 16, 32),
            _ => (1, 48, 16, 32), // "balanced" — default
        }
    }

    /// Dynamically sets the HDR tone-mapping algorithm.
    ///
    /// Valid values: `"auto"`, `"bt.2446a"`, `"spline"`, `"bt.2390"`.
    pub fn set_hdr_tone_mapping(
        &self,
        algorithm: &str,
    ) -> Result<(), String> {
        self.set_property_string("tone-mapping", algorithm)
    }

    /// Dynamically sets HDR contrast recovery strength.
    ///
    /// Range `0.0..2.0`: `0.0` — off, `1.0` — 100% strength.
    pub fn set_hdr_contrast_recovery(
        &self,
        strength: f64,
    ) -> Result<(), String> {
        self.set_property_double("hdr-contrast-recovery", strength)
    }

    /// Dynamically sets dithering bit depth.
    ///
    /// Valid values: `"auto"`, `"8"`, `"10"`, `"0"` (off).
    pub fn set_dither_depth(
        &self,
        depth: &str,
    ) -> Result<(), String> {
        self.set_property_string("dither-depth", depth)
    }

    /// Dynamically enables or disables the debanding GPU shader.
    ///
    /// Deband in `vo=gpu-next` is applied **after** scaling —
    /// see §2.3 of the plan; recommended only for 8-bit SDR panels.
    pub fn set_deband_enabled(
        &self,
        enabled: bool,
    ) -> Result<(), String> {
        self.set_property_string("deband", if enabled { "yes" } else { "no" })
    }

    /// Dynamically applies a debanding parameter preset.
    ///
    /// Presets: `"light"`, `"balanced"`, `"strong"`.
    pub fn set_deband_preset(
        &self,
        preset: &str,
    ) -> Result<(), String> {
        let (iterations, threshold, range, grain) =
            Self::deband_preset_values(preset);
        self.set_property_string(
            "deband-iterations",
            &iterations.to_string(),
        )?;
        self.set_property_string(
            "deband-threshold",
            &threshold.to_string(),
        )?;
        self.set_property_string(
            "deband-range",
            &range.to_string(),
        )?;
        self.set_property_string(
            "deband-grain",
            &grain.to_string(),
        )
    }

    /// Dynamically toggles the audio device wake-delay workaround pair.
    ///
    /// Enables or disables `audio-stream-silence` and `audio-wait-open`.
    pub fn set_audio_latency_fix(
        &self,
        enabled: bool,
    ) -> Result<(), String> {
        let silence = if enabled { "yes" } else { "no" };
        let wait_open = if enabled { "0.25" } else { "0" };
        let _ = self.set_property_string("audio-stream-silence", silence);
        let _ = self.set_property_string("audio-wait-open", wait_open);
        Ok(())
    }

    /// Dynamically applies the deinterlacing mode.
    ///
    /// Valid values: `"no"`, `"auto"`, `"yadif"`, `"yadif2x"`.
    /// In the bundled `libmpv-2.dll`, the `deinterlace` property accepts only `"no" | "auto" | "yes"`,
    /// so `"yadif"` and `"yadif2x"` are managed via the named `@deint` video filter
    /// (`lavfi=[yadif=mode=send_frame...]` and `lavfi=[yadif=mode=send_field...]`).
    pub fn set_deinterlace_mode(
        &self,
        mode: &str,
    ) -> Result<(), String> {
        match mode {
            "no" | "auto" => {
                let _ = self.command("vf remove @deint");
                self.set_property_string("deinterlace", mode)
            }
            "yadif" => {
                self.set_property_string("deinterlace", "no")?;
                let _ = self.command("vf remove @deint");
                self.command(
                    "vf add @deint:lavfi=[yadif=mode=send_frame:parity=auto:deint=all]",
                )
            }
            "yadif2x" => {
                self.set_property_string("deinterlace", "no")?;
                let _ = self.command("vf remove @deint");
                self.command(
                    "vf add @deint:lavfi=[yadif=mode=send_field:parity=auto:deint=all]",
                )
            }
            _ => Err(format!("Неизвестный режим деинтерлейсинга: {mode}")),
        }
    }

    /// Dynamically applies the hardware decoding mode.
    ///
    /// Valid values: `"auto-safe"`, `"auto-copy"`, `"no"`.
    /// `auto-copy` expands the list of hardware decoders at the cost of
    /// an intermediate frame copy into system memory.
    pub fn set_hwdec_mode(
        &self,
        mode: &str,
    ) -> Result<(), String> {
        if !matches!(mode, "auto-safe" | "auto-copy" | "no") {
            return Err(format!("Неизвестный режим декодирования: {mode}"));
        }
        self.set_property_string("hwdec", mode)
    }

    /// Dynamically applies the demuxer buffer size (in megabytes).
    ///
    /// Affects resilience on network streams: a larger buffer survives
    /// brief network dropouts at the cost of seek/input latency.
    pub fn set_demuxer_cache_mb(
        &self,
        mb: u32,
    ) -> Result<(), String> {
        if !(16..=4096).contains(&mb) {
            return Err(format!("Недопустимый размер буфера: {mb} МБ"));
        }
        self.set_property_string("demuxer-max-bytes", &format!("{mb}MiB"))
    }

    /// Internal helper for safe handle access
    fn with_handle<F, R>(&self, f: F) -> Result<R, String>
    where
        F: FnOnce(*mut MpvHandle) -> Result<R, String>,
    {
        let handle = self
            .handle
            .lock()
            .map_err(|_| "Ошибка блокировки мьютекса".to_string())?;
        if handle.is_null() {
            return Err("mpv контекст не инициализирован".to_string());
        }
        f(*handle)
    }

    unsafe fn node_integer(node: &MpvNode) -> Option<i64> {
        match node.format {
            MpvFormat::Int64 => Some(node.u.int64),
            MpvFormat::Double => {
                let value = node.u.double_;
                if value.is_finite()
                    && value.fract() == 0.0
                    && value >= i64::MIN as f64
                    && value <= i64::MAX as f64
                {
                    Some(value as i64)
                } else {
                    None
                }
            }
            _ => None,
        }
    }


    unsafe fn node_string(node: &MpvNode) -> Option<String> {
        if node.format == MpvFormat::String && !node.u.string.is_null() {
            Some(CStr::from_ptr(node.u.string).to_string_lossy().into_owned())
        } else {
            None
        }
    }

    unsafe fn with_screenshot_node_bytes<F, R>(root: &MpvNode, consume: F) -> Result<R, String>
    where
        F: FnOnce(&[u8], usize, usize, isize) -> Result<R, String>,
    {
        let node = root;
        if node.format != MpvFormat::NodeMap {
            return Err("screenshot-raw вернул не NodeMap".to_string());
        }
        let list_ptr = node.u.list;
        if list_ptr.is_null() {
            return Err("screenshot-raw вернул пустой NodeMap".to_string());
        }
        let list = &*list_ptr;
        if list.num < 0 || list.num > 1_000_000 || list.keys.is_null() || list.values.is_null() {
            return Err("Некорректный NodeMap screenshot-raw".to_string());
        }
        let mut width = None;
        let mut height = None;
        let mut stride = None;
        let mut format = None;
        let mut data = None;
        for index in 0..list.num as usize {
            let key_ptr = *list.keys.add(index);
            let value_ptr = &*list.values.add(index);
            if key_ptr.is_null() {
                return Err("Null key в screenshot-raw NodeMap".to_string());
            }
            let key = CStr::from_ptr(key_ptr).to_bytes();
            match key {
                b"w" => width = Self::node_integer(value_ptr),
                b"h" => height = Self::node_integer(value_ptr),
                b"stride" => stride = Self::node_integer(value_ptr),
                b"format" => format = Self::node_string(value_ptr),
                b"data" if value_ptr.format == MpvFormat::ByteArray => {
                    let byte_array = value_ptr.u.ba;
                    if byte_array.is_null() {
                        return Err("Null data в screenshot-raw".to_string());
                    }
                    data = Some(&*byte_array);
                }
                b"data" => return Err("Поле data screenshot-raw не ByteArray".to_string()),
                _ => {}
            }
        }
        let width = width.ok_or_else(|| "screenshot-raw без поля w".to_string())?;
        let height = height.ok_or_else(|| "screenshot-raw без поля h".to_string())?;
        let stride = stride.ok_or_else(|| "screenshot-raw без поля stride".to_string())?;
        let format = format.ok_or_else(|| "screenshot-raw без поля format".to_string())?;
        if format != "bgr0" {
            return Err(format!(
                "Неподдерживаемый screenshot-raw format: {}",
                format
            ));
        }
        if width <= 0 || height <= 0 {
            return Err("screenshot-raw содержит неположительный размер".to_string());
        }
        if stride < 0 {
            return Err("screenshot-raw вернул отрицательный stride".to_string());
        }
        if stride > isize::MAX as i64 {
            return Err("screenshot-raw stride вне диапазона isize".to_string());
        }
        let data = data.ok_or_else(|| "screenshot-raw без поля data".to_string())?;
        if data.data.is_null() {
            return Err("screenshot-raw data имеет null pointer".to_string());
        }
        if usize::BITS < 64 && (width > usize::MAX as i64 || height > usize::MAX as i64) {
            return Err("screenshot-raw размер не помещается в usize".to_string());
        }
        let width = width as usize;
        let height = height as usize;
        let stride = stride as isize;
        let row_bytes = width
            .checked_mul(4)
            .ok_or_else(|| "Переполнение строки screenshot-raw".to_string())?;
        let stride_abs = stride
            .checked_abs()
            .ok_or_else(|| "Некорректный stride screenshot-raw".to_string())?
            as usize;
        if stride_abs < row_bytes {
            return Err("screenshot-raw stride меньше строки".to_string());
        }
        let required = if height <= 1 {
            row_bytes
        } else {
            (height - 1)
                .checked_mul(stride_abs)
                .and_then(|value| value.checked_add(row_bytes))
                .ok_or_else(|| "Переполнение границ screenshot-raw".to_string())?
        };
        if data.size < required || data.size > isize::MAX as usize {
            return Err("Некорректный размер screenshot-raw data".to_string());
        }
        let bytes = std::slice::from_raw_parts(data.data as *const u8, data.size);
        consume(bytes, width, height, stride)
    }

    fn with_screenshot_raw<F, R>(&self, consume: F) -> Result<R, String>
    where
        F: FnOnce(&[u8], usize, usize, isize) -> Result<R, String>,
    {
        self.with_clean_frame(|handle| {
            let command = CString::new("screenshot-raw")
                .map_err(|error| format!("Ошибка CString: {}", error))?;
            let flags =
                CString::new("video").map_err(|error| format!("Ошибка CString: {}", error))?;
            let format =
                CString::new("bgr0").map_err(|error| format!("Ошибка CString: {}", error))?;
            let mut values = [
                MpvNode {
                    u: MpvNodeUnion {
                        string: command.as_ptr() as *mut c_char,
                    },
                    format: MpvFormat::String,
                },
                MpvNode {
                    u: MpvNodeUnion {
                        string: flags.as_ptr() as *mut c_char,
                    },
                    format: MpvFormat::String,
                },
                MpvNode {
                    u: MpvNodeUnion {
                        string: format.as_ptr() as *mut c_char,
                    },
                    format: MpvFormat::String,
                },
            ];
            let mut list = MpvNodeList {
                num: values.len() as c_int,
                values: values.as_mut_ptr(),
                keys: std::ptr::null_mut(),
            };
            let mut args = MpvNode {
                u: MpvNodeUnion { list: &mut list },
                format: MpvFormat::NodeArray,
            };
            unsafe {
                let mut result = std::mem::zeroed::<MpvNode>();
                let status = (self.api.command_node)(handle, &mut args, &mut result);
                if status < 0 {
                    return Err(format!(
                        "mpv command_node screenshot-raw вернул код {}",
                        status
                    ));
                }
                let guard = MpvNodeResultGuard {
                    api: &self.api,
                    node: &mut result,
                };
                let parsed = Self::with_screenshot_node_bytes(&result, consume);
                drop(guard);
                parsed
            }
        })
    }

    pub fn screenshot_raw(&self) -> Result<MpvRawFrame, String> {
        self.with_screenshot_raw(|bytes, width, height, stride| {
            let data = copy_bgr0_frame(bytes, width, height, stride)?;
            Ok(MpvRawFrame {
                width,
                height,
                stride,
                format: "bgr0".to_string(),
                data,
            })
        })
    }


    pub fn video_output_status_for(
        &self,
        expected_path: &str,
    ) -> VideoOutputStatus {
        self.with_handle(|handle| unsafe {
            let video_track_present =
                Self::video_track_present_raw(&self.api, handle);
            let observed_path =
                Self::get_string_raw(&self.api, handle, c"path");
            let mut vid_buf = [0u8; 32];
            let video_track = Self::get_property_str_buf_raw(
                &self.api,
                handle,
                c"vid",
                &mut vid_buf,
            );
            let (output_width, output_height) =
                Self::resolve_video_output_dimensions(&self.api, handle);
            let (source_width, source_height) =
                Self::resolve_video_source_dimensions(&self.api, handle);
            Ok(video_output_status_from_properties(
                expected_path,
                &observed_path,
                video_track_present,
                video_track,
                output_width,
                output_height,
                source_width,
                source_height,
            ))
        })
        .unwrap_or(VideoOutputStatus {
            width: 0,
            height: 0,
            source_width: 0,
            source_height: 0,
            video_track: None,
            has_video: false,
            ready: false,
        })
    }


    pub fn command(&self, cmd: &str) -> Result<(), String> {
        self.with_handle(|handle| {
            let c_cmd = CString::new(cmd).map_err(|e| format!("Ошибка CString: {}", e))?;
            unsafe {
                let err = (self.api.command_string)(handle, c_cmd.as_ptr());
                if err < 0 {
                    Err(format!("Ошибка команды: код {}", err))
                } else {
                    Ok(())
                }
            }
        })
    }

    pub fn get_property_string(&self, name: &str) -> Result<String, String> {
        self.with_handle(|handle| {
            let c_name = CString::new(name).map_err(|e| format!("Ошибка CString: {}", e))?;
            unsafe {
                let result = (self.api.get_property_string)(handle, c_name.as_ptr());
                if result.is_null() {
                    return Err(format!("Свойство '{}' не найдено", name));
                }
                let value = CStr::from_ptr(result).to_string_lossy().into_owned();
                (self.api.free)(result as *mut c_void);
                Ok(value)
            }
        })
    }

    pub fn get_property_double(&self, name: &str) -> Result<f64, String> {
        self.with_handle(|handle| {
            let c_name = CString::new(name).map_err(|e| format!("Ошибка CString: {}", e))?;
            unsafe {
                let mut value: c_double = 0.0;
                let err = (self.api.get_property)(
                    handle,
                    c_name.as_ptr(),
                    MpvFormat::Double,
                    &mut value as *mut c_double as *mut c_void,
                );
                if err < 0 {
                    Err(format!("Ошибка чтения свойства '{}': код {}", name, err))
                } else {
                    Ok(value)
                }
            }
        })
    }

    pub fn set_property_string(&self, name: &str, value: &str) -> Result<(), String> {
        self.with_handle(|handle| {
            let c_name = CString::new(name).map_err(|e| format!("Ошибка CString: {}", e))?;
            let c_value = CString::new(value).map_err(|e| format!("Ошибка CString: {}", e))?;
            unsafe {
                let err = (self.api.set_property_string)(handle, c_name.as_ptr(), c_value.as_ptr());
                if err < 0 {
                    Err(format!("Ошибка установки свойства '{}': код {}", name, err))
                } else {
                    Ok(())
                }
            }
        })
    }

    pub fn set_property_double(&self, name: &str, value: f64) -> Result<(), String> {
        self.with_handle(|handle| {
            let c_name = CString::new(name).map_err(|e| format!("Ошибка CString: {}", e))?;
            unsafe {
                let mut val = value;
                let err = (self.api.set_property)(
                    handle,
                    c_name.as_ptr(),
                    MpvFormat::Double,
                    &mut val as *mut c_double as *mut c_void,
                );
                if err < 0 {
                    Err(format!("Ошибка установки свойства '{}': код {}", name, err))
                } else {
                    Ok(())
                }
            }
        })
    }

    pub fn get_property_bool(&self, name: &str) -> Result<bool, String> {
        self.with_handle(|handle| {
            let c_name = CString::new(name).map_err(|e| format!("Ошибка CString: {}", e))?;
            unsafe {
                let mut value: c_int = 0;
                let err = (self.api.get_property)(
                    handle,
                    c_name.as_ptr(),
                    MpvFormat::Flag,
                    &mut value as *mut c_int as *mut c_void,
                );
                if err < 0 {
                    Err(format!("Ошибка чтения свойства '{}': код {}", name, err))
                } else {
                    Ok(value != 0)
                }
            }
        })
    }

    #[inline]
    unsafe fn get_double_raw(api: &MpvApi, handle: *mut MpvHandle, name: &CStr) -> f64 {
        let mut value: c_double = 0.0;
        let err = (api.get_property)(
            handle,
            name.as_ptr(),
            MpvFormat::Double,
            &mut value as *mut c_double as *mut c_void,
        );
        if err >= 0 {
            value
        } else {
            0.0
        }
    }

    /// Reads an integer libmpv property (Int64), returning Option::None on error.
    #[inline]
    unsafe fn get_int_opt_raw(api: &MpvApi, handle: *mut MpvHandle, name: &CStr) -> Option<i64> {
        let mut value: i64 = 0;
        let err = (api.get_property)(
            handle,
            name.as_ptr(),
            MpvFormat::Int64,
            &mut value as *mut i64 as *mut c_void,
        );
        if err >= 0 {
            Some(value)
        } else {
            None
        }
    }

    /// Resolves the actual geometric dimensions of the video output.
    ///
    /// Priority is strictly oriented toward video output (VO):
    /// 1. `dwidth` / `dheight` — real video output dimensions accounting for SAR/DAR,
    ///    aspect ratio, filters, and video rotation;
    /// 2. `video-out-params/dw` / `dh` — active video output parameters;
    /// 3. `video-params/dw` / `dh` — decoded video stream dimensions;
    /// 4. `video-params/w` / `h` — source encoded dimensions;
    /// 5. `width` / `height` — demuxer container metadata.
    ///
    /// When `dwidth` is not yet available during VO initialization, but the video
    /// has a rotation metadata tag (90° / 270°), width and height are swapped
    /// to prevent window orientation inversion.
    #[inline]
    unsafe fn resolve_video_output_dimensions(api: &MpvApi, handle: *mut MpvHandle) -> (f64, f64) {
        let mut width = Self::get_double_raw(api, handle, c"dwidth");
        let mut height = Self::get_double_raw(api, handle, c"dheight");

        if width <= 0.0 || height <= 0.0 {
            width = Self::get_double_raw(api, handle, c"video-out-params/dw");
            height = Self::get_double_raw(api, handle, c"video-out-params/dh");

            if width <= 0.0 || height <= 0.0 {
                width = Self::get_double_raw(api, handle, c"video-params/dw");
                height = Self::get_double_raw(api, handle, c"video-params/dh");

                if width <= 0.0 || height <= 0.0 {
                    width = Self::get_double_raw(api, handle, c"video-params/w");
                    height = Self::get_double_raw(api, handle, c"video-params/h");

                    if width <= 0.0 || height <= 0.0 {
                        width = Self::get_double_raw(api, handle, c"width");
                        height = Self::get_double_raw(api, handle, c"height");
                    }
                }

                // Adjust orientation for rotated video stream
                if width > 0.0 && height > 0.0 {
                    let rotate = Self::get_double_raw(api, handle, c"video-params/rotate") as i64;
                    if rotate == 90 || rotate == 270 {
                        std::mem::swap(&mut width, &mut height);
                    }
                }
            }
        }

        (width, height)
    }

    /// Resolves the raw encoded video stream dimensions (without SAR/DAR scaling,
    /// aspect overrides, video filters such as AI upscaling, or rotation swaps).
    #[inline]
    unsafe fn resolve_video_source_dimensions(api: &MpvApi, handle: *mut MpvHandle) -> (i64, i64) {
        let mut width = Self::get_double_raw(api, handle, c"video-params/w");
        let mut height = Self::get_double_raw(api, handle, c"video-params/h");

        if width <= 0.0 || height <= 0.0 {
            width = Self::get_double_raw(api, handle, c"width");
            height = Self::get_double_raw(api, handle, c"height");
        }

        (
            positive_video_dimension(width),
            positive_video_dimension(height),
        )
    }

    #[inline]
    unsafe fn get_flag_raw(api: &MpvApi, handle: *mut MpvHandle, name: &CStr) -> bool {
        let mut value: c_int = 0;
        let err = (api.get_property)(
            handle,
            name.as_ptr(),
            MpvFormat::Flag,
            &mut value as *mut c_int as *mut c_void,
        );
        err >= 0 && value != 0
    }

    #[inline]
    unsafe fn get_string_raw(api: &MpvApi, handle: *mut MpvHandle, name: &CStr) -> String {
        let result = (api.get_property_string)(handle, name.as_ptr());
        if result.is_null() {
            return String::new();
        }
        let value = CStr::from_ptr(result).to_string_lossy().into_owned();
        (api.free)(result as *mut c_void);
        value
    }

    /// Static C-strings for the first 16 tracks to avoid
    /// dynamic heap allocations during frequent player property polling.
    const STATIC_TRACK_TYPES: [&'static CStr; 16] = [
        c"track-list/0/type",
        c"track-list/1/type",
        c"track-list/2/type",
        c"track-list/3/type",
        c"track-list/4/type",
        c"track-list/5/type",
        c"track-list/6/type",
        c"track-list/7/type",
        c"track-list/8/type",
        c"track-list/9/type",
        c"track-list/10/type",
        c"track-list/11/type",
        c"track-list/12/type",
        c"track-list/13/type",
        c"track-list/14/type",
        c"track-list/15/type",
    ];

    /// Compares a libmpv string property against an expected byte slice
    /// directly via raw pointer without allocating a Rust String on the heap.
    #[inline]
    unsafe fn property_string_equals_raw(
        api: &MpvApi,
        handle: *mut MpvHandle,
        name: &CStr,
        expected: &[u8],
    ) -> bool {
        let result = (api.get_property_string)(handle, name.as_ptr());
        if result.is_null() {
            return false;
        }
        let matches = CStr::from_ptr(result).to_bytes() == expected;
        (api.free)(result as *mut c_void);
        matches
    }

    /// Reads a short libmpv string property into a provided
    /// stack buffer, eliminating any heap memory allocations.
    #[inline]
    unsafe fn get_property_str_buf_raw<'a>(
        api: &MpvApi,
        handle: *mut MpvHandle,
        name: &CStr,
        buf: &'a mut [u8],
    ) -> &'a str {
        let result = (api.get_property_string)(handle, name.as_ptr());
        if result.is_null() {
            return "";
        }
        let bytes = CStr::from_ptr(result).to_bytes();
        let len = bytes.len().min(buf.len());
        buf[..len].copy_from_slice(&bytes[..len]);
        (api.free)(result as *mut c_void);
        match std::str::from_utf8(&buf[..len]) {
            Ok(valid_str) => valid_str,
            Err(err) => {
                std::str::from_utf8(&buf[..err.valid_up_to()])
                    .unwrap_or("")
            }
        }
    }

    /// Checks whether at least one video track is present in the container without allocations.
    /// Uses static C-strings for typical indices and a stack buffer.
    unsafe fn video_track_present_raw(
        api: &MpvApi,
        handle: *mut MpvHandle,
    ) -> Option<bool> {
        let track_count =
            Self::get_double_raw(api, handle, c"track-list/count");
        if !track_count.is_finite() || track_count < 0.0 {
            return None;
        }
        let count = (track_count as i64).min(256);
        if count == 0 {
            return None;
        }
        for index in 0..count {
            let is_video = if let Some(&name) =
                Self::STATIC_TRACK_TYPES.get(index as usize)
            {
                Self::property_string_equals_raw(
                    api,
                    handle,
                    name,
                    b"video",
                )
            } else {
                let mut buf = [0u8; 32];
                let mut cursor = std::io::Cursor::new(&mut buf[..]);
                if write!(cursor, "track-list/{index}/type\0").is_err() {
                    false
                } else {
                    match CStr::from_bytes_until_nul(&buf) {
                        Ok(c_name) => Self::property_string_equals_raw(
                            api,
                            handle,
                            c_name,
                            b"video",
                        ),
                        Err(_) => false,
                    }
                }
            };
            if is_video {
                return Some(true);
            }
        }
        Some(false)
    }

    /// Batch-collects dynamic player state under a single mutex lock
    /// using static C-strings without repeated locks or extra allocations.
    pub fn get_playback_state_snapshot(
        &self,
    ) -> Result<crate::commands::PlaybackState, String> {
        self.with_handle(|handle| unsafe {
            let path = Self::get_string_raw(&self.api, handle, c"path");
            let position = Self::get_double_raw(&self.api, handle, c"time-pos");
            let duration = Self::get_double_raw(&self.api, handle, c"duration");
            let frame = Self::get_double_raw(
                &self.api,
                handle,
                c"estimated-frame-number",
            ) as i64;
            let paused_flag = Self::get_flag_raw(&self.api, handle, c"pause");
            let eof_reached = Self::get_flag_raw(&self.api, handle, c"eof-reached");
            let paused = paused_flag || eof_reached;
            let speed_raw = Self::get_double_raw(&self.api, handle, c"speed");
            let speed = if speed_raw <= 0.0 { 1.0 } else { speed_raw };
            let volume = Self::get_double_raw(&self.api, handle, c"volume");

            // aid/sid/vid are cheap (1 FFI each) and change on track switch
            // with the same count — read on every tick.
            // Expensive video_present scan (up to 256 FFI) is cached by (path, count).
            let track_count = Self::get_double_raw(
                &self.api,
                handle,
                c"track-list/count",
            ) as i64;
            let current_aid = Self::get_string_raw(&self.api, handle, c"aid");
            let current_sid = Self::get_string_raw(&self.api, handle, c"sid");
            let current_vid = Self::get_string_raw(&self.api, handle, c"vid");

            let audio_bitrate = if current_aid == "no" {
                0.0
            } else {
                let ab = Self::get_double_raw(&self.api, handle, c"audio-bitrate");
                if ab > 0.0 {
                    ab
                } else {
                    Self::get_double_raw(&self.api, handle, c"packet-audio-bitrate")
                }
            };

            let vb = Self::get_double_raw(&self.api, handle, c"video-bitrate");
            let video_bitrate = if vb > 0.0 {
                vb
            } else {
                Self::get_double_raw(&self.api, handle, c"packet-video-bitrate")
            };

            let dropped_frames = Self::get_double_raw(
                &self.api,
                handle,
                c"vo-delayed-frame-count",
            ) as i64;
            let stream_pos = Self::get_double_raw(&self.api, handle, c"stream-pos");
            let video_track_present = self
                .track_cache
                .lock()
                .ok()
                .and_then(|guard| {
                    guard.as_ref().and_then(|cached| {
                        if cached.path == path && cached.count == track_count {
                            Some(cached.video_present)
                        } else {
                            None
                        }
                    })
                })
                .unwrap_or_else(|| {
                    let present = Self::video_track_present_raw(&self.api, handle);
                    if let Ok(mut guard) = self.track_cache.lock() {
                        *guard = Some(CachedTrackInfo {
                            path: path.clone(),
                            count: track_count,
                            video_present: present,
                        });
                    }
                    present
                });
            let mut vid_buf = [0u8; 32];
            let video_track = Self::get_property_str_buf_raw(
                &self.api,
                handle,
                c"vid",
                &mut vid_buf,
            );
            let (output_width, output_height) =
                Self::resolve_video_output_dimensions(&self.api, handle);
            let (source_width, source_height) =
                Self::resolve_video_source_dimensions(&self.api, handle);
            let output_status = video_output_status_from_properties(
                &path,
                &path,
                video_track_present,
                video_track,
                output_width,
                output_height,
                source_width,
                source_height,
            );

            Ok(crate::commands::PlaybackState {
                position,
                duration,
                frame,
                paused,
                speed,
                volume,
                audio_bitrate,
                video_bitrate,
                dropped_frames,
                stream_pos,
                path,
                video_width: output_status.width,
                video_height: output_status.height,
                source_video_width: output_status.source_width,
                source_video_height: output_status.source_height,
                video_track: output_status.video_track,
                has_video: output_status.has_video,
                video_ready: output_status.ready,
                current_aid,
                current_sid,
                current_vid,
                track_count,
                eof_reached,
            })
        })
    }

    /// Batch-collects all available media tracks under a single mutex
    /// lock using direct libmpv FFI calls without repeated locking.
    /// Checks whether an MP4/MOV stream handler name is a default technical placeholder.
    #[inline]
    fn is_generic_handler_name(name: &str) -> bool {
        let lower = name.trim().to_ascii_lowercase();
        matches!(
            lower.as_str(),
            "" | "soundhandler"
                | "videohandler"
                | "subtitlehandler"
                | "soundmediahandler"
                | "videomediahandler"
                | "textmediahandler"
                | "subtitlemediahandler"
                | "core media audio"
                | "core media video"
                | "core media subtitle"
                | "gpac iso audio handler"
                | "gpac iso video handler"
                | "gpac subtitle handler"
                | "mainconcept mp4 sound media handler"
                | "mainconcept mp4 video media handler"
                | "iso media file produced by google, inc."
        )
    }

    /// Reads a track string property (`track-list/{index}/{suffix}`) without allocating the key name.
    #[inline]
    unsafe fn get_track_prop_string_raw(
        api: &MpvApi,
        handle: *mut MpvHandle,
        index: i64,
        suffix: &str,
        buf: &mut [u8; 64],
    ) -> String {
        let mut cur = std::io::Cursor::new(&mut buf[..]);
        if write!(cur, "track-list/{index}/{suffix}\0").is_ok() {
            if let Ok(c_name) = CStr::from_bytes_until_nul(buf) {
                return Self::get_string_raw(api, handle, c_name);
            }
        }
        String::new()
    }

    /// Reads a track integer property (`track-list/{index}/{suffix}`) without allocating the key name.
    #[inline]
    unsafe fn get_track_prop_int_raw(
        api: &MpvApi,
        handle: *mut MpvHandle,
        index: i64,
        suffix: &str,
        buf: &mut [u8; 64],
    ) -> Option<i64> {
        let mut cur = std::io::Cursor::new(&mut buf[..]);
        if write!(cur, "track-list/{index}/{suffix}\0").is_ok() {
            if let Ok(c_name) = CStr::from_bytes_until_nul(buf) {
                return Self::get_int_opt_raw(api, handle, c_name);
            }
        }
        None
    }

    /// Checks equality of a track string property against a byte slice without heap allocations.
    #[inline]
    unsafe fn track_prop_equals_raw(
        api: &MpvApi,
        handle: *mut MpvHandle,
        index: i64,
        suffix: &str,
        expected: &[u8],
        buf: &mut [u8; 64],
    ) -> bool {
        let mut cur = std::io::Cursor::new(&mut buf[..]);
        if write!(cur, "track-list/{index}/{suffix}\0").is_ok() {
            if let Ok(c_name) = CStr::from_bytes_until_nul(buf) {
                return Self::property_string_equals_raw(api, handle, c_name, expected);
            }
        }
        false
    }

    /// Cascading track title extraction for MKV, MP4, MOV, and WebM.
    ///
    /// 1. `track-list/{i}/title` — direct title property (MKV and streams with a standard title tag).
    /// 2. `track-list/{i}/metadata/name` — QuickTime/MP4 `udta/name` atom (FFmpeg stream metadata "name").
    /// 3. `track-list/{i}/metadata/title` — custom "title" tag in nested metadata.
    /// 4. `track-list/{i}/metadata/handler_name` — hdlr track descriptor (MP4Box, HandBrake), excluding system defaults.
    unsafe fn resolve_track_title_raw(
        api: &MpvApi,
        handle: *mut MpvHandle,
        index: i64,
        buf: &mut [u8; 64],
    ) -> String {
        let direct_title = Self::get_track_prop_string_raw(api, handle, index, "title", buf);
        if !direct_title.trim().is_empty() {
            return direct_title;
        }

        let meta_name = Self::get_track_prop_string_raw(api, handle, index, "metadata/name", buf);
        if !meta_name.trim().is_empty() {
            return meta_name;
        }

        let meta_title = Self::get_track_prop_string_raw(api, handle, index, "metadata/title", buf);
        if !meta_title.trim().is_empty() {
            return meta_title;
        }

        let handler_name = Self::get_track_prop_string_raw(api, handle, index, "metadata/handler_name", buf);
        if !Self::is_generic_handler_name(&handler_name) {
            return handler_name;
        }

        String::new()
    }

    pub fn get_tracks_snapshot(
        &self,
    ) -> Result<Vec<crate::commands::TrackInfo>, String> {
        self.with_handle(|handle| unsafe {
            let current_aid = Self::get_string_raw(&self.api, handle, c"aid");
            let current_sid = Self::get_string_raw(&self.api, handle, c"sid");
            let current_vid = Self::get_string_raw(&self.api, handle, c"vid");
            let count_raw = Self::get_double_raw(
                &self.api,
                handle,
                c"track-list/count",
            );
            let count = if count_raw > 0.0 {
                (count_raw as i64).min(256)
            } else {
                0
            };
            let mut tracks = Vec::with_capacity(count as usize);
            let mut prop_buf = [0u8; 64];

            for i in 0..count {
                let track_type = Self::get_track_prop_string_raw(
                    &self.api, handle, i, "type", &mut prop_buf,
                );
                let id = Self::get_track_prop_int_raw(
                    &self.api, handle, i, "id", &mut prop_buf,
                )
                .unwrap_or(i + 1);

                let title = Self::resolve_track_title_raw(
                    &self.api, handle, i, &mut prop_buf,
                );
                let lang = Self::get_track_prop_string_raw(
                    &self.api, handle, i, "lang", &mut prop_buf,
                );
                let is_selected_by_list = Self::track_prop_equals_raw(
                    &self.api, handle, i, "selected", b"yes", &mut prop_buf,
                );

                let selected = match track_type.as_str() {
                    "audio" => {
                        if current_aid == "no" {
                            false
                        } else if let Ok(aid_id) = current_aid.parse::<i64>() {
                            id == aid_id
                        } else {
                            is_selected_by_list
                        }
                    }
                    "sub" => {
                        if current_sid == "no" {
                            false
                        } else if let Ok(sid_id) = current_sid.parse::<i64>() {
                            id == sid_id
                        } else {
                            is_selected_by_list
                        }
                    }
                    "video" => {
                        if current_vid == "no" {
                            false
                        } else if let Ok(vid_id) = current_vid.parse::<i64>() {
                            id == vid_id
                        } else {
                            is_selected_by_list
                        }
                    }
                    _ => is_selected_by_list,
                };

                let codec = Self::get_track_prop_string_raw(
                    &self.api, handle, i, "codec", &mut prop_buf,
                );
                let external = Self::track_prop_equals_raw(
                    &self.api, handle, i, "external", b"yes", &mut prop_buf,
                );
                let external_filename = if external {
                    Self::get_track_prop_string_raw(
                        &self.api, handle, i, "external-filename", &mut prop_buf,
                    )
                } else {
                    String::new()
                };
                let ff_index = Self::get_track_prop_int_raw(
                    &self.api, handle, i, "ff-index", &mut prop_buf,
                )
                .unwrap_or(-1);

                tracks.push(crate::commands::TrackInfo {
                    id,
                    track_type,
                    title,
                    lang,
                    selected,
                    codec,
                    external,
                    external_filename,
                    ff_index,
                });
            }

            Ok(tracks)
        })
    }

    /// Returns `(codec, channel_count)` of the active audio track.
    ///
    /// For channel count, priority is given to `track-list/{i}/demux-channel-count`
    /// so that with `audio-channels=auto-safe` and WASAPI stereo output
    /// the real source stream channel count (e.g., `6` for 5.1) is shown
    /// rather than the downmixed `2`. When audio is disabled (`aid = "no"`),
    /// returns empty strings.
    pub fn get_active_audio_info(&self) -> (String, String) {
        self.with_handle(|handle| unsafe {
            let current_aid = Self::get_string_raw(&self.api, handle, c"aid");
            if current_aid == "no" {
                return Ok((String::new(), String::new()));
            }

            let target_aid = current_aid.trim().parse::<i64>().ok();
            let count_raw = Self::get_double_raw(&self.api, handle, c"track-list/count");
            let count = if count_raw > 0.0 {
                (count_raw as i64).min(256)
            } else {
                0
            };

            let mut track_codec = String::new();
            let mut demux_channels = String::new();
            let mut prop_buf = [0u8; 64];

            for i in 0..count {
                let track_type = Self::get_track_prop_string_raw(
                    &self.api, handle, i, "type", &mut prop_buf,
                );
                if track_type != "audio" {
                    continue;
                }

                let is_match = if let Some(aid_id) = target_aid {
                    Self::get_track_prop_int_raw(&self.api, handle, i, "id", &mut prop_buf)
                        == Some(aid_id)
                } else {
                    Self::track_prop_equals_raw(
                        &self.api, handle, i, "selected", b"yes", &mut prop_buf,
                    )
                };

                if is_match {
                    track_codec = Self::get_track_prop_string_raw(
                        &self.api, handle, i, "codec", &mut prop_buf,
                    );
                    demux_channels = Self::get_track_prop_string_raw(
                        &self.api, handle, i, "demux-channel-count", &mut prop_buf,
                    );
                    break;
                }
            }

            let prop_codec = Self::get_string_raw(&self.api, handle, c"audio-codec-name");
            let prop_channels =
                Self::get_string_raw(&self.api, handle, c"audio-params/channel-count");

            let codec = if !track_codec.trim().is_empty() {
                track_codec.trim().to_string()
            } else {
                prop_codec.trim().to_string()
            };
            let channels = resolve_audio_channel_count(&demux_channels, &prop_channels);

            Ok((codec, channels))
        })
        .unwrap_or_default()
    }

    /// Returns `(audio_language, subtitle_language)` for the currently active `aid`/`sid` tracks.
    pub fn get_active_track_languages(&self) -> (String, String) {
        self.with_handle(|handle| unsafe {
            let current_aid = Self::get_string_raw(&self.api, handle, c"aid");
            let current_sid = Self::get_string_raw(&self.api, handle, c"sid");
            let want_audio = !current_aid.trim().is_empty() && current_aid.trim() != "no";
            let want_sub = !current_sid.trim().is_empty() && current_sid.trim() != "no";
            if !want_audio && !want_sub {
                return Ok((String::new(), String::new()));
            }

            let target_aid = current_aid.trim().parse::<i64>().ok();
            let target_sid = current_sid.trim().parse::<i64>().ok();
            let count_raw = Self::get_double_raw(&self.api, handle, c"track-list/count");
            let count = if count_raw > 0.0 {
                (count_raw as i64).min(256)
            } else {
                0
            };

            let mut audio_lang = if want_audio { Some(String::new()) } else { None };
            let mut sub_lang = if want_sub { Some(String::new()) } else { None };
            let mut found_audio = !want_audio;
            let mut found_sub = !want_sub;
            let mut prop_buf = [0u8; 64];

            for i in 0..count {
                if found_audio && found_sub {
                    break;
                }
                let track_type = Self::get_track_prop_string_raw(
                    &self.api, handle, i, "type", &mut prop_buf,
                );
                if track_type == "audio" && !found_audio {
                    let is_match = if let Some(aid_id) = target_aid {
                        Self::get_track_prop_int_raw(&self.api, handle, i, "id", &mut prop_buf)
                            == Some(aid_id)
                    } else {
                        Self::track_prop_equals_raw(
                            &self.api, handle, i, "selected", b"yes", &mut prop_buf,
                        )
                    };
                    if is_match {
                        audio_lang = Some(Self::get_track_prop_string_raw(
                            &self.api, handle, i, "lang", &mut prop_buf,
                        ));
                        found_audio = true;
                    }
                } else if track_type == "sub" && !found_sub {
                    let is_match = if let Some(sid_id) = target_sid {
                        Self::get_track_prop_int_raw(&self.api, handle, i, "id", &mut prop_buf)
                            == Some(sid_id)
                    } else {
                        Self::track_prop_equals_raw(
                            &self.api, handle, i, "selected", b"yes", &mut prop_buf,
                        )
                    };
                    if is_match {
                        sub_lang = Some(Self::get_track_prop_string_raw(
                            &self.api, handle, i, "lang", &mut prop_buf,
                        ));
                        found_sub = true;
                    }
                }
            }

            Ok((
                audio_lang.unwrap_or_default(),
                sub_lang.unwrap_or_default(),
            ))
        })
        .unwrap_or_default()
    }

    /// Activates the AnimeJaNai AI upscaling filter in mpv or switches the inference slot
    pub fn enable_ai_upscale(
        &self,
        conf_path: &str,
        models_dir: &str,
        slot: u32,
        backend_changed: bool,
    ) -> Result<(), String> {
        crate::upscale::compatibility::mark_runtime_used();
        use crate::upscale::config::get_inference_dir;

        let norm_conf = conf_path.replace('\\', "/");
        let norm_models_dir = models_dir.replace('\\', "/");

        // Paths to aji.dll, trtexec.exe, and the stats file (required filter parameters).
        // Without trtexec=, the aji_trt filter cannot automatically build .engine on first
        // playback, leading to a silent failure on RTX 20xx/30xx/40xx.
        let inf_dir = get_inference_dir();
        let norm_inf = inf_dir.to_string_lossy().replace('\\', "/");
        let aji_lib = format!("{}/aji.dll", norm_inf);
        let trtexec = format!("{}/trtexec.exe", norm_inf);
        // RIFE models directory next to the ONNX models directory (../rife/ relative to onnx/)
        let rife_dir = std::path::Path::new(models_dir)
            .parent()
            .map(|p| p.join("rife").to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|| format!("{}/rife", norm_models_dir));
        // Inference current-state stats file in the logs/ directory
        let logs_dir = crate::upscale::config::get_logs_dir();
        let stats_path = logs_dir
            .join("current_vf_ai.log")
            .to_string_lossy()
            .replace('\\', "/");

        // Remove legacy currentanimejanai.log if left over in root/parent
        if let Some(parent) = inf_dir.parent() {
            let old_log = parent.join("currentanimejanai.log");
            if old_log.exists() {
                let _ = std::fs::remove_file(old_log);
            }
        }

        let vf_list = self.get_property_string("vf").unwrap_or_default();
        let aji_present = vf_list.contains("aji");

        // Recreate the filter only if it is not yet added or if the compute backend changed
        if !aji_present || backend_changed {
            if aji_present {
                let _ = self.command("vf remove @aji");
            }
            // Full set of animejanai filter parameters.
            // IMPORTANT: The entire filter argument must be wrapped in double quotes ("..."),
            // and internal paths escaped (\"), so the MPV command parser does not split the string on spaces in paths (e.g. "Program Files").
            let cmd_add = format!(
                r#"vf add "@aji:animejanai=lib=\"{}\":conf=\"{}\":model-dir=\"{}\":rife-model-dir=\"{}\":trtexec=\"{}\":stats=\"{}\":slot={}""#,
                aji_lib, norm_conf, norm_models_dir, rife_dir, trtexec, stats_path, slot
            );
            // Do NOT swallow the error: otherwise OSD shows "Enabled", the filter is not inserted in mpv,
            // and diagnostics become impossible (symptom: empty logs, no picture).
            if let Err(e) = self.command(&cmd_add) {
                eprintln!("[L-MPV][Upscale] Ошибка добавления фильтра animejanai: {}", e);
                return Err(format!("Не удалось добавить фильтр апскейлинга в mpv: {}", e));
            }
        }

        // Instant switch of the active slot in AnimeJaNai
        let cmd_slot = format!("vf-command aji slot {}", slot);
        if let Err(e) = self.command(&cmd_slot) {
            eprintln!("[L-MPV][Upscale] Ошибка переключения слота {}: {}", slot, e);
            return Err(format!("Не удалось переключить слот апскейлинга на {}: {}", slot, e));
        }
        self.ai_upscale_active.store(slot > 0, std::sync::atomic::Ordering::Relaxed);
        Ok(())
    }

    /// Sets hwdec depending on the selected backend
    pub fn set_hwdec_for_backend(&self, backend: &str) -> Result<(), String> {
        let hwdec = match backend {
            "TensorRT" => "nvdec",
            "DirectML" => "d3d11va",
            _ => "auto-safe",
        };
        self.set_property_string("hwdec", hwdec)
    }

    /// Completely disables the AI upscaling filter in mpv, clearing the video chain
    pub fn disable_ai_upscale(&self) -> Result<(), String> {
        self.ai_upscale_active.store(false, std::sync::atomic::Ordering::Relaxed);
        let _ = self.command("vf-command aji slot 0");
        let _ = self.command("vf remove @aji");
        let _ = self.set_property_string("hwdec", "auto-safe");
        Ok(())
    }

    /// Returns whether the AI upscaling filter is currently active.
    pub fn is_ai_upscale_active(&self) -> bool {
        self.ai_upscale_active.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Switches the active inference slot in the AnimeJaNai filter on the fly
    #[allow(dead_code)]
    pub fn set_ai_upscale_slot(&self, slot: u32) -> Result<(), String> {
        let cmd = format!("vf-command aji slot {}", slot);
        self.command(&cmd)
    }

    /// Extracts parsed subtitle lines directly from mpv memory (sub-lines or secondary-sub-lines property).
    ///
    /// Requests an MPV_FORMAT_NODE structure from libmpv, parses the array of objects
    /// with start, end, and text fields, strips markup, and properly frees
    /// allocated C memory via mpv_free_node_contents.
    pub fn get_sub_lines(
        &self,
        property_name: &str,
    ) -> Result<Vec<crate::commands::SubtitleLineInfo>, String> {
        self.with_handle(|handle| {
            let c_prop =
                CString::new(property_name).map_err(|e| format!("Ошибка CString: {}", e))?;
            unsafe {
                let mut root_node = std::mem::zeroed::<MpvNode>();
                let err = (self.api.get_property)(
                    handle,
                    c_prop.as_ptr(),
                    MpvFormat::Node,
                    &mut root_node as *mut _ as *mut c_void,
                );
                if err < 0 {
                    return Ok(Vec::new());
                }

                let _guard = MpvNodeResultGuard {
                    api: &self.api,
                    node: &mut root_node,
                };

                let mut lines = Vec::new();
                if root_node.format == MpvFormat::NodeArray {
                    let list_ptr = root_node.u.list;
                    if !list_ptr.is_null() {
                        let list = &*list_ptr;
                        for i in 0..list.num {
                            let item_node = &*list.values.add(i as usize);
                            if item_node.format == MpvFormat::NodeMap {
                                let map_ptr = item_node.u.list;
                                if !map_ptr.is_null() {
                                    let map = &*map_ptr;
                                    if map.keys.is_null() || map.values.is_null() {
                                        continue;
                                    }
                                    let mut start = 0.0;
                                    let mut end = 0.0;
                                    let mut text = String::new();

                                    for j in 0..map.num {
                                        let key_ptr = *map.keys.add(j as usize);
                                        if key_ptr.is_null() {
                                            continue;
                                        }
                                        let key = CStr::from_ptr(key_ptr).to_string_lossy();
                                        let val_node = &*map.values.add(j as usize);

                                        match key.as_ref() {
                                            "start" => {
                                                start = match val_node.format {
                                                    MpvFormat::Double => val_node.u.double_,
                                                    MpvFormat::Int64 => val_node.u.int64 as f64,
                                                    _ => 0.0,
                                                };
                                            }
                                            "end" => {
                                                end = match val_node.format {
                                                    MpvFormat::Double => val_node.u.double_,
                                                    MpvFormat::Int64 => val_node.u.int64 as f64,
                                                    _ => 0.0,
                                                };
                                            }
                                            "text"
                                                if val_node.format == MpvFormat::String
                                                    && !val_node.u.string.is_null() =>
                                            {
                                                text = CStr::from_ptr(val_node.u.string)
                                                    .to_string_lossy()
                                                    .into_owned();
                                            }
                                            _ => {}
                                        }
                                    }

                                    let clean_text = clean_subtitle_text(&text);
                                    if !clean_text.is_empty() {
                                        lines.push(crate::commands::SubtitleLineInfo {
                                            index: lines.len() + 1,
                                            start,
                                            end,
                                            text: clean_text,
                                            raw: Some(text),
                                            ..Default::default()
                                        });
                                    }
                                }
                            }
                        }
                    }
                }

                Ok(lines)
            }
        })
    }
}

/// Determines the displayed audio channel count.
/// Priority: source demuxer channel count (`demux-channel-count`), then
/// `audio-params/channel-count` as a fallback. Values `<= 0` are ignored.
pub(crate) fn resolve_audio_channel_count(
    demux_channel_count: &str,
    param_channel_count: &str,
) -> String {
    for raw in [demux_channel_count, param_channel_count] {
        let trimmed = raw.trim();
        if let Ok(count) = trimmed.parse::<u32>() {
            if count > 0 {
                return count.to_string();
            }
        }
    }
    String::new()
}

/// Cleans subtitle text.
///
/// The single implementation lives in `crate::commands::subtitles`;
/// here is only a thin re-export alias for call-site readability
/// inside `get_sub_lines` (the two copies previously diverged).
fn clean_subtitle_text(text: &str) -> String {
    crate::commands::clean_subtitle_text(text)
}

impl Drop for MpvManager {
    fn drop(&mut self) {
        if let Ok(handle) = self.handle.lock() {
            if !(*handle).is_null() {
                unsafe {
                    (self.api.destroy)(*handle);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn copy_bgr0_frame_handles_positive_stride() {
        let data = vec![
            1, 2, 3, 4, 5, 6, 7, 8, 90, 91, 9, 10, 11, 12, 13, 14, 15, 16, 92, 93,
        ];
        let result = copy_bgr0_frame(&data, 2, 2, 10).unwrap();
        assert_eq!(result, vec![1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15]);
    }

    #[test]
    fn copy_bgr0_frame_rejects_negative_stride() {
        let data = vec![
            9, 10, 11, 12, 13, 14, 15, 16, 90, 91, 1, 2, 3, 4, 5, 6, 7, 8, 92, 93,
        ];
        assert!(copy_bgr0_frame(&data, 2, 2, -10).is_err());
    }

    #[test]
    fn video_output_status_requires_matching_path_track_and_dimensions() {
        let ready = video_output_status_from_properties(
            "movie.mkv",
            "movie.mkv",
            Some(true),
            "1",
            1920.0,
            1080.0,
            1440,
            1080,
        );
        assert_eq!(
            ready,
            VideoOutputStatus {
                width: 1920,
                height: 1080,
                source_width: 1440,
                source_height: 1080,
                video_track: Some(true),
                has_video: true,
                ready: true,
            }
        );
        let mismatched = video_output_status_from_properties(
            "movie.mkv",
            "other.mkv",
            Some(true),
            "1",
            1920.0,
            1080.0,
            1440,
            1080,
        );
        assert!(!mismatched.ready);
        assert_eq!((mismatched.source_width, mismatched.source_height), (0, 0));
        assert!(
            !video_output_status_from_properties(
                "movie.mkv",
                "movie.mkv",
                Some(true),
                "no",
                1920.0,
                1080.0,
                1440,
                1080,
            )
            .ready
        );
        assert!(
            !video_output_status_from_properties(
                "movie.mkv",
                "movie.mkv",
                None,
                "1",
                1920.0,
                1080.0,
                1440,
                1080,
            )
            .ready
        );
        assert!(
            !video_output_status_from_properties(
                "movie.mkv",
                "movie.mkv",
                Some(true),
                "1",
                0.0,
                1080.0,
                0,
                1080,
            )
            .ready
        );
        assert!(
            !video_output_status_from_properties(
                "movie.mkv",
                "movie.mkv",
                Some(true),
                "1",
                f64::NAN,
                f64::INFINITY,
                0,
                0,
            )
            .ready
        );
        assert_eq!(positive_video_dimension(853.33), 853);
        assert_eq!(positive_video_dimension(853.67), 854);
        assert!(video_paths_match(r"D:\Video\Test.mkv", "d:/video/test.mkv"));
        assert!(!video_paths_match("", "d:/video/test.mkv"));
    }

    #[test]
    fn copy_bgr0_frame_rejects_invalid_bounds() {
        assert!(copy_bgr0_frame(&[0; 7], 2, 2, 8).is_err());
        assert!(copy_bgr0_frame(&[0; 16], 2, 2, 7).is_err());
    }

    #[test]
    fn set_deinterlace_mode_supports_all_ui_modes_with_bundled_libmpv() {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        if !manifest_dir.join("libmpv-2.dll").exists() {
            return;
        }
        let temp_dir = std::env::temp_dir().join(format!(
            "l_mpv_deint_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&temp_dir);
        std::fs::create_dir_all(&temp_dir).unwrap();

        unsafe {
            let api = MpvManager::load_mpv_api(&manifest_dir).unwrap();
            let handle = (api.create)();
            assert!(!handle.is_null());
            MpvManager::set_option(&api, handle, "vo", "null");
            MpvManager::set_option(&api, handle, "ao", "null");
            MpvManager::set_option(&api, handle, "terminal", "no");
            assert_eq!((api.initialize)(handle), 0);

            let mgr = MpvManager {
                handle: Mutex::new(handle),
                api,
                track_cache: Mutex::new(None),
                ai_upscale_active: std::sync::atomic::AtomicBool::new(false),
            };

            mgr.set_deinterlace_mode("yadif").unwrap();
            assert_eq!(mgr.get_property_string("deinterlace").unwrap(), "no");
            let vf_yadif = mgr.get_property_string("vf").unwrap_or_default();
            assert!(vf_yadif.contains("deint"), "vf={vf_yadif}");
            assert!(vf_yadif.contains("send_frame"), "vf={vf_yadif}");

            mgr.set_deinterlace_mode("yadif2x").unwrap();
            assert_eq!(mgr.get_property_string("deinterlace").unwrap(), "no");
            let vf_yadif2x = mgr.get_property_string("vf").unwrap_or_default();
            assert!(vf_yadif2x.contains("deint"), "vf={vf_yadif2x}");
            assert!(vf_yadif2x.contains("send_field"), "vf={vf_yadif2x}");

            mgr.set_deinterlace_mode("auto").unwrap();
            assert_eq!(mgr.get_property_string("deinterlace").unwrap(), "auto");
            let vf_auto = mgr.get_property_string("vf").unwrap_or_default();
            assert!(!vf_auto.contains("deint"), "vf={vf_auto}");

            mgr.set_deinterlace_mode("no").unwrap();
            assert_eq!(mgr.get_property_string("deinterlace").unwrap(), "no");
            let vf_no = mgr.get_property_string("vf").unwrap_or_default();
            assert!(!vf_no.contains("deint"), "vf={vf_no}");

            assert!(mgr.set_deinterlace_mode("invalid").is_err());
        }

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn resolve_audio_channel_count_prefers_demux_channels() {
        assert_eq!(resolve_audio_channel_count("6", "2"), "6");
        assert_eq!(resolve_audio_channel_count(" 8 ", "2"), "8");
        assert_eq!(resolve_audio_channel_count("", "2"), "2");
        assert_eq!(resolve_audio_channel_count("0", "6"), "6");
        assert_eq!(resolve_audio_channel_count("0", "0"), "");
        assert_eq!(resolve_audio_channel_count("", ""), "");
    }

    #[test]
    fn neutral_video_fidelity_options_are_accepted_by_libmpv() {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        if !manifest_dir.join("libmpv-2.dll").exists() {
            return;
        }
        unsafe {
            let api = MpvManager::load_mpv_api(&manifest_dir).unwrap();
            let handle = (api.create)();
            assert!(!handle.is_null());
            let options = [
                ("vo", "null"),
                ("ao", "null"),
                ("terminal", "no"),
                ("scaler-resizes-only", "yes"),
                ("scale", "spline36"),
                ("cscale", "spline36"),
                ("dscale", "mitchell"),
                ("correct-downscaling", "yes"),
                ("linear-downscaling", "yes"),
                ("sigmoid-upscaling", "yes"),
                ("sharpen", "0"),
                ("brightness", "0"),
                ("contrast", "0"),
                ("saturation", "0"),
                ("gamma", "0"),
                ("hue", "0"),
                ("deband", "no"),
                ("interpolation", "no"),
                ("target-colorspace-hint", "yes"),
                ("tone-mapping", "auto"),
                ("hdr-compute-peak", "yes"),
                ("gamut-mapping-mode", "perceptual"),
            ];
            for (k, v) in options {
                let ck = CString::new(k).unwrap();
                let cv = CString::new(v).unwrap();
                let rc = (api.set_option_string)(handle, ck.as_ptr(), cv.as_ptr());
                assert!(rc >= 0, "libmpv rejected option {k}={v}: code {rc}");
            }
            assert_eq!((api.initialize)(handle), 0);
            (api.destroy)(handle);
        }
    }
}
