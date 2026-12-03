//! Нативное Win32-управление системными иконками окон (Панель задач Windows, Alt+Tab, Заголовок).
//!
//! В Tauri 2 стандартный `window.set_icon()` устанавливает только `ICON_SMALL`,
//! не обновляя `ICON_BIG` (`set_taskbar_icon`). Данный модуль напрямую создаёт
//! 32-битные HICON для обоих размеров (`64×64` для `ICON_BIG` и `32×32` для `ICON_SMALL`)
//! и применяет их через `WM_SETICON` с защитой от утечек GDI-ресурсов.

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

    /// Пара активных GDI-иконок, привязанных к окну.
    struct WindowHiconPair {
        big: HICON,
        small: HICON,
    }

    // Безопасно: HICON является глобальным GDI-объектом процесса Windows
    unsafe impl Send for WindowHiconPair {}

    static ACTIVE_WINDOW_HICONS: OnceLock<Mutex<HashMap<isize, WindowHiconPair>>> = OnceLock::new();

    /// Создаёт нативный Win32 `HICON` из RGBA-буфера с корректной 1-bpp AND-маской.
    fn create_hicon_from_rgba(rgba: &[u8], width: u32, height: u32) -> Result<HICON, String> {
        let pixel_count = (width as usize) * (height as usize);
        if rgba.len() != pixel_count * 4 {
            return Err("Некорректный размер RGBA-буфера иконки".to_string());
        }

        // Переупорядочиваем RGBA -> BGRA и строим 1-bpp AND-маску с выравниванием строки по 4 байта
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

                // Прозрачный пиксель (a == 0) помечается битом 1 в AND-маске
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

    /// Отправляет `WM_SETICON` окну безопасно с таймаутом (исключает взаимоблокировку потоков).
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

    /// Генерирует и создаёт `HICON` для указанного размера и пресета.
    fn build_hicon_for_size(variant_id: &str, size: u32) -> Result<HICON, String> {
        let (w, h, rgba) = render_rgba_for_size(variant_id, size)?;
        create_hicon_from_rgba(&rgba, w, h)
    }

    /// Применяет выбранную градиентную расцветку к конкретному окну (панель задач + Alt+Tab + заголовок).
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

        // Сначала передаём окну и классу окна новые дескрипторы HICON
        send_wm_seticon(hwnd, ICON_BIG, new_big);
        send_wm_seticon(hwnd, ICON_SMALL, new_small);
        unsafe {
            SetClassLongPtrW(hwnd, GCLP_HICON, new_big.0 as isize);
            SetClassLongPtrW(hwnd, GCLP_HICONSM, new_small.0 as isize);
        }

        // Затем заменяем запись в кэше и освобождаем предыдущие HICON только если они не заняты другим окном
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

    /// Освобождает все кэшированные GDI-иконки при завершении работы приложения.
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
