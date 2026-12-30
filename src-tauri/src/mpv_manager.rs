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


mod audio_sync;
mod event_monitor;
pub use event_monitor::MonitorCallbacks;
pub(crate) mod preview;
mod preview_image;
mod frame_capture;
mod screenshot;
mod track_queries;
mod video_pipeline;
pub use video_pipeline::AjiFilterState;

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
            .map_err(|e| format!("Failed to load {}: {}", dll_name, e))?;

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


pub struct MpvManager {
    handle: Mutex<*mut MpvHandle>,
    api: MpvApi,
    event_monitor: Mutex<Option<event_monitor::EventMonitor>>,
    track_cache: Mutex<Option<track_queries::CachedTrackInfo>>,
    ai_upscale_active: std::sync::atomic::AtomicBool,
    audio_switch_generation: std::sync::atomic::AtomicU64,
    window_hwnd: std::sync::atomic::AtomicIsize,
    hdr_state: Mutex<video_pipeline::HdrPipelineState>,
}

unsafe impl Send for MpvManager {}
unsafe impl Sync for MpvManager {}

impl MpvManager {
    /// Wraps an already created mpv handle and loaded dynamic API table.
    fn from_raw_parts(handle: *mut MpvHandle, api: MpvApi) -> Self {
        Self {
            handle: Mutex::new(handle),
            api,
            event_monitor: Mutex::new(None),
            track_cache: Mutex::new(None),
            ai_upscale_active: std::sync::atomic::AtomicBool::new(false),
            audio_switch_generation: std::sync::atomic::AtomicU64::new(0),
            window_hwnd: std::sync::atomic::AtomicIsize::new(0),
            hdr_state: Mutex::new(video_pipeline::HdrPipelineState::default()),
        }
    }

    /// Starts the dedicated libmpv event/log monitor used for live upscale diagnostics.
    pub fn start_event_monitor(&self, callbacks: event_monitor::MonitorCallbacks) -> Result<(), String> {
        let mut monitor_slot = self
            .event_monitor
            .lock()
            .map_err(|_| "Event monitor mutex poisoned".to_string())?;
        if monitor_slot.is_some() {
            return Ok(());
        }
        let handle = self
            .handle
            .lock()
            .map_err(|_| "mpv handle mutex poisoned".to_string())?;
        if handle.is_null() {
            return Err("mpv context is not initialized".to_string());
        }
        // SAFETY: `handle` is live and `self.api` outlives `event_monitor` (which is explicitly
        // shut down before `self.api.destroy(*handle)` in `Drop for MpvManager`).
        let monitor = unsafe { event_monitor::EventMonitor::start(&self.api, *handle, callbacks)? };
        *monitor_slot = Some(monitor);
        Ok(())
    }

    /// Clears the cached `ai_upscale_active` flag without re-entering mpv commands.
    pub fn clear_ai_upscale_active_flag(&self) {
        self.ai_upscale_active
            .store(false, std::sync::atomic::Ordering::Relaxed);
    }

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
        Err("libmpv-2.dll / mpv-2.dll not found. Place the library next to the executable."
            .to_string())
    }

    /// Creates a new mpv manager instance.
    pub fn new(portable_dir: &Path, saved_settings: &crate::commands::AppSettings) -> Result<Self, String> {
        unsafe {
            let api = crate::startup_profiler::measure("mpv_api_load", || {
                Self::load_mpv_api(portable_dir)
            })?;

            let options_started = std::time::Instant::now();
            let handle = (api.create)();
            if handle.is_null() {
                return Err("mpv_create returned a null handle".to_string());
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

            // ─── HDR support (auto-matched to Windows HDR/SDR display state) ───
            let initial_display = crate::hdr_display::detect_display_hdr_for_hwnd(None).unwrap_or_default();
            let hdr_target_mode = crate::hdr_display::HdrTargetMode::from_str_or_default(
                saved_settings.hdr_target_mode.as_deref().unwrap_or("auto"),
            );
            let resolved_hdr = crate::hdr_display::resolve_hdr_config(
                hdr_target_mode,
                initial_display,
                saved_settings.tone_mapping.as_deref(),
            );
            for (name, value) in resolved_hdr.properties() {
                Self::set_option(&api, handle, name.to_str().unwrap(), value.to_str().unwrap());
            }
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
            // 2. Positioning without font replacement: `sub-pos` applies to ASS
            // layout (required for the UI-avoidance lift) without forcing the
            // user's plain-text fonts/colors onto authored styles.
            // Must stay `yes` permanently: toggling it at runtime re-inits the
            // ASS renderer (UPDATE_SUB_HARD) and drops the live event, so
            // positioned signs never come back on pause (issue #44).
            Self::set_option(&api, handle, "sub-ass-override", "yes");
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
            crate::startup_profiler::span("mpv_create_and_options", options_started.elapsed());

            // Initialize mpv context
            let err = crate::startup_profiler::measure("mpv_initialize", || {
                (api.initialize)(handle)
            });
            if err < 0 {
                (api.destroy)(handle);
                return Err(format!("mpv_initialize failed: error {}", err));
            }

            let manager = Self::from_raw_parts(handle, api);
            manager.init_hdr_pipeline_state(
                hdr_target_mode,
                initial_display,
                saved_settings.tone_mapping.as_deref(),
            );

            if saved_settings.dolby_vision_safe_mode.unwrap_or(false) {
                crate::startup_profiler::measure("mpv_dv_safe_mode", || {
                    if let Err(err) = manager.set_dolby_vision_safe_mode(true) {
                        crate::logging::log_warn(
                            "hdr/dvsafe",
                            &format!("Failed to initialize Dolby Vision Safe Mode: {err}"),
                        );
                    }
                });
            }

            if let Some(ref mode) = saved_settings.deinterlace_mode {
                if matches!(mode.as_str(), "no" | "auto" | "yadif" | "yadif2x") {
                    crate::startup_profiler::measure("mpv_deinterlace", || {
                        let _ = manager.set_deinterlace_mode(mode);
                    });
                }
            }

            Ok(manager)
        }
    }


    /// Internal helper for safe handle access
    fn with_handle<F, R>(&self, f: F) -> Result<R, String>
    where
        F: FnOnce(*mut MpvHandle) -> Result<R, String>,
    {
        let handle = self
            .handle
            .lock()
            .map_err(|_| "Failed to lock the mpv handle".to_string())?;
        if handle.is_null() {
            return Err("The mpv client is not initialized".to_string());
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


    pub fn command(&self, cmd: &str) -> Result<(), String> {
        self.with_handle(|handle| {
            let c_cmd = CString::new(cmd).map_err(|e| format!("Invalid mpv command string: {}", e))?;
            unsafe {
                let err = (self.api.command_string)(handle, c_cmd.as_ptr());
                if err < 0 {
                    Err(format!("mpv command failed: error {}", err))
                } else {
                    Ok(())
                }
            }
        })
    }

    pub fn get_property_string(&self, name: &str) -> Result<String, String> {
        self.with_handle(|handle| {
            let c_name = CString::new(name).map_err(|e| format!("Invalid mpv property name: {}", e))?;
            unsafe {
                let result = (self.api.get_property_string)(handle, c_name.as_ptr());
                if result.is_null() {
                    return Err(format!("mpv property '{}' is unavailable", name));
                }
                let value = CStr::from_ptr(result).to_string_lossy().into_owned();
                (self.api.free)(result as *mut c_void);
                Ok(value)
            }
        })
    }

    pub fn get_property_double(&self, name: &str) -> Result<f64, String> {
        self.with_handle(|handle| {
            let c_name = CString::new(name).map_err(|e| format!("Invalid mpv property name: {}", e))?;
            unsafe {
                let mut value: c_double = 0.0;
                let err = (self.api.get_property)(
                    handle,
                    c_name.as_ptr(),
                    MpvFormat::Double,
                    &mut value as *mut c_double as *mut c_void,
                );
                if err < 0 {
                    Err(format!("Could not read mpv property '{}': error {}", name, err))
                } else {
                    Ok(value)
                }
            }
        })
    }

    pub fn set_property_string(&self, name: &str, value: &str) -> Result<(), String> {
        self.with_handle(|handle| {
            let c_name = CString::new(name).map_err(|e| format!("Invalid mpv property name: {}", e))?;
            let c_value = CString::new(value).map_err(|e| format!("Invalid mpv property value: {}", e))?;
            unsafe {
                let err = (self.api.set_property_string)(handle, c_name.as_ptr(), c_value.as_ptr());
                if err < 0 {
                    Err(format!("Could not set mpv property '{}': error {}", name, err))
                } else {
                    Ok(())
                }
            }
        })
    }

    pub fn set_property_double(&self, name: &str, value: f64) -> Result<(), String> {
        self.with_handle(|handle| {
            let c_name = CString::new(name).map_err(|e| format!("Invalid mpv property name: {}", e))?;
            unsafe {
                let mut val = value;
                let err = (self.api.set_property)(
                    handle,
                    c_name.as_ptr(),
                    MpvFormat::Double,
                    &mut val as *mut c_double as *mut c_void,
                );
                if err < 0 {
                    Err(format!("Could not set mpv property '{}': error {}", name, err))
                } else {
                    Ok(())
                }
            }
        })
    }

    pub fn get_property_bool(&self, name: &str) -> Result<bool, String> {
        self.with_handle(|handle| {
            let c_name = CString::new(name).map_err(|e| format!("Invalid mpv property name: {}", e))?;
            unsafe {
                let mut value: c_int = 0;
                let err = (self.api.get_property)(
                    handle,
                    c_name.as_ptr(),
                    MpvFormat::Flag,
                    &mut value as *mut c_int as *mut c_void,
                );
                if err < 0 {
                    Err(format!("Could not read mpv property '{}': error {}", name, err))
                } else {
                    Ok(value != 0)
                }
            }
        })
    }

    #[inline]
    unsafe fn get_double_raw(api: &MpvApi, handle: *mut MpvHandle, name: &CStr) -> f64 {
        Self::get_double_opt_raw(api, handle, name).unwrap_or(0.0)
    }

    #[inline]
    unsafe fn get_double_opt_raw(
        api: &MpvApi,
        handle: *mut MpvHandle,
        name: &CStr,
    ) -> Option<f64> {
        let mut value: c_double = 0.0;
        let err = (api.get_property)(
            handle,
            name.as_ptr(),
            MpvFormat::Double,
            &mut value as *mut c_double as *mut c_void,
        );
        if err >= 0 && value.is_finite() {
            Some(value)
        } else {
            None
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


}


impl Drop for MpvManager {
    fn drop(&mut self) {
        // Destroy the secondary monitor client before destroying the main handle.
        let monitor = self
            .event_monitor
            .lock()
            .ok()
            .and_then(|mut slot| slot.take());
        if let Some(mut monitor) = monitor {
            monitor.shutdown();
        }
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
    use super::screenshot::copy_bgr0_frame;
    use super::track_queries::{
        VideoOutputStatus, positive_video_dimension, resolve_audio_channel_count,
        video_output_status_from_properties, video_paths_match,
    };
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

            let mgr = MpvManager::from_raw_parts(handle, api);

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
    fn hdr_options_and_dolby_vision_filter_work_with_bundled_libmpv() {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let dll_dir = [manifest_dir.clone(), manifest_dir.join("binaries")]
            .into_iter()
            .find(|d| d.join("libmpv-2.dll").exists());
        let Some(dll_dir) = dll_dir else { return };

        unsafe {
            let api = MpvManager::load_mpv_api(&dll_dir).unwrap();
            let handle = (api.create)();
            assert!(!handle.is_null());
            MpvManager::set_option(&api, handle, "vo", "null");
            MpvManager::set_option(&api, handle, "ao", "null");
            MpvManager::set_option(&api, handle, "terminal", "no");
            assert_eq!((api.initialize)(handle), 0);

            let mgr = MpvManager::from_raw_parts(handle, api);

            // The named enhancement-layer filter coexists with deinterlacing.
            mgr.set_deinterlace_mode("yadif").unwrap();
            mgr.set_dolby_vision_safe_mode(true).unwrap();
            assert!(mgr.is_dolby_vision_safe_mode());
            let vf_active = mgr.get_property_string("vf").unwrap_or_default();
            assert!(vf_active.contains("dvsafe"), "vf={vf_active}");
            assert!(vf_active.contains("enhancement-layer"), "vf={vf_active}");
            assert!(!vf_active.contains("dolbyvision=no"), "vf={vf_active}");
            assert!(vf_active.contains("deint"), "vf={vf_active}");

            mgr.set_dolby_vision_safe_mode(false).unwrap();
            assert!(!mgr.is_dolby_vision_safe_mode());
            let vf_cleared = mgr.get_property_string("vf").unwrap_or_default();
            assert!(!vf_cleared.contains("dvsafe"), "vf={vf_cleared}");
            assert!(vf_cleared.contains("deint"), "vf={vf_cleared}");

            mgr.init_hdr_pipeline_state(
                crate::hdr_display::HdrTargetMode::HdrPassthrough,
                crate::hdr_display::DisplayHdrStatus::default(),
                None,
            );
            mgr.set_hdr_target_mode(crate::hdr_display::HdrTargetMode::SdrToneMap).unwrap();
            assert_eq!(mgr.get_property_string("target-trc").unwrap(), "bt.1886");
            assert_eq!(mgr.get_property_string("target-prim").unwrap(), "bt.709");
            assert_eq!(mgr.get_property_string("tone-mapping").unwrap(), "bt.2390");
            mgr.set_hdr_tone_mapping("spline").unwrap();
            mgr.set_hdr_target_mode(crate::hdr_display::HdrTargetMode::HdrPassthrough).unwrap();
            assert_eq!(mgr.get_property_string("target-trc").unwrap(), "auto");
            assert_eq!(mgr.get_property_string("target-prim").unwrap(), "auto");
            assert_eq!(mgr.get_property_string("tone-mapping").unwrap(), "spline");
            assert_eq!(mgr.get_property_string("target-colorspace-hint-mode").unwrap(), "source");

            use crate::hdr_display::{DisplayHdrStatus, HdrTargetMode};
            let hdr = DisplayHdrStatus {
                hdr_supported: true,
                hdr_enabled: true,
                bits_per_channel: 10,
            };
            assert_eq!(mgr.update_display_hdr(Some(hdr)), Some(hdr));
            mgr.set_hdr_target_mode(HdrTargetMode::Auto).unwrap();
            assert_eq!(mgr.update_display_hdr(None), None);
            assert_eq!(mgr.current_display_hdr_status(), hdr);
            assert_eq!(mgr.get_property_string("target-colorspace-hint").unwrap(), "yes");

            let sdr = DisplayHdrStatus::default();
            assert_eq!(mgr.update_display_hdr(Some(sdr)), Some(sdr));
            assert_eq!(mgr.get_property_string("target-colorspace-hint").unwrap(), "no");
        }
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

    /// Writes a 12 s mono 8 kHz sine WAV for tests (no external tools needed).
    fn write_test_tone(path: &std::path::Path) {
        use std::io::Write;
        let sample_rate = 8000u32;
        let seconds = 12u32;
        let n = (sample_rate * seconds) as usize;
        let mut data = Vec::with_capacity(44 + n * 2);
        data.extend_from_slice(b"RIFF");
        data.extend_from_slice(&((36 + n * 2) as u32).to_le_bytes());
        data.extend_from_slice(b"WAVEfmt ");
        data.extend_from_slice(&16u32.to_le_bytes());
        data.extend_from_slice(&1u16.to_le_bytes());
        data.extend_from_slice(&1u16.to_le_bytes());
        data.extend_from_slice(&sample_rate.to_le_bytes());
        data.extend_from_slice(&(sample_rate * 2).to_le_bytes());
        data.extend_from_slice(&2u16.to_le_bytes());
        data.extend_from_slice(&16u16.to_le_bytes());
        data.extend_from_slice(b"data");
        data.extend_from_slice(&((n * 2) as u32).to_le_bytes());
        for i in 0..n {
            let t = i as f64 / sample_rate as f64;
            let s = (f64::sin(2.0 * std::f64::consts::PI * 440.0 * t) * 8000.0) as i16;
            data.extend_from_slice(&s.to_le_bytes());
        }
        let mut file = std::fs::File::create(path).unwrap();
        file.write_all(&data).unwrap();
    }

    /// Regression test for issue #44: shifting only `sub-pos` (never toggling
    /// `sub-ass-override`) keeps the positioned sign alive while paused.
    ///
    /// Requires the bundled libmpv-2.dll next to the crate or in `binaries/`;
    /// skipped otherwise (same pattern as the other native tests).
    #[test]
    fn sub_pos_only_lift_keeps_sign_on_pause() {
        let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let dll_dir = [manifest.clone(), manifest.join("binaries")]
            .into_iter()
            .find(|d| d.join("libmpv-2.dll").exists());
        let Some(dll_dir) = dll_dir else { return };

        let root = std::env::temp_dir().join(format!(
            "lmpv-subpos-sign-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();

        write_test_tone(&root.join("tone.wav"));
        std::fs::write(
            root.join("sign.ass"),
            "[Script Info]\nScriptType: v4.00+\nPlayResX: 1280\nPlayResY: 720\n\n\
             [V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n\
             Style: Sign,Arial,60,&H000000FF,&H000000FF,&H00000000,&H80000000,1,0,0,0,100,100,0,0,1,3,0,8,10,10,10,1\n\
             Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,30,1\n\n\
             [Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n\
             Dialogue: 0,0:00:00.00,0:00:12.00,Sign,,0,0,0,,{\\pos(640,150)}SIGN-12345\n\
             Dialogue: 0,0:00:01.00,0:00:11.00,Default,,0,0,0,,Hello dialogue\n",
        )
        .unwrap();

        // Hard-link the DLL so MpvManager::new finds it in the temp portable dir
        // (falls back to a full copy across drives).
        let _ = std::fs::remove_file(root.join("libmpv-2.dll"));
        if std::fs::hard_link(dll_dir.join("libmpv-2.dll"), root.join("libmpv-2.dll")).is_err() {
            std::fs::copy(dll_dir.join("libmpv-2.dll"), root.join("libmpv-2.dll")).unwrap();
        }

        let mgr =
            MpvManager::new(&root, &crate::commands::AppSettings::default()).unwrap();
        mgr.set_property_string("vo", "null").unwrap();
        mgr.set_property_string("ao", "null").unwrap();
        // Init invariant from the fix: override is `yes` from the start.
        assert_eq!(
            mgr.get_property_string("sub-ass-override").unwrap(),
            "yes"
        );

        let wav = root.join("tone.wav").to_string_lossy().replace('\\', "/");
        let ass = root.join("sign.ass").to_string_lossy().replace('\\', "/");
        mgr.command(&format!("loadfile \"{wav}\"")).unwrap();
        // Wait for the demuxer: sub-add before the file is open fails.
        let mut opened = false;
        for _ in 0..100 {
            if let Ok(d) = mgr.get_property_string("duration") {
                if d.parse::<f64>().unwrap_or(0.0) > 0.0 {
                    opened = true;
                    break;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        assert!(opened, "test media never opened");
        // Same two-step approach as the player: `sub-add cached` + manual `sid` switch.
        mgr.command(&format!("sub-add \"{ass}\" cached")).unwrap();
        mgr.set_property_string("sid", "1").unwrap();

        // Wait for playback position, then pause on the sign.
        let mut pos = 0.0;
        for _ in 0..100 {
            if let Some(p) = mgr
                .get_property_string("time-pos")
                .ok()
                .and_then(|s| s.parse::<f64>().ok())
            {
                pos = p;
                if pos > 2.0 {
                    break;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        assert!(pos > 2.0, "playback never advanced, time-pos={pos}");
        mgr.command("set pause yes").unwrap();

        let has_sign = || {
            mgr.get_sub_lines("sub-lines")
                .map(|lines| {
                    lines.iter().any(|l| l.text.contains("SIGN-12345"))
                })
                .unwrap_or(false)
        };
        for _ in 0..50 {
            if has_sign() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        assert!(has_sign(), "sign event never appeared in sub-lines");

        // The fixed path: shift only sub-pos while paused.
        crate::subtitle_position::update(&mgr, true, 720.0, 104.0).unwrap();
        let lifted: f64 = mgr
            .get_property_string("sub-pos")
            .unwrap()
            .parse()
            .unwrap();
        assert!(
            (lifted - 85.55).abs() < 0.5,
            "sub-pos not lifted as expected, got {lifted}"
        );
        assert!(
            has_sign(),
            "BUG #44: positioned sign vanished after sub-pos-only lift on pause"
        );
        assert_eq!(
            mgr.get_property_string("sub-ass-override").unwrap(),
            "yes",
            "override must stay untouched by the lift"
        );

        // Restore and verify the sign is still there.
        crate::subtitle_position::update(&mgr, false, 0.0, 0.0).unwrap();
        assert!(
            has_sign(),
            "BUG #44: positioned sign vanished after sub-pos restore on pause"
        );
        assert_eq!(
            mgr.get_property_string("sub-ass-override").unwrap(),
            "yes"
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
