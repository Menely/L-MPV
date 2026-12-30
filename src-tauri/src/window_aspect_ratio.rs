// Copyright (c) 2026 L-MPV Developers
// Proportional window scaling module (Aspect Ratio Lock).
//
// Implements hardware-smooth aspect ratio locking of the player window
// during interactive resizing from any edge or corner via Win32 Subclassing
// of WM_SIZING window messages (comctl32).

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{BOOL, HWND, LPARAM, LRESULT, RECT, WPARAM};
#[cfg(target_os = "windows")]
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
#[cfg(target_os = "windows")]
use windows::Win32::UI::Shell::{
    DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass,
};
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{
    WM_DESTROY, WM_DPICHANGED, WM_SIZING, WMSZ_BOTTOM, WMSZ_BOTTOMLEFT, WMSZ_BOTTOMRIGHT,
    WMSZ_LEFT, WMSZ_RIGHT, WMSZ_TOP, WMSZ_TOPLEFT, WMSZ_TOPRIGHT,
};

/// Unique window subclass identifier for L-MPV in comctl32.
#[cfg(target_os = "windows")]
const L_MPV_ASPECT_RATIO_SUBCLASS_ID: usize = 0x4C4D5056; // ASCII "LMPV"

/// Default reference window aspect ratio (16:9).
pub const DEFAULT_ASPECT_RATIO: f64 = 16.0 / 9.0;

/// Minimum allowed window width (in logical pixels).
pub const MIN_WINDOW_WIDTH: f64 = 400.0;

/// Minimum allowed window height (in logical pixels).
pub const MIN_WINDOW_HEIGHT: f64 = 220.0;

/// Global atomic store of the current aspect ratio (f64 bit representation).
static CURRENT_ASPECT_RATIO_BITS: AtomicU64 = AtomicU64::new(0);

/// Global atomic toggle controlling whether `WM_SIZING` locks window aspect ratio.
static LOCK_WINDOW_ASPECT_RATIO: AtomicBool = AtomicBool::new(true);

/// Cached window DPI scale factor (f64 bits), initialized in `window_setup` and refreshed on `WM_DPICHANGED`.
static CURRENT_SCALE_FACTOR_BITS: AtomicU64 = AtomicU64::new(0);

/// Sets whether interactive window resizing preserves the video aspect ratio.
pub fn set_aspect_ratio_lock_enabled(enabled: bool) {
    LOCK_WINDOW_ASPECT_RATIO.store(enabled, Ordering::Release);
}

/// Returns whether interactive window resizing preserves the video aspect ratio.
pub fn is_aspect_ratio_lock_enabled() -> bool {
    LOCK_WINDOW_ASPECT_RATIO.load(Ordering::Acquire)
}

/// Updates the cached DPI scale factor used to convert logical min bounds into physical pixels.
pub fn set_window_scale_factor(scale: f64) {
    if scale.is_finite() && (0.5..=8.0).contains(&scale) {
        CURRENT_SCALE_FACTOR_BITS.store(scale.to_bits(), Ordering::Release);
    }
}

/// Returns the active DPI scale factor (defaults to `1.0`).
pub fn get_window_scale_factor() -> f64 {
    let bits = CURRENT_SCALE_FACTOR_BITS.load(Ordering::Acquire);
    if bits == 0 {
        1.0
    } else {
        let val = f64::from_bits(bits);
        if val.is_finite() && (0.5..=8.0).contains(&val) {
            val
        } else {
            1.0
        }
    }
}

/// Sets the current target video stream aspect ratio.
///
/// Ignores invalid values (NaN, infinities, negative, or extreme numbers).
pub fn set_current_aspect_ratio(ratio: f64) {
    if ratio.is_finite() && ratio > 0.1 && ratio < 10.0 {
        CURRENT_ASPECT_RATIO_BITS.store(ratio.to_bits(), Ordering::Release);
    }
}

/// Resets the current window aspect ratio to default (16:9).
pub fn reset_aspect_ratio() {
    CURRENT_ASPECT_RATIO_BITS.store(DEFAULT_ASPECT_RATIO.to_bits(), Ordering::Release);
}

/// Returns the active target aspect ratio of the player window.
pub fn get_current_aspect_ratio() -> f64 {
    let bits = CURRENT_ASPECT_RATIO_BITS.load(Ordering::Acquire);
    if bits == 0 {
        DEFAULT_ASPECT_RATIO
    } else {
        let val = f64::from_bits(bits);
        if val.is_finite() && val > 0.1 && val < 10.0 {
            val
        } else {
            DEFAULT_ASPECT_RATIO
        }
    }
}

/// Physical or logical min/max sizing bounds for aspect-ratio clamping.
#[derive(Debug, Clone, Copy)]
pub struct ResizeBounds {
    pub min_w: f64,
    pub min_h: f64,
    pub max_w: f64,
    pub max_h: f64,
}

impl ResizeBounds {
    pub const fn logical_min() -> Self {
        Self {
            min_w: MIN_WINDOW_WIDTH,
            min_h: MIN_WINDOW_HEIGHT,
            max_w: f64::INFINITY,
            max_h: f64::INFINITY,
        }
    }
}

/// Adjusts dimensions (w, h) to the given aspect ratio while respecting minimum limits.
pub fn clamp_dimensions_to_ratio(
    w: f64,
    h: f64,
    ratio: f64,
    prioritize_width: bool,
) -> (f64, f64) {
    clamp_dimensions_to_ratio_within_bounds(
        w,
        h,
        ratio,
        ResizeBounds::logical_min(),
        prioritize_width,
    )
}

/// Adjusts dimensions `(w, h)` to `ratio` while respecting both minimum dimensions
/// and optional maximum monitor work-area bounds (never allowing vertical or ultrawide
/// videos to expand off-screen past `bounds.max_w`/`bounds.max_h`).
pub fn clamp_dimensions_to_ratio_within_bounds(
    mut w: f64,
    mut h: f64,
    ratio: f64,
    bounds: ResizeBounds,
    prioritize_width: bool,
) -> (f64, f64) {
    if prioritize_width {
        h = w / ratio;
    } else {
        w = h * ratio;
    }

    if bounds.max_w.is_finite() && w > bounds.max_w {
        w = bounds.max_w;
        h = w / ratio;
    }
    if bounds.max_h.is_finite() && h > bounds.max_h {
        h = bounds.max_h;
        w = h * ratio;
    }

    if w < bounds.min_w {
        w = bounds.min_w;
        h = (w / ratio).min(bounds.max_h);
    }
    if h < bounds.min_h {
        h = bounds.min_h;
        w = (h * ratio).min(bounds.max_w);
    }

    if bounds.max_w.is_finite() && w > bounds.max_w {
        w = bounds.max_w;
    }
    if bounds.max_h.is_finite() && h > bounds.max_h {
        h = bounds.max_h;
    }
    (w, h)
}

#[cfg(target_os = "windows")]
fn get_monitor_work_area_size(hwnd: HWND) -> Option<(f64, f64)> {
    // SAFETY: MonitorFromWindow accepts any valid HWND and returns a valid HMONITOR or null.
    let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
    if monitor.is_invalid() {
        return None;
    }
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: `info.cbSize` is properly initialized and `monitor` is valid.
    if !unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
        return None;
    }
    let w = (info.rcWork.right - info.rcWork.left) as f64;
    let h = (info.rcWork.bottom - info.rcWork.top) as f64;
    if w > 0.0 && h > 0.0 {
        Some((w, h))
    } else {
        None
    }
}

#[cfg(target_os = "windows")]
/// Mathematical calculation and adjustment of the window rectangle to the target aspect ratio.
///
/// Handles all 8 interactive edge-resizing directions:
/// - Dragging left/right edge: adjusts height while anchoring top edge;
/// - Dragging top/bottom edge: adjusts width while anchoring left edge;
/// - Dragging any of the 4 corners: anchors opposite corner and scales along the diagonal.
pub fn apply_aspect_ratio(edge: u32, rect: &mut RECT, ratio: f64) {
    apply_aspect_ratio_in_bounds(edge, rect, ratio, ResizeBounds::logical_min());
}

#[cfg(target_os = "windows")]
pub fn apply_aspect_ratio_in_bounds(
    edge: u32,
    rect: &mut RECT,
    ratio: f64,
    bounds: ResizeBounds,
) {
    if !ratio.is_finite() || ratio <= 0.0 {
        return;
    }

    let cur_w = (rect.right - rect.left) as f64;
    let cur_h = (rect.bottom - rect.top) as f64;

    match edge {
        WMSZ_LEFT => {
            let (w, h) = clamp_dimensions_to_ratio_within_bounds(cur_w, cur_h, ratio, bounds, true);
            rect.left = rect.right - w.round() as i32;
            rect.bottom = rect.top + h.round() as i32;
        }
        WMSZ_RIGHT => {
            let (w, h) = clamp_dimensions_to_ratio_within_bounds(cur_w, cur_h, ratio, bounds, true);
            rect.right = rect.left + w.round() as i32;
            rect.bottom = rect.top + h.round() as i32;
        }
        WMSZ_TOP => {
            let (w, h) = clamp_dimensions_to_ratio_within_bounds(cur_w, cur_h, ratio, bounds, false);
            rect.top = rect.bottom - h.round() as i32;
            rect.right = rect.left + w.round() as i32;
        }
        WMSZ_BOTTOM => {
            let (w, h) = clamp_dimensions_to_ratio_within_bounds(cur_w, cur_h, ratio, bounds, false);
            rect.bottom = rect.top + h.round() as i32;
            rect.right = rect.left + w.round() as i32;
        }
        WMSZ_TOPLEFT => {
            let prioritize_width = (cur_w / cur_h.max(1.0)) >= ratio;
            let (w, h) = clamp_dimensions_to_ratio_within_bounds(
                cur_w, cur_h, ratio, bounds, prioritize_width,
            );
            rect.left = rect.right - w.round() as i32;
            rect.top = rect.bottom - h.round() as i32;
        }
        WMSZ_TOPRIGHT => {
            let prioritize_width = (cur_w / cur_h.max(1.0)) >= ratio;
            let (w, h) = clamp_dimensions_to_ratio_within_bounds(
                cur_w, cur_h, ratio, bounds, prioritize_width,
            );
            rect.right = rect.left + w.round() as i32;
            rect.top = rect.bottom - h.round() as i32;
        }
        WMSZ_BOTTOMLEFT => {
            let prioritize_width = (cur_w / cur_h.max(1.0)) >= ratio;
            let (w, h) = clamp_dimensions_to_ratio_within_bounds(
                cur_w, cur_h, ratio, bounds, prioritize_width,
            );
            rect.left = rect.right - w.round() as i32;
            rect.bottom = rect.top + h.round() as i32;
        }
        WMSZ_BOTTOMRIGHT => {
            let prioritize_width = (cur_w / cur_h.max(1.0)) >= ratio;
            let (w, h) = clamp_dimensions_to_ratio_within_bounds(
                cur_w, cur_h, ratio, bounds, prioritize_width,
            );
            rect.right = rect.left + w.round() as i32;
            rect.bottom = rect.top + h.round() as i32;
        }
        _ => {}
    }
}

#[cfg(target_os = "windows")]
/// Window procedure intercepting `WM_SIZING` and `WM_DPICHANGED` for the subclassed window.
unsafe extern "system" fn aspect_ratio_subclass_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    uidsubclass: usize,
    _refdata: usize,
) -> LRESULT {
    match msg {
        WM_DPICHANGED => {
            let dpi_x = (wparam.0 & 0xFFFF) as f64;
            if dpi_x > 0.0 {
                set_window_scale_factor(dpi_x / 96.0);
            }
        }
        WM_SIZING => {
            if is_aspect_ratio_lock_enabled() {
                let rect_ptr = lparam.0 as *mut RECT;
                if !rect_ptr.is_null() {
                    // SAFETY: Windows guarantees `lparam` points to a valid writable `RECT` for `WM_SIZING`.
                    let rect = &mut *rect_ptr;
                    let scale = get_window_scale_factor();
                    let min_w = MIN_WINDOW_WIDTH * scale;
                    let min_h = MIN_WINDOW_HEIGHT * scale;
                    let (max_w, max_h) = get_monitor_work_area_size(hwnd)
                        .map(|(w, h)| (w.max(min_w), h.max(min_h)))
                        .unwrap_or((f64::INFINITY, f64::INFINITY));
                    let bounds = ResizeBounds { min_w, min_h, max_w, max_h };
                    apply_aspect_ratio_in_bounds(
                        wparam.0 as u32,
                        rect,
                        get_current_aspect_ratio(),
                        bounds,
                    );
                    return LRESULT(1);
                }
            }
        }
        WM_DESTROY => {
            // SAFETY: Subclass matches the ID installed in `install_aspect_ratio_subclass`.
            let _ = RemoveWindowSubclass(hwnd, Some(aspect_ratio_subclass_proc), uidsubclass);
        }
        _ => {}
    }

    // SAFETY: Forwards unhandled messages to the previous subclass / window procedure.
    DefSubclassProc(hwnd, msg, wparam, lparam)
}

/// Installs the proportional scaling window subclass on the given HWND.
#[cfg(target_os = "windows")]
pub fn install_aspect_ratio_subclass(raw_hwnd: isize) -> bool {
    // SAFETY: Caller passes the live main window HWND owned by this process's UI thread.
    unsafe {
        let hwnd = HWND(raw_hwnd);
        let res: BOOL = SetWindowSubclass(
            hwnd,
            Some(aspect_ratio_subclass_proc),
            L_MPV_ASPECT_RATIO_SUBCLASS_ID,
            0,
        );
        res.as_bool()
    }
}

/// Stub subclass installer for non-Windows platforms.
#[cfg(not(target_os = "windows"))]
pub fn install_aspect_ratio_subclass(_raw_hwnd: isize) -> bool {
    false
}

// ─── Tauri IPC Commands ────────────────────────────────────────────────────────

/// IPC command to explicitly set the target window aspect ratio from the frontend.
#[tauri::command]
pub fn set_window_aspect_ratio(ratio: f64) -> Result<(), String> {
    set_current_aspect_ratio(ratio);
    Ok(())
}

/// IPC command to reset the aspect ratio to the default reference (16:9).
#[tauri::command]
pub fn reset_window_aspect_ratio() -> Result<(), String> {
    reset_aspect_ratio();
    Ok(())
}

/// IPC command to retrieve the active window aspect ratio.
#[tauri::command]
pub fn get_window_aspect_ratio() -> Result<f64, String> {
    Ok(get_current_aspect_ratio())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_default_aspect_ratio() {
        reset_aspect_ratio();
        assert!((get_current_aspect_ratio() - (16.0 / 9.0)).abs() < 1e-6);
    }

    #[test]
    fn test_set_and_get_aspect_ratio() {
        set_current_aspect_ratio(21.0 / 9.0);
        assert!((get_current_aspect_ratio() - (21.0 / 9.0)).abs() < 1e-6);

        set_current_aspect_ratio(4.0 / 3.0);
        assert!((get_current_aspect_ratio() - (4.0 / 3.0)).abs() < 1e-6);

        // Invalid values are ignored
        set_current_aspect_ratio(-1.0);
        assert!((get_current_aspect_ratio() - (4.0 / 3.0)).abs() < 1e-6);

        set_current_aspect_ratio(f64::NAN);
        assert!((get_current_aspect_ratio() - (4.0 / 3.0)).abs() < 1e-6);
    }

    #[test]
    fn test_clamp_dimensions_to_ratio() {
        let ratio = 16.0 / 9.0;
        let (w, h) = clamp_dimensions_to_ratio(1280.0, 720.0, ratio, true);
        assert!((w - 1280.0).abs() < 1e-6);
        assert!((h - 720.0).abs() < 1e-6);

        // Minimum limits
        let (w_min, h_min) = clamp_dimensions_to_ratio(100.0, 100.0, ratio, true);
        assert!(w_min >= MIN_WINDOW_WIDTH);
        assert!(h_min >= MIN_WINDOW_HEIGHT);
        assert!((w_min / h_min - ratio).abs() < 0.01);
    }

    #[test]
    fn test_vertical_video_capped_to_work_area() {
        let bounds = ResizeBounds {
            min_w: 400.0,
            min_h: 220.0,
            max_w: 1920.0,
            max_h: 1040.0,
        };
        let vertical = 576.0 / 1024.0;
        let (w, h) = clamp_dimensions_to_ratio_within_bounds(780.0, 1017.0, vertical, bounds, true);
        assert!((h - 1040.0).abs() < 1e-6, "height must cap at work area");
        assert!((w - 585.0).abs() < 0.5, "width must scale to work-area height");
        assert!((w / h - vertical).abs() < 0.01);

        // Ultra-tall ratio (1:4) must not push height above work area even at min_w.
        let (w_tall, h_tall) =
            clamp_dimensions_to_ratio_within_bounds(500.0, 1000.0, 0.25, bounds, true);
        assert_eq!(w_tall, 400.0);
        assert_eq!(h_tall, 1040.0);
    }

    #[test]
    fn test_aspect_ratio_lock_and_scale_factor_atomics() {
        set_aspect_ratio_lock_enabled(false);
        assert!(!is_aspect_ratio_lock_enabled());
        set_aspect_ratio_lock_enabled(true);
        assert!(is_aspect_ratio_lock_enabled());

        set_window_scale_factor(1.5);
        assert!((get_window_scale_factor() - 1.5).abs() < 1e-6);
        set_window_scale_factor(-2.0);
        assert!((get_window_scale_factor() - 1.5).abs() < 1e-6);
        set_window_scale_factor(1.0);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn test_apply_aspect_ratio_all_corners() {
        let ratio = 16.0 / 9.0;

        // Bottom-Right
        let mut rect_br = RECT { left: 100, top: 100, right: 1700, bottom: 1000 };
        apply_aspect_ratio(WMSZ_BOTTOMRIGHT, &mut rect_br, ratio);
        let w = (rect_br.right - rect_br.left) as f64;
        let h = (rect_br.bottom - rect_br.top) as f64;
        assert_eq!(rect_br.left, 100);
        assert_eq!(rect_br.top, 100);
        assert!((w / h - ratio).abs() < 0.01);

        // Bottom-Left
        let mut rect_bl = RECT { left: 100, top: 100, right: 1700, bottom: 1000 };
        apply_aspect_ratio(WMSZ_BOTTOMLEFT, &mut rect_bl, ratio);
        let w = (rect_bl.right - rect_bl.left) as f64;
        let h = (rect_bl.bottom - rect_bl.top) as f64;
        assert_eq!(rect_bl.right, 1700);
        assert_eq!(rect_bl.top, 100);
        assert!((w / h - ratio).abs() < 0.01);

        // Top-Right
        let mut rect_tr = RECT { left: 100, top: 100, right: 1700, bottom: 1000 };
        apply_aspect_ratio(WMSZ_TOPRIGHT, &mut rect_tr, ratio);
        let w = (rect_tr.right - rect_tr.left) as f64;
        let h = (rect_tr.bottom - rect_tr.top) as f64;
        assert_eq!(rect_tr.left, 100);
        assert_eq!(rect_tr.bottom, 1000);
        assert!((w / h - ratio).abs() < 0.01);

        // Top-Left
        let mut rect_tl = RECT { left: 100, top: 100, right: 1700, bottom: 1000 };
        apply_aspect_ratio(WMSZ_TOPLEFT, &mut rect_tl, ratio);
        let w = (rect_tl.right - rect_tl.left) as f64;
        let h = (rect_tl.bottom - rect_tl.top) as f64;
        assert_eq!(rect_tl.right, 1700);
        assert_eq!(rect_tl.bottom, 1000);
        assert!((w / h - ratio).abs() < 0.01);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn test_apply_aspect_ratio_all_edges() {
        let ratio = 16.0 / 9.0;

        // Right edge (WMSZ_RIGHT)
        let mut rect_r = RECT { left: 100, top: 100, right: 1700, bottom: 600 };
        apply_aspect_ratio(WMSZ_RIGHT, &mut rect_r, ratio);
        let w = (rect_r.right - rect_r.left) as f64;
        let h = (rect_r.bottom - rect_r.top) as f64;
        assert_eq!(rect_r.left, 100);
        assert_eq!(rect_r.top, 100);
        assert!((w / h - ratio).abs() < 0.01);

        // Left edge (WMSZ_LEFT)
        let mut rect_l = RECT { left: 100, top: 100, right: 1700, bottom: 600 };
        apply_aspect_ratio(WMSZ_LEFT, &mut rect_l, ratio);
        let w = (rect_l.right - rect_l.left) as f64;
        let h = (rect_l.bottom - rect_l.top) as f64;
        assert_eq!(rect_l.right, 1700);
        assert_eq!(rect_l.top, 100);
        assert!((w / h - ratio).abs() < 0.01);

        // Bottom edge (WMSZ_BOTTOM)
        let mut rect_b = RECT { left: 100, top: 100, right: 800, bottom: 1000 };
        apply_aspect_ratio(WMSZ_BOTTOM, &mut rect_b, ratio);
        let w = (rect_b.right - rect_b.left) as f64;
        let h = (rect_b.bottom - rect_b.top) as f64;
        assert_eq!(rect_b.left, 100);
        assert_eq!(rect_b.top, 100);
        assert!((w / h - ratio).abs() < 0.01);

        // Top edge (WMSZ_TOP)
        let mut rect_t = RECT { left: 100, top: 100, right: 800, bottom: 1000 };
        apply_aspect_ratio(WMSZ_TOP, &mut rect_t, ratio);
        let w = (rect_t.right - rect_t.left) as f64;
        let h = (rect_t.bottom - rect_t.top) as f64;
        assert_eq!(rect_t.left, 100);
        assert_eq!(rect_t.bottom, 1000);
        assert!((w / h - ratio).abs() < 0.01);
    }
}
