//! Per-monitor Windows HDR/SDR display detection and mpv color-management policy.
//!
//! Separates pure HDR/SDR pipeline resolution from Win32 DisplayConfig (CCD) / GDI
//! queries so color-routing invariants can be tested deterministically on all hosts.

use std::ffi::CStr;
use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

/// User preference for routing HDR video to the target display.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum HdrTargetMode {
    /// Automatically enables HDR passthrough only when Windows HDR is active on the
    /// monitor currently hosting the player window; falls back to SDR tone-mapping otherwise.
    #[default]
    Auto,
    /// Forces direct HDR colorspace signaling (`target-colorspace-hint=yes`).
    HdrPassthrough,
    /// Forces high-quality SDR conversion (`target-colorspace-hint=no`).
    SdrToneMap,
}

impl HdrTargetMode {
    /// Canonical string persisted in `config/settings.json`.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::HdrPassthrough => "hdr",
            Self::SdrToneMap => "sdr",
        }
    }

    /// Parses a persisted string, defaulting to `Auto` on unknown input.
    pub fn from_str_or_default(raw: &str) -> Self {
        raw.parse().unwrap_or_default()
    }
}

impl fmt::Display for HdrTargetMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for HdrTargetMode {
    type Err = std::convert::Infallible;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let mode = match s.trim().to_ascii_lowercase().as_str() {
            "hdr" | "passthrough" | "yes" => Self::HdrPassthrough,
            "sdr" | "tonemap" | "no" => Self::SdrToneMap,
            _ => Self::Auto,
        };
        Ok(mode)
    }
}

/// Hardware HDR capability and active Windows Advanced Color state for a display.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct DisplayHdrStatus {
    /// Monitor hardware/EDID supports HDR (Windows Advanced Color capable).
    pub hdr_supported: bool,
    /// Windows "Use HDR" toggle is currently enabled on this monitor.
    pub hdr_enabled: bool,
    /// Active bits per color channel reported by Windows DisplayConfig (`0` if unknown).
    pub bits_per_channel: u32,
}

#[cfg(any(windows, test))]
fn legacy_advanced_color_status(flags: u32, bits_per_channel: u32) -> DisplayHdrStatus {
    let wide_color_enforced = flags & (1 << 2) != 0;
    let hdr_enabled = flags & (1 << 1) != 0 && !wide_color_enforced;
    let hdr_supported = flags & 1 != 0 && flags & (1 << 3) == 0 && !wide_color_enforced;
    DisplayHdrStatus {
        hdr_supported: hdr_supported || hdr_enabled,
        hdr_enabled,
        bits_per_channel,
    }
}

/// Concrete `libmpv` / `libplacebo` options resolved from user mode and monitor state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResolvedHdrConfig {
    pub target_colorspace_hint: &'static str,
    pub tone_mapping: &'static str,
    pub effective_hdr_passthrough: bool,
    source_hint: bool,
}

impl ResolvedHdrConfig {
    pub(crate) fn properties(self) -> [(&'static CStr, &'static CStr); 5] {
        let (hint, prim, trc) = if self.effective_hdr_passthrough {
            (c"yes", c"auto", c"auto")
        } else {
            (c"no", c"bt.709", c"bt.1886")
        };
        let curve = tone_mapping_option(self.tone_mapping).unwrap_or(c"auto");
        let hint_mode = if self.source_hint {
            c"source"
        } else {
            c"target"
        };
        [
            (c"target-prim", prim),
            (c"target-trc", trc),
            (c"tone-mapping", curve),
            (c"target-colorspace-hint-mode", hint_mode),
            (c"target-colorspace-hint", hint),
        ]
    }
}

const TONE_MAPPING_OPTIONS: &[&CStr] = &[
    c"auto",
    c"bt.2390",
    c"bt.2446a",
    c"spline",
    c"clip",
    c"mobius",
    c"reinhard",
    c"hable",
    c"gamma",
    c"linear",
    c"st2094-40",
    c"st2094-10",
];

fn tone_mapping_option(raw: &str) -> Option<&'static CStr> {
    TONE_MAPPING_OPTIONS
        .iter()
        .copied()
        .find(|curve| raw.trim().as_bytes().eq_ignore_ascii_case(curve.to_bytes()))
}

pub fn sanitize_tone_mapping_setting(raw: &str) -> Result<&'static str, String> {
    tone_mapping_option(raw)
        .and_then(|curve| curve.to_str().ok())
        .ok_or_else(|| format!("Unsupported HDR tone-mapping curve: {raw}"))
}

/// Resolves `target-colorspace-hint` and `tone-mapping` for `vo=gpu-next`.
///
/// When Windows HDR is OFF (even on an HDR-capable monitor), `target-colorspace-hint`
/// MUST be `"no"` so DXGI/driver swapchains do not engage uncalibrated PQ passthrough on
/// an SDR desktop, and automatic tone-mapping defaults to ITU-R `bt.2390`.
pub fn resolve_hdr_config(
    mode: HdrTargetMode,
    display: DisplayHdrStatus,
    user_tone_mapping: Option<&str>,
) -> ResolvedHdrConfig {
    let effective_hdr = match mode {
        HdrTargetMode::Auto => display.hdr_enabled,
        HdrTargetMode::HdrPassthrough => true,
        HdrTargetMode::SdrToneMap => false,
    };

    let explicit_curve = user_tone_mapping
        .and_then(|curve| sanitize_tone_mapping_setting(curve).ok())
        .filter(|&curve| curve != "auto");
    let tone_mapping = match (effective_hdr, explicit_curve) {
        (_, Some(curve)) => curve,
        (true, None) => "auto",
        (false, None) => "bt.2390",
    };

    ResolvedHdrConfig {
        target_colorspace_hint: if effective_hdr { "yes" } else { "no" },
        tone_mapping,
        effective_hdr_passthrough: effective_hdr,
        source_hint: mode == HdrTargetMode::HdrPassthrough,
    }
}

#[cfg(test)]
fn gdi_device_names_equal(a: &[u16], b: &[u16]) -> bool {
    gdi_device_names_match(a, b)
}

fn trim_nul_u16(slice: &[u16]) -> &[u16] {
    let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
    &slice[..end]
}

fn gdi_device_names_match(a: &[u16], b: &[u16]) -> bool {
    let lhs = trim_nul_u16(a);
    let rhs = trim_nul_u16(b);
    !lhs.is_empty()
        && lhs.len() == rhs.len()
        && lhs.iter().zip(rhs.iter()).all(|(&x, &y)| {
            if x < 128 && y < 128 {
                (x as u8).eq_ignore_ascii_case(&(y as u8))
            } else {
                x == y
            }
        })
}

#[cfg(target_os = "windows")]
fn monitor_handle_for_hwnd(hwnd: Option<isize>) -> isize {
    use windows::Win32::Foundation::{HWND, POINT};
    use windows::Win32::Graphics::Gdi::{
        MonitorFromPoint, MonitorFromWindow, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTOPRIMARY,
    };

    // SAFETY: `MonitorFromWindow` and `MonitorFromPoint` accept any window handle / point
    // without dereferencing pointers and return either a valid `HMONITOR` or null (`0`).
    let hmon = unsafe {
        match hwnd.filter(|&raw| raw != 0) {
            Some(raw) => MonitorFromWindow(HWND(raw), MONITOR_DEFAULTTONEAREST),
            None => MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY),
        }
    };
    hmon.0
}

/// Detects HDR capability and live Windows HDR ("Use HDR") state for the monitor
/// currently displaying `hwnd` (or the primary display when `hwnd` is `None`).
pub fn detect_display_hdr_for_hwnd(hwnd: Option<isize>) -> Option<DisplayHdrStatus> {
    #[cfg(target_os = "windows")]
    {
        win32_ccd::query_monitor_hdr_status(hwnd)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = hwnd;
        None
    }
}

#[cfg(target_os = "windows")]
mod win32_ccd {
    use super::{
        gdi_device_names_match, legacy_advanced_color_status, monitor_handle_for_hwnd,
        DisplayHdrStatus,
    };
    use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, HMONITOR, MONITORINFO, MONITORINFOEXW};

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Luid {
        low_part: u32,
        high_part: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct DisplayConfigRational {
        numerator: u32,
        denominator: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct DisplayConfigPathSourceInfo {
        adapter_id: Luid,
        id: u32,
        mode_info_idx: u32,
        status_flags: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct DisplayConfigPathTargetInfo {
        adapter_id: Luid,
        id: u32,
        mode_info_idx: u32,
        output_technology: u32,
        rotation: u32,
        scaling: u32,
        refresh_rate: DisplayConfigRational,
        scan_line_ordering: u32,
        target_available: i32,
        status_flags: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct DisplayConfigPathInfo {
        source_info: DisplayConfigPathSourceInfo,
        target_info: DisplayConfigPathTargetInfo,
        flags: u32,
    }

    #[repr(C, align(8))]
    #[derive(Clone, Copy, Default)]
    struct DisplayConfigModeInfo {
        _words: [u64; 8],
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct DisplayConfigDeviceInfoHeader {
        info_type: i32,
        size: u32,
        adapter_id: Luid,
        id: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct DisplayConfigSourceDeviceName {
        header: DisplayConfigDeviceInfoHeader,
        view_gdi_device_name: [u16; 32],
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct DisplayConfigGetAdvancedColorInfo {
        header: DisplayConfigDeviceInfoHeader,
        value: u32,
        color_encoding: u32,
        bits_per_color_channel: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct DisplayConfigGetAdvancedColorInfo2 {
        info: DisplayConfigGetAdvancedColorInfo,
        active_color_mode: u32,
    }

    // Compile-time ABI layout verification against Windows SDK `wingdi.h`.
    const _: () = assert!(std::mem::size_of::<DisplayConfigPathInfo>() == 72);
    const _: () = assert!(std::mem::size_of::<DisplayConfigModeInfo>() == 64);
    const _: () = assert!(std::mem::align_of::<DisplayConfigModeInfo>() == 8);
    const _: () = assert!(std::mem::size_of::<DisplayConfigDeviceInfoHeader>() == 20);
    const _: () = assert!(std::mem::size_of::<DisplayConfigSourceDeviceName>() == 84);
    const _: () = assert!(std::mem::size_of::<DisplayConfigGetAdvancedColorInfo>() == 32);
    const _: () = assert!(std::mem::size_of::<DisplayConfigGetAdvancedColorInfo2>() == 36);

    const QDC_ONLY_ACTIVE_PATHS: u32 = 0x0000_0002;
    const DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME: i32 = 1;
    const DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO: i32 = 9;
    const DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO_2: i32 = 15;
    const ERROR_INSUFFICIENT_BUFFER: i32 = 122;

    #[link(name = "user32")]
    extern "system" {
        fn GetDisplayConfigBufferSizes(
            flags: u32,
            num_path_array_elements: *mut u32,
            num_mode_info_array_elements: *mut u32,
        ) -> i32;

        fn QueryDisplayConfig(
            flags: u32,
            num_path_array_elements: *mut u32,
            path_array: *mut DisplayConfigPathInfo,
            num_mode_info_array_elements: *mut u32,
            mode_info_array: *mut DisplayConfigModeInfo,
            current_topology_id: *mut u32,
        ) -> i32;

        fn DisplayConfigGetDeviceInfo(request_packet: *mut DisplayConfigDeviceInfoHeader) -> i32;
    }

    fn query_monitor_gdi_name(hmon_raw: isize) -> Option<[u16; 32]> {
        if hmon_raw == 0 {
            return None;
        }
        let mut info_ex = MONITORINFOEXW {
            monitorInfo: MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFOEXW>() as u32,
                ..Default::default()
            },
            szDevice: [0u16; 32],
        };
        // SAFETY: `info_ex.monitorInfo.cbSize` is initialized to `sizeof(MONITORINFOEXW)`,
        // and `MONITORINFOEXW` begins with `MONITORINFO` per Win32 ABI.
        let ok = unsafe {
            GetMonitorInfoW(
                HMONITOR(hmon_raw),
                std::ptr::addr_of_mut!(info_ex).cast::<MONITORINFO>(),
            )
            .as_bool()
        };
        if ok && info_ex.szDevice[0] != 0 {
            Some(info_ex.szDevice)
        } else {
            None
        }
    }

    fn read_target_color_info(path: &DisplayConfigPathInfo) -> Option<DisplayHdrStatus> {
        let mut modern = DisplayConfigGetAdvancedColorInfo2::default();
        modern.info.header = DisplayConfigDeviceInfoHeader {
            info_type: DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO_2,
            size: std::mem::size_of::<DisplayConfigGetAdvancedColorInfo2>() as u32,
            adapter_id: path.target_info.adapter_id,
            id: path.target_info.id,
        };
        // INFO_2 separates Windows HDR from wide color gamut/automatic color management.
        // Older Windows builds reject this request and use the legacy request below.
        if unsafe { DisplayConfigGetDeviceInfo(std::ptr::addr_of_mut!(modern).cast()) } == 0 {
            let hdr_enabled = modern.active_color_mode == 2;
            return Some(DisplayHdrStatus {
                hdr_supported: hdr_enabled || modern.info.value & (1 << 4) != 0,
                hdr_enabled,
                bits_per_channel: modern.info.bits_per_color_channel,
            });
        }
        let mut packet = DisplayConfigGetAdvancedColorInfo {
            header: DisplayConfigDeviceInfoHeader {
                info_type: DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO,
                size: std::mem::size_of::<DisplayConfigGetAdvancedColorInfo>() as u32,
                adapter_id: path.target_info.adapter_id,
                id: path.target_info.id,
            },
            value: 0,
            color_encoding: 0,
            bits_per_color_channel: 0,
        };
        // SAFETY: `packet` has exact `DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO` layout and `header.size`.
        let rc = unsafe { DisplayConfigGetDeviceInfo(std::ptr::addr_of_mut!(packet).cast()) };
        if rc != 0 {
            return None;
        }
        Some(legacy_advanced_color_status(
            packet.value,
            packet.bits_per_color_channel,
        ))
    }

    fn path_matches_gdi_device(path: &DisplayConfigPathInfo, target_gdi_name: &[u16; 32]) -> bool {
        let mut source_name = DisplayConfigSourceDeviceName {
            header: DisplayConfigDeviceInfoHeader {
                info_type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
                size: std::mem::size_of::<DisplayConfigSourceDeviceName>() as u32,
                adapter_id: path.source_info.adapter_id,
                id: path.source_info.id,
            },
            view_gdi_device_name: [0u16; 32],
        };
        // SAFETY: `source_name` matches `DISPLAYCONFIG_SOURCE_DEVICE_NAME` ABI and `header.size`.
        let rc = unsafe { DisplayConfigGetDeviceInfo(std::ptr::addr_of_mut!(source_name).cast()) };
        rc == 0 && gdi_device_names_match(&source_name.view_gdi_device_name, target_gdi_name)
    }

    pub(super) fn query_monitor_hdr_status(hwnd: Option<isize>) -> Option<DisplayHdrStatus> {
        let hmon_raw = monitor_handle_for_hwnd(hwnd);
        let Some(wanted_gdi_name) = query_monitor_gdi_name(hmon_raw) else {
            return None;
        };

        // Retry loop handles rare topology changes racing between `GetDisplayConfigBufferSizes`
        // and `QueryDisplayConfig` (`ERROR_INSUFFICIENT_BUFFER`).
        let mut paths: Vec<DisplayConfigPathInfo> = Vec::new();
        let mut num_paths: u32 = 0;
        let mut queried = false;

        for _ in 0..3 {
            let mut path_count: u32 = 0;
            let mut mode_count: u32 = 0;
            // SAFETY: Pointers to stack `u32` counters are valid and writable.
            let size_rc = unsafe {
                GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut path_count, &mut mode_count)
            };
            if size_rc != 0 || path_count == 0 {
                return None;
            }

            paths.resize(path_count as usize, DisplayConfigPathInfo::default());
            let mut modes = vec![DisplayConfigModeInfo::default(); mode_count as usize];
            // SAFETY: `paths` and `modes` are sized to at least `path_count` and `mode_count`,
            // 8-byte aligned where required, and `current_topology_id` is allowed to be null
            // when `QDC_DATABASE_CURRENT` is not specified.
            let query_rc = unsafe {
                QueryDisplayConfig(
                    QDC_ONLY_ACTIVE_PATHS,
                    &mut path_count,
                    paths.as_mut_ptr(),
                    &mut mode_count,
                    modes.as_mut_ptr(),
                    std::ptr::null_mut(),
                )
            };
            if query_rc == 0 {
                num_paths = path_count;
                queried = true;
                break;
            }
            if query_rc != ERROR_INSUFFICIENT_BUFFER {
                return None;
            }
        }

        if !queried || num_paths == 0 {
            return None;
        }

        let active_paths = &paths[..(num_paths as usize).min(paths.len())];

        let mut matches = active_paths
            .iter()
            .filter(|path| path_matches_gdi_device(path, &wanted_gdi_name));
        let first = read_target_color_info(matches.next()?)?;
        matches.try_fold(first, |status, path| {
            let clone = read_target_color_info(path)?;
            Some(DisplayHdrStatus {
                hdr_supported: status.hdr_supported && clone.hdr_supported,
                hdr_enabled: status.hdr_enabled && clone.hdr_enabled,
                bits_per_channel: status.bits_per_channel.min(clone.bits_per_channel),
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_hdr_detection_excludes_enforced_wide_color() {
        assert!(legacy_advanced_color_status(0b011, 10).hdr_enabled);
        assert!(!legacy_advanced_color_status(0b111, 10).hdr_enabled);
        assert!(!legacy_advanced_color_status(0b111, 10).hdr_supported);
    }

    #[test]
    fn hdr_target_mode_round_trips_and_defaults_safely() {
        assert_eq!(
            HdrTargetMode::from_str_or_default("auto"),
            HdrTargetMode::Auto
        );
        assert_eq!(
            HdrTargetMode::from_str_or_default("hdr"),
            HdrTargetMode::HdrPassthrough
        );
        assert_eq!(
            HdrTargetMode::from_str_or_default("passthrough"),
            HdrTargetMode::HdrPassthrough
        );
        assert_eq!(
            HdrTargetMode::from_str_or_default("sdr"),
            HdrTargetMode::SdrToneMap
        );
        assert_eq!(
            HdrTargetMode::from_str_or_default("garbage"),
            HdrTargetMode::Auto
        );

        assert_eq!(HdrTargetMode::Auto.as_str(), "auto");
        assert_eq!(HdrTargetMode::HdrPassthrough.as_str(), "hdr");
        assert_eq!(HdrTargetMode::SdrToneMap.as_str(), "sdr");
    }

    #[test]
    fn auto_mode_disables_colorspace_hint_when_windows_hdr_is_off_even_on_hdr_panel() {
        let hdr_capable_but_off = DisplayHdrStatus {
            hdr_supported: true,
            hdr_enabled: false,
            bits_per_channel: 8,
        };
        let resolved = resolve_hdr_config(HdrTargetMode::Auto, hdr_capable_but_off, None);
        assert_eq!(resolved.target_colorspace_hint, "no");
        assert_eq!(resolved.tone_mapping, "bt.2390");
        assert!(!resolved.effective_hdr_passthrough);

        // Explicit user curve (`bt.2446a` / `spline`) is respected while keeping hint off
        let custom_curve =
            resolve_hdr_config(HdrTargetMode::Auto, hdr_capable_but_off, Some("bt.2446a"));
        assert_eq!(custom_curve.target_colorspace_hint, "no");
        assert_eq!(custom_curve.tone_mapping, "bt.2446a");
    }

    #[test]
    fn auto_mode_enables_hdr_passthrough_when_windows_hdr_is_on() {
        let hdr_active = DisplayHdrStatus {
            hdr_supported: true,
            hdr_enabled: true,
            bits_per_channel: 10,
        };
        let resolved = resolve_hdr_config(HdrTargetMode::Auto, hdr_active, Some("auto"));
        assert_eq!(resolved.target_colorspace_hint, "yes");
        assert_eq!(resolved.tone_mapping, "auto");
        assert!(resolved.effective_hdr_passthrough);
    }

    #[test]
    fn manual_hdr_and_sdr_overrides_ignore_detected_panel_state() {
        let sdr_panel = DisplayHdrStatus {
            hdr_supported: false,
            hdr_enabled: false,
            bits_per_channel: 8,
        };
        let forced_hdr = resolve_hdr_config(HdrTargetMode::HdrPassthrough, sdr_panel, None);
        assert_eq!(forced_hdr.target_colorspace_hint, "yes");
        assert_eq!(forced_hdr.tone_mapping, "auto");
        assert!(forced_hdr.effective_hdr_passthrough);

        let hdr_panel = DisplayHdrStatus {
            hdr_supported: true,
            hdr_enabled: true,
            bits_per_channel: 10,
        };
        let forced_sdr = resolve_hdr_config(HdrTargetMode::SdrToneMap, hdr_panel, None);
        assert_eq!(forced_sdr.target_colorspace_hint, "no");
        assert_eq!(forced_sdr.tone_mapping, "bt.2390");
        assert!(!forced_sdr.effective_hdr_passthrough);
    }

    #[test]
    fn gdi_device_name_matching_is_case_insensitive_and_nul_terminated() {
        let mut a = [0u16; 32];
        let mut b = [0u16; 32];
        for (i, ch) in r"\\.\DISPLAY2".encode_utf16().enumerate() {
            a[i] = ch;
        }
        for (i, ch) in r"\\.\display2".encode_utf16().enumerate() {
            b[i] = ch;
        }
        b[15] = 0xDEAD; // trailing garbage past NUL must be ignored
        assert!(gdi_device_names_equal(&a, &b));

        let mut c = [0u16; 32];
        for (i, ch) in r"\\.\DISPLAY1".encode_utf16().enumerate() {
            c[i] = ch;
        }
        assert!(!gdi_device_names_equal(&a, &c));
    }
}
