//! Native Win32 management of system window icons (Windows Taskbar, Alt+Tab, Titlebar).
//!
//! In Tauri 2, standard `window.set_icon()` only sets `ICON_SMALL`
//! without updating `ICON_BIG` (`set_taskbar_icon`). This module directly creates
//! 32-bit HICONs for both sizes (`64x64` for `ICON_BIG` and `32x32` for `ICON_SMALL`)
//! and applies them via `WM_SETICON` while guarding against GDI resource leaks.

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::super::presets::render_rgba_for_size;
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    use tauri::WebviewWindow;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateIcon, DestroyIcon, SendMessageTimeoutW, SetClassLongPtrW, GCLP_HICON,
        GCLP_HICONSM, HICON, ICON_BIG, ICON_SMALL, SMTO_ABORTIFHUNG, WM_SETICON,
    };

    /// Pair of active GDI icons bound to a window.
    struct WindowHiconPair {
        big: HICON,
        small: HICON,
    }

    // Safe: HICON is a global GDI handle of the Windows process
    unsafe impl Send for WindowHiconPair {}

    static ACTIVE_WINDOW_HICONS: OnceLock<Mutex<HashMap<isize, WindowHiconPair>>> = OnceLock::new();

    /// Creates a native Win32 `HICON` from an RGBA buffer with a proper 1-bpp AND mask.
    fn create_hicon_from_rgba(rgba: &[u8], width: u32, height: u32) -> Result<HICON, String> {
        let pixel_count = (width as usize) * (height as usize);
        if rgba.len() != pixel_count * 4 {
            return Err("Некорректный размер RGBA-буфера иконки".to_string());
        }

        // Reorder RGBA -> BGRA and build a 1-bpp AND mask with 4-byte row alignment
        let mut bgra = Vec::with_capacity(rgba.len());
        let stride = (((width as usize) + 31) / 32) * 4;
        let mut and_mask = vec![0u8; stride * (height as usize)];

        for y in 0..height as usize {
            let row_start = y * (width as usize);
            let mask_row_start = y * stride;
            for x in 0..width as usize {
                let idx = (row_start + x) * 4;
                let r = rgba[idx];
                let g = rgba[idx + 1];
                let b = rgba[idx + 2];
                let a = rgba[idx + 3];
                bgra.extend_from_slice(&[b, g, r, a]);

                // Transparent pixel (a == 0) is marked with bit 1 in the AND mask
                if a == 0 {
                    let byte_idx = mask_row_start + (x / 8);
                    let bit_mask = 0x80u8 >> (x % 8);
                    and_mask[byte_idx] |= bit_mask;
                }
            }
        }

        unsafe {
            CreateIcon(
                None,
                width as i32,
                height as i32,
                1,
                32,
                and_mask.as_ptr(),
                bgra.as_ptr(),
            )
            .map_err(|e| format!("Ошибка CreateIcon ({width}x{height}): {e}"))
        }
    }

    /// Sends `WM_SETICON` to a window safely with a timeout (prevents thread deadlocks).
    #[inline]
    fn send_wm_seticon(hwnd: HWND, icon_type: u32, hicon: HICON) {
        let mut _result = 0usize;
        unsafe {
            let _ = SendMessageTimeoutW(
                hwnd,
                WM_SETICON,
                WPARAM(icon_type as usize),
                LPARAM(hicon.0 as isize),
                SMTO_ABORTIFHUNG,
                500,
                Some(&mut _result),
            );
        }
    }

    /// Generates and creates an `HICON` for the given size and preset.
    fn build_hicon_for_size(variant_id: &str, size: u32) -> Result<HICON, String> {
        let (w, h, rgba) = render_rgba_for_size(variant_id, size)?;
        create_hicon_from_rgba(&rgba, w, h)
    }

    /// Applies the chosen gradient colorway to a specific window (taskbar + Alt+Tab + titlebar).
    pub fn apply_window_icon(window: &WebviewWindow, variant_id: &str) {
        let Ok(hwnd_wrapper) = window.hwnd() else {
            return;
        };
        let hwnd_raw = hwnd_wrapper.0 as isize;
        let hwnd = HWND(hwnd_wrapper.0 as _);

        let new_big = match build_hicon_for_size(variant_id, 64) {
            Ok(h) => h,
            Err(err) => {
                crate::logging::log_warn("app-icon", &err);
                return;
            }
        };
        let new_small = match build_hicon_for_size(variant_id, 32) {
            Ok(h) => h,
            Err(err) => {
                unsafe {
                    let _ = DestroyIcon(new_big);
                }
                crate::logging::log_warn("app-icon", &err);
                return;
            }
        };

        // First pass the new HICON handles to the window and window class
        send_wm_seticon(hwnd, ICON_BIG, new_big);
        send_wm_seticon(hwnd, ICON_SMALL, new_small);
        unsafe {
            SetClassLongPtrW(hwnd, GCLP_HICON, new_big.0 as isize);
            SetClassLongPtrW(hwnd, GCLP_HICONSM, new_small.0 as isize);
        }

        // Then replace the cache entry and free previous HICONs only if not used by another window
        let store = ACTIVE_WINDOW_HICONS.get_or_init(|| Mutex::new(HashMap::new()));
        if let Ok(mut map) = store.lock() {
            if let Some(prev) = map.insert(
                hwnd_raw,
                WindowHiconPair {
                    big: new_big,
                    small: new_small,
                },
            ) {
                let big_in_use = map.values().any(|p| p.big.0 == prev.big.0);
                let small_in_use = map.values().any(|p| p.small.0 == prev.small.0);
                unsafe {
                    if !big_in_use {
                        let _ = DestroyIcon(prev.big);
                    }
                    if !small_in_use {
                        let _ = DestroyIcon(prev.small);
                    }
                }
            }
        }
    }

    /// Frees all cached GDI icons when the application shuts down.
    pub fn cleanup_window_icons() {
        if let Some(store) = ACTIVE_WINDOW_HICONS.get() {
            if let Ok(mut map) = store.lock() {
                for (_, pair) in map.drain() {
                    unsafe {
                        let _ = DestroyIcon(pair.big);
                        let _ = DestroyIcon(pair.small);
                    }
                }
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod windows_impl {
    use super::super::presets::render_rgba_for_size;
    use tauri::WebviewWindow;

    pub fn apply_window_icon(window: &WebviewWindow, variant_id: &str) {
        if let Ok((w, h, rgba)) = render_rgba_for_size(variant_id, 64) {
            let _ = window.set_icon(tauri::image::Image::new_owned(rgba, w, h));
        }
    }

    pub fn cleanup_window_icons() {}
}

pub use windows_impl::{apply_window_icon, cleanup_window_icons};
