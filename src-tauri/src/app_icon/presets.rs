//! Gradient colorway presets and raster mask/PNG generation for the L-MPV logo.
//!
//! Shape source is the embedded multi-layer file `src-tauri/icons/icon.ico`
//! (containing reference PNGs 32x32, 16x16, 24x24, 48x48, 64x64, and 256x256),
//! while gradient vector geometry matches `assets/app-icon-svg.svg` exactly.

use image::{ColorType, ImageEncoder, ImageFormat};
use std::io::Cursor;
use std::sync::OnceLock;

/// Default colorway identifier (original `app-icon-svg.svg` gradient).
pub const DEFAULT_APP_ICON_VARIANT: &str = "aqua";

/// Icon resource language code in Windows PE header (`en-US`, `0x0409`).
pub const WIN32_ICON_LANG_ID: u16 = 1033;

/// Main icon group identifier in Windows PE resources (`IDI_APPLICATION`).
pub const WIN32_MAIN_GROUP_ICON_ID: u16 = 32512;

/// Application icon colorway preset descriptor (gradient or solid).
#[derive(Debug, Clone, Copy)]
pub struct AppIconGradientPreset {
    /// Unique colorway identifier.
    pub id: &'static str,
    /// Gradient start color (`offset = 0.2`) or solid color, RGB.
    pub start: [u8; 3],
    /// Optional intermediate color (`offset = 0.55`), RGB.
    pub middle: Option<[u8; 3]>,
    /// Gradient end color (`offset = 0.9`), RGB.
    pub end: [u8; 3],
}

impl AppIconGradientPreset {
    /// Creates a solid (single-color) preset without gradient interpolation.
    pub const fn solid(id: &'static str, color: [u8; 3]) -> Self {
        Self {
            id,
            start: color,
            middle: None,
            end: color,
        }
    }

    /// Checks whether the preset is solid (single-color).
    #[inline]
    pub const fn is_solid(&self) -> bool {
        self.middle.is_none()
            && self.start[0] == self.end[0]
            && self.start[1] == self.end[1]
            && self.start[2] == self.end[2]
    }
}

/// Twenty official L-MPV logo colorways (10 gradient and 10 solid).
pub const APP_ICON_PRESETS: &[AppIconGradientPreset] = &[
    AppIconGradientPreset {
        id: "aqua",
        start: [0x05, 0x7f, 0xd5],
        middle: None,
        end: [0x0e, 0xbd, 0xae],
    },
    AppIconGradientPreset {
        id: "arctic",
        start: [0x25, 0x63, 0xeb],
        middle: None,
        end: [0x67, 0xe8, 0xf9],
    },
    AppIconGradientPreset {
        id: "amethyst",
        start: [0x6d, 0x28, 0xd9],
        middle: None,
        end: [0xf4, 0x72, 0xb6],
    },
    AppIconGradientPreset {
        id: "sunset",
        start: [0xe1, 0x1d, 0x48],
        middle: None,
        end: [0xfb, 0xbf, 0x24],
    },
    AppIconGradientPreset {
        id: "emerald",
        start: [0x05, 0x96, 0x69],
        middle: None,
        end: [0x6e, 0xe7, 0xb7],
    },
    // 6. Lime
    AppIconGradientPreset {
        id: "lime",
        start: [0x65, 0xa3, 0x0d],
        middle: None,
        end: [0xbe, 0xf2, 0x64],
    },
    AppIconGradientPreset {
        id: "sakura",
        start: [0xdb, 0x27, 0x77],
        middle: None,
        end: [0xfb, 0xcf, 0xe8],
    },
    AppIconGradientPreset {
        id: "gold",
        start: [0xd9, 0x77, 0x06],
        middle: None,
        end: [0xfd, 0xe0, 0x47],
    },
    AppIconGradientPreset {
        id: "pearl",
        start: [0xe2, 0xe8, 0xf0],
        middle: None,
        end: [0xff, 0xff, 0xff],
    },
    AppIconGradientPreset {
        id: "monochrome",
        start: [0x64, 0x74, 0x8b],
        middle: None,
        end: [0xf1, 0xf5, 0xf9],
    },
    AppIconGradientPreset::solid("solid_white", [0xff, 0xff, 0xff]),
    AppIconGradientPreset::solid("solid_gray", [0x94, 0xa3, 0xb8]),
    AppIconGradientPreset::solid("solid_blue", [0x3b, 0x82, 0xf6]),
    AppIconGradientPreset::solid("solid_cyan", [0x06, 0xb6, 0xd4]),
    AppIconGradientPreset::solid("solid_green", [0x22, 0xc5, 0x5e]),
    AppIconGradientPreset::solid("solid_yellow", [0xea, 0xb3, 0x08]),
    AppIconGradientPreset::solid("solid_orange", [0xf9, 0x73, 0x16]),
    AppIconGradientPreset::solid("solid_red", [0xef, 0x44, 0x44]),
    AppIconGradientPreset::solid("solid_pink", [0xec, 0x48, 0x99]),
    AppIconGradientPreset::solid("solid_purple", [0x8b, 0x5c, 0xf6]),
];

/// Embedded original multi-icon file `icon.ico` (6 resolutions from 16x16 to 256x256).
static BASE_ICO_BYTES: &[u8] = include_bytes!("../../icons/icon.ico");

/// Decoded alpha mask of a single resolution from `icon.ico`.
#[derive(Debug, Clone)]
pub struct AlphaIconMask {
    /// Ordinal resource ID (`1..=6` in `RT_ICON`).
    pub resource_id: u16,
    /// Image width in pixels.
    pub width: u32,
    /// Image height in pixels.
    pub height: u32,
    /// Top padding of opaque region for exact SVG gradient alignment.
    pub content_top: u32,
    /// Height of the opaque logo region.
    pub content_height: u32,
    /// Alpha channel values array (length `width * height`).
    pub alphas: Vec<u8>,
}

/// Encoded PNG icon frame ready for writing into PE resources or ICO.
#[derive(Debug, Clone)]
pub struct EncodedIconFrame {
    /// `RT_ICON` resource ID (`1..=6`).
    pub resource_id: u16,
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
    /// Encoded PNG bytes.
    pub png_bytes: Vec<u8>,
}

static CACHED_ICON_MASKS: OnceLock<Vec<AlphaIconMask>> = OnceLock::new();

/// Normalizes a colorway identifier, returning a valid preset name.
pub fn normalize_variant_id(raw: &str) -> &'static str {
    let trimmed = raw.trim();
    APP_ICON_PRESETS
        .iter()
        .find(|p| p.id.eq_ignore_ascii_case(trimmed))
        .map(|p| p.id)
        .unwrap_or(DEFAULT_APP_ICON_VARIANT)
}

/// Returns the gradient preset configuration by its identifier.
pub fn find_preset(variant_id: &str) -> &'static AppIconGradientPreset {
    let normalized = normalize_variant_id(variant_id);
    APP_ICON_PRESETS
        .iter()
        .find(|p| p.id == normalized)
        .unwrap_or(&APP_ICON_PRESETS[0])
}

/// Reads a little-endian `u16` from a slice with bounds checking.
#[inline]
fn read_u16_le(bytes: &[u8], offset: usize) -> Option<u16> {
    let slice = bytes.get(offset..offset + 2)?;
    Some(u16::from_le_bytes([slice[0], slice[1]]))
}

/// Reads a little-endian `u32` from a slice with bounds checking.
#[inline]
fn read_u32_le(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

/// Decodes all 6 alpha mask resolutions from the embedded `icon.ico` once.
pub fn get_icon_masks() -> Result<&'static [AlphaIconMask], String> {
    if let Some(cached) = CACHED_ICON_MASKS.get() {
        return Ok(cached.as_slice());
    }

    let count = read_u16_le(BASE_ICO_BYTES, 4)
        .ok_or_else(|| "Повреждённый заголовок встроенного icon.ico".to_string())?
        as usize;

    let mut masks = Vec::with_capacity(count);
    for idx in 0..count {
        let entry_off = 6 + idx * 16;
        let data_size = read_u32_le(BASE_ICO_BYTES, entry_off + 8)
            .ok_or_else(|| "Ошибка чтения размера записи ICO".to_string())?
            as usize;
        let data_offset = read_u32_le(BASE_ICO_BYTES, entry_off + 12)
            .ok_or_else(|| "Ошибка чтения смещения записи ICO".to_string())?
            as usize;

        let png_slice = BASE_ICO_BYTES
            .get(data_offset..data_offset + data_size)
            .ok_or_else(|| "Выход смещения ICO за пределы буфера".to_string())?;

        let decoded = image::load_from_memory_with_format(png_slice, ImageFormat::Png)
            .map_err(|e| format!("Ошибка декодирования PNG-слоя icon.ico: {e}"))?
            .into_rgba8();

        let width = decoded.width();
        let height = decoded.height();
        let mut alphas = Vec::with_capacity((width * height) as usize);
        let mut min_y = height;
        let mut max_y = 0u32;

        for (y, row) in decoded.rows().enumerate() {
            for px in row {
                let alpha = px.0[3];
                alphas.push(alpha);
                if alpha > 0 {
                    let y_u32 = y as u32;
                    if y_u32 < min_y {
                        min_y = y_u32;
                    }
                    if y_u32 > max_y {
                        max_y = y_u32;
                    }
                }
            }
        }

        let (content_top, content_height) = if max_y >= min_y {
            (min_y, (max_y - min_y + 1).max(1))
        } else {
            (0, height.max(1))
        };

        masks.push(AlphaIconMask {
            resource_id: (idx + 1) as u16,
            width,
            height,
            content_top,
            content_height,
            alphas,
        });
    }

    let _ = CACHED_ICON_MASKS.set(masks);
    CACHED_ICON_MASKS
        .get()
        .map(|v| v.as_slice())
        .ok_or_else(|| "Не удалось сохранить кэш альфа-масок иконок".to_string())
}

/// Linearly interpolates a color channel and RGB triplet.
#[inline]
fn lerp_rgb(a: [u8; 3], b: [u8; 3], t: f64) -> [u8; 3] {
    let c = t.clamp(0.0, 1.0);
    let mix = |x: u8, y: u8| (x as f64 + (y as f64 - x as f64) * c).round().clamp(0.0, 255.0) as u8;
    [mix(a[0], b[0]), mix(a[1], b[1]), mix(a[2], b[2])]
}

/// Computes pixel color along the `assets/app-icon-svg.svg` linear gradient vector.
#[inline]
fn sample_gradient(
    preset: &AppIconGradientPreset,
    px: u32,
    py: u32,
    mask: &AlphaIconMask,
) -> [u8; 3] {
    let svg_x = (px as f64 + 0.5) * (603.87 / mask.width.max(1) as f64);
    let svg_y = ((py as f64 + 0.5) - mask.content_top as f64)
        * (546.58 / mask.content_height.max(1) as f64);

    const X1: f64 = 495.76;
    const Y1: f64 = 609.0;
    const DX: f64 = 108.11 - 495.76;
    const DY: f64 = -62.42 - 609.0;
    const LEN_SQ: f64 = DX * DX + DY * DY;

    let t = (((svg_x - X1) * DX + (svg_y - Y1) * DY) / LEN_SQ).clamp(0.0, 1.0);

    if t <= 0.2 {
        return preset.start;
    }
    if t >= 0.9 {
        return preset.end;
    }

    if let Some(mid) = preset.middle {
        const MID: f64 = 0.55;
        if t <= MID {
            lerp_rgb(preset.start, mid, (t - 0.2) / (MID - 0.2))
        } else {
            lerp_rgb(mid, preset.end, (t - MID) / (0.9 - MID))
        }
    } else {
        lerp_rgb(preset.start, preset.end, (t - 0.2) / (0.9 - 0.2))
    }
}

/// Tints the given alpha mask with colors of the specified preset, returning an RGBA buffer.
pub fn render_mask_rgba(mask: &AlphaIconMask, preset: &AppIconGradientPreset) -> Vec<u8> {
    let mut rgba = Vec::with_capacity((mask.width * mask.height * 4) as usize);
    if preset.is_solid() {
        let [r, g, b] = preset.start;
        for &alpha in &mask.alphas {
            if alpha == 0 {
                rgba.extend_from_slice(&[0, 0, 0, 0]);
            } else {
                rgba.extend_from_slice(&[r, g, b, alpha]);
            }
        }
        return rgba;
    }

    for py in 0..mask.height {
        let row_offset = (py * mask.width) as usize;
        for px in 0..mask.width {
            let alpha = mask.alphas[row_offset + px as usize];
            if alpha == 0 {
                rgba.extend_from_slice(&[0, 0, 0, 0]);
            } else {
                let [r, g, b] = sample_gradient(preset, px, py, mask);
                rgba.extend_from_slice(&[r, g, b, alpha]);
            }
        }
    }
    rgba
}

/// Generates an RGBA buffer for the nearest reference resolution (`16, 24, 32, 48, 64, 256`).
pub fn render_rgba_for_size(
    variant_id: &str,
    desired_size: u32,
) -> Result<(u32, u32, Vec<u8>), String> {
    let preset = find_preset(variant_id);
    let masks = get_icon_masks()?;
    let mask = masks
        .iter()
        .find(|m| m.width == desired_size)
        .or_else(|| masks.iter().max_by_key(|m| m.width))
        .ok_or_else(|| "Отсутствуют маски иконки".to_string())?;

    Ok((mask.width, mask.height, render_mask_rgba(mask, preset)))
}

/// Generates all 6 PNG icon frames (32, 16, 24, 48, 64, 256) for writing into `.exe` resources.
pub fn render_icon_frames_png(variant_id: &str) -> Result<Vec<EncodedIconFrame>, String> {
    let preset = find_preset(variant_id);
    let masks = get_icon_masks()?;
    let mut frames = Vec::with_capacity(masks.len());

    for mask in masks {
        let rgba = render_mask_rgba(mask, preset);
        let mut png_bytes = Vec::new();
        let encoder = image::codecs::png::PngEncoder::new(Cursor::new(&mut png_bytes));
        encoder
            .write_image(&rgba, mask.width, mask.height, ColorType::Rgba8.into())
            .map_err(|e| format!("Ошибка кодирования PNG {}x{}: {e}", mask.width, mask.height))?;

        frames.push(EncodedIconFrame {
            resource_id: mask.resource_id,
            width: mask.width,
            height: mask.height,
            png_bytes,
        });
    }

    Ok(frames)
}

/// Helper to write the first 10 common bytes (`width`, `height`, `planes`, `bit_count`, `size`)
/// for `GRPICONDIRENTRY` and `ICONDIRENTRY` structures.
#[inline]
fn push_icon_entry_prefix(out: &mut Vec<u8>, frame: &EncodedIconFrame) {
    let w_byte = if frame.width >= 256 { 0 } else { frame.width as u8 };
    let h_byte = if frame.height >= 256 { 0 } else { frame.height as u8 };
    out.push(w_byte);
    out.push(h_byte);
    out.push(0); // bColorCount
    out.push(0); // bReserved
    out.extend_from_slice(&1u16.to_le_bytes()); // wPlanes
    out.extend_from_slice(&32u16.to_le_bytes()); // wBitCount
    out.extend_from_slice(&(frame.png_bytes.len() as u32).to_le_bytes());
}

/// Builds the binary `GRPICONDIR` (`RT_GROUP_ICON`) header for Windows PE resources.
pub fn build_grp_icon_dir(frames: &[EncodedIconFrame]) -> Vec<u8> {
    let mut out = Vec::with_capacity(6 + frames.len() * 14);
    out.extend_from_slice(&0u16.to_le_bytes()); // idReserved
    out.extend_from_slice(&1u16.to_le_bytes()); // idType = 1 (Icon)
    out.extend_from_slice(&(frames.len() as u16).to_le_bytes());

    for frame in frames {
        push_icon_entry_prefix(&mut out, frame);
        out.extend_from_slice(&frame.resource_id.to_le_bytes());
    }

    out
}

/// Builds a complete multi-layer `.ico` file (6 PNG layers) for Windows Explorer associations.
pub fn build_ico_bytes(variant_id: &str) -> Result<Vec<u8>, String> {
    let frames = render_icon_frames_png(variant_id)?;
    let header_len = 6 + frames.len() * 16;
    let payload_len: usize = frames.iter().map(|f| f.png_bytes.len()).sum();
    let mut out = Vec::with_capacity(header_len + payload_len);

    out.extend_from_slice(&0u16.to_le_bytes()); // idReserved
    out.extend_from_slice(&1u16.to_le_bytes()); // idType = 1 (Icon)
    out.extend_from_slice(&(frames.len() as u16).to_le_bytes());

    let mut offset = header_len as u32;
    for frame in &frames {
        push_icon_entry_prefix(&mut out, frame);
        out.extend_from_slice(&offset.to_le_bytes());
        offset = offset.saturating_add(frame.png_bytes.len() as u32);
    }

    for frame in &frames {
        out.extend_from_slice(&frame.png_bytes);
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_twenty_presets_render_six_png_layers_and_group() {
        assert_eq!(APP_ICON_PRESETS.len(), 20);
        for preset in APP_ICON_PRESETS {
            let frames = render_icon_frames_png(preset.id).expect("PNG слои должны строиться");
            assert_eq!(frames.len(), 6);
            let grp = build_grp_icon_dir(&frames);
            assert_eq!(grp.len(), 6 + 6 * 14);
            // Verify PNG header for each layer
            for frame in &frames {
                assert_eq!(&frame.png_bytes[..4], b"\x89PNG");
            }
        }
    }

    #[test]
    fn solid_presets_preserve_exact_rgb_color() {
        let solid = find_preset("solid_red");
        assert!(solid.is_solid());
        let (_, _, rgba) = render_rgba_for_size("solid_red", 32).expect("RGBA буфер должен строиться");
        let opaque_px = rgba
            .chunks_exact(4)
            .find(|px| px[3] > 0)
            .expect("В маске должны быть непрозрачные пиксели");
        assert_eq!(&opaque_px[..3], &[0xef, 0x44, 0x44]);
    }

    #[test]
    fn unknown_variant_falls_back_to_aqua() {
        assert_eq!(normalize_variant_id("unknown"), DEFAULT_APP_ICON_VARIANT);
        assert_eq!(normalize_variant_id("SUNSET"), "sunset");
    }

    #[test]
    fn build_ico_bytes_produces_valid_multi_layer_ico() {
        let ico = build_ico_bytes("solid_blue").expect("ICO должен собираться");
        assert!(ico.len() > 1000);
        // Reserved = 0, Type = 1 (Icon), Count = 6
        assert_eq!(&ico[0..6], &[0, 0, 1, 0, 6, 0]);
    }
}
