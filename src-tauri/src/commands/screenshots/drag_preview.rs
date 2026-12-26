//! Renders a rounded, bordered, softly-shadowed straight-RGBA/BGRA drag preview card
//! (with optional stacked deck and vector-SDF count pill) for native OLE drag-out.

use fast_image_resize::{
    images::{TypedImage, TypedImageRef},
    pixels::U8x3,
    FilterType, ResizeAlg, ResizeOptions, Resizer,
};

const MAX_CARD_WIDTH: f32 = 224.0;
const MAX_CARD_HEIGHT: f32 = 156.0;
const MIN_CARD_WIDTH: u32 = 64;
const MIN_CARD_HEIGHT: u32 = 48;
const CARD_CORNER_RADIUS: f32 = 11.5;

const PAD_LEFT: f32 = 14.0;
const PAD_RIGHT: f32 = 14.0;
const PAD_TOP: f32 = 12.0;
const PAD_BOTTOM: f32 = 18.0;

const SHADOW_OFFSET_Y: f32 = 4.0;
const SHADOW_SIGMA: f32 = 5.5;
const SHADOW_MAX_ALPHA: f32 = 0.42;
const SHADOW_COLOR: [f32; 3] = [10.0, 14.0, 24.0];

const BORDER_WIDTH: f32 = 1.4;
const INNER_RIM_WIDTH: f32 = 0.8;

const BADGE_HEIGHT: f32 = 22.0;
const BADGE_RADIUS: f32 = BADGE_HEIGHT * 0.5;
const BADGE_RING: f32 = 1.75;
const BADGE_FILL: [f32; 3] = [47.0, 127.0, 245.0];
const BADGE_RING_COLOR: [f32; 3] = [248.0, 250.0, 252.0];
const BADGE_TEXT_COLOR: [f32; 3] = [255.0, 255.0, 255.0];

/// Straight (non-premultiplied) 32-bit BGRA drag bitmap and cursor anchor.
#[derive(Debug, Clone)]
pub(crate) struct DragPreview {
    pub width: u32,
    pub height: u32,
    pub hotspot_x: i32,
    pub hotspot_y: i32,
    /// Top-down straight-alpha BGRA bytes suitable for `SHDRAGIMAGE` with `CLR_NONE`.
    pub bgra_straight: Vec<u8>,
}

/// Builds a rounded drag card preview from `source_image` for `total_files` items.
pub(crate) fn build_drag_preview(
    source_image: &image::DynamicImage,
    total_files: usize,
) -> Result<DragPreview, String> {
    let src_w = source_image.width();
    let src_h = source_image.height();
    if src_w == 0 || src_h == 0 {
        return Err("Source image has zero dimensions".into());
    }

    let (card_w, card_h) = fit_card_size(src_w, src_h);
    let resized_rgb = resize_rgb_cover(source_image, card_w, card_h)?;

    let deck_layers = match total_files {
        0 | 1 => 0usize,
        2 => 1usize,
        _ => 2usize,
    };
    let extra_right = match deck_layers {
        0 => 0.0,
        1 => 10.0,
        _ => 15.0,
    };
    let extra_top = match deck_layers {
        0 => 0.0,
        1 => 10.0,
        _ => 14.0,
    };

    let card_x = PAD_LEFT;
    let card_y = PAD_TOP + extra_top;
    let canvas_w = (card_x + card_w as f32 + PAD_RIGHT + extra_right).ceil() as u32;
    let canvas_h = (card_y + card_h as f32 + PAD_BOTTOM).ceil() as u32;

    // Premultiplied float RGBA canvas for clean linear compositing.
    let pixel_count = (canvas_w as usize) * (canvas_h as usize);
    let mut canvas = vec![[0.0f32; 4]; pixel_count];

    let cw = card_w as f32;
    let ch = card_h as f32;
    let half_w = cw * 0.5;
    let half_h = ch * 0.5;
    let card_cx = card_x + half_w;
    let card_cy = card_y + half_h;

    if deck_layers >= 2 {
        draw_back_card(
            &mut canvas,
            canvas_w,
            canvas_h,
            card_cx + 11.0,
            card_cy - 9.0,
            half_w,
            half_h,
            CARD_CORNER_RADIUS,
            [26.0, 34.0, 48.0],
            0.90,
            0.28,
        );
    }
    if deck_layers >= 1 {
        draw_back_card(
            &mut canvas,
            canvas_w,
            canvas_h,
            card_cx + 5.5,
            card_cy - 4.5,
            half_w,
            half_h,
            CARD_CORNER_RADIUS,
            [38.0, 49.0, 66.0],
            0.95,
            0.42,
        );
    }

    draw_front_shadow(&mut canvas, canvas_w, canvas_h, card_cx, card_cy, half_w, half_h);
    draw_front_card(
        &mut canvas,
        canvas_w,
        canvas_h,
        card_x,
        card_y,
        card_w,
        card_h,
        &resized_rgb,
    );

    if total_files > 1 {
        let label = if total_files > 99 {
            "99+".to_string()
        } else {
            total_files.to_string()
        };
        let badge_cx = (card_x + cw - 8.0).min(canvas_w as f32 - BADGE_RADIUS - 8.0);
        let badge_cy = (card_y + 8.0).max(BADGE_RADIUS + 5.0);
        draw_count_badge(&mut canvas, canvas_w, canvas_h, badge_cx, badge_cy, &label);
    }

    // Convert premultiplied float RGBA -> straight-alpha u8 BGRA for Windows IDragSourceHelper.
    let mut bgra_straight = Vec::with_capacity(pixel_count * 4);
    for px in canvas {
        let a = px[3].clamp(0.0, 1.0);
        if a <= 1e-4 {
            bgra_straight.extend_from_slice(&[0, 0, 0, 0]);
        } else {
            let r = (px[0] / a).clamp(0.0, 255.0).round() as u8;
            let g = (px[1] / a).clamp(0.0, 255.0).round() as u8;
            let b = (px[2] / a).clamp(0.0, 255.0).round() as u8;
            let alpha_u8 = (a * 255.0).round() as u8;
            bgra_straight.extend_from_slice(&[b, g, r, alpha_u8]);
        }
    }

    Ok(DragPreview {
        width: canvas_w,
        height: canvas_h,
        hotspot_x: card_cx.round() as i32,
        hotspot_y: card_cy.round() as i32,
        bgra_straight,
    })
}

fn fit_card_size(src_w: u32, src_h: u32) -> (u32, u32) {
    let ratio = src_w as f32 / src_h as f32;
    let (mut w, mut h) = if ratio >= MAX_CARD_WIDTH / MAX_CARD_HEIGHT {
        (MAX_CARD_WIDTH, MAX_CARD_WIDTH / ratio)
    } else {
        (MAX_CARD_HEIGHT * ratio, MAX_CARD_HEIGHT)
    };
    w = w.round().clamp(MIN_CARD_WIDTH as f32, MAX_CARD_WIDTH);
    h = h.round().clamp(MIN_CARD_HEIGHT as f32, MAX_CARD_HEIGHT);
    (w as u32, h as u32)
}

fn resize_rgb_cover(
    source_image: &image::DynamicImage,
    dst_w: u32,
    dst_h: u32,
) -> Result<Vec<u8>, String> {
    let rgb = source_image.to_rgb8();
    let src_w = rgb.width();
    let src_h = rgb.height();
    let src_ratio = src_w as f32 / src_h as f32;
    let dst_ratio = dst_w as f32 / dst_h as f32;

    // Crop gently when aspect ratio exceeds clamped bounds so the card never stretches.
    let (crop_x, crop_y, crop_w, crop_h) = if src_ratio > dst_ratio * 1.02 {
        let cw = ((src_h as f32) * dst_ratio).round().max(1.0) as u32;
        ((src_w.saturating_sub(cw)) / 2, 0, cw.min(src_w), src_h)
    } else if src_ratio < dst_ratio / 1.02 {
        let ch = ((src_w as f32) / dst_ratio).round().max(1.0) as u32;
        (0, (src_h.saturating_sub(ch)) / 2, src_w, ch.min(src_h))
    } else {
        (0, 0, src_w, src_h)
    };

    let cropped = if crop_w != src_w || crop_h != src_h {
        image::imageops::crop_imm(&rgb, crop_x, crop_y, crop_w, crop_h).to_image()
    } else {
        rgb
    };

    let src_view = TypedImageRef::<U8x3>::from_buffer(crop_w, crop_h, cropped.as_raw())
        .map_err(|e| e.to_string())?;
    let mut dst_buf = vec![0u8; (dst_w as usize) * (dst_h as usize) * 3];
    let mut dst_image = TypedImage::<U8x3>::from_buffer(dst_w, dst_h, &mut dst_buf)
        .map_err(|e| e.to_string())?;
    let options = ResizeOptions::new()
        .resize_alg(ResizeAlg::Convolution(FilterType::CatmullRom))
        .use_alpha(false);
    Resizer::new()
        .resize_typed(&src_view, &mut dst_image, &options)
        .map_err(|e| e.to_string())?;
    Ok(dst_buf)
}

#[inline]
fn rounded_rect_sdf(px: f32, py: f32, cx: f32, cy: f32, half_w: f32, half_h: f32, r: f32) -> f32 {
    let qx = (px - cx).abs() - (half_w - r);
    let qy = (py - cy).abs() - (half_h - r);
    let ox = qx.max(0.0);
    let oy = qy.max(0.0);
    (ox * ox + oy * oy).sqrt() + qx.max(qy).min(0.0) - r
}

#[inline]
fn segment_dist(px: f32, py: f32, ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    let pax = px - ax;
    let pay = py - ay;
    let bax = bx - ax;
    let bay = by - ay;
    let denom = bax * bax + bay * bay;
    let h = if denom > 1e-6 {
        ((pax * bax + pay * bay) / denom).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let dx = pax - bax * h;
    let dy = pay - bay * h;
    (dx * dx + dy * dy).sqrt()
}

#[inline]
fn blend_over(dst: &mut [f32; 4], rgb: [f32; 3], alpha: f32) {
    let a = alpha.clamp(0.0, 1.0);
    if a <= 1e-5 {
        return;
    }
    let inv = 1.0 - a;
    dst[0] = rgb[0] * a + dst[0] * inv;
    dst[1] = rgb[1] * a + dst[1] * inv;
    dst[2] = rgb[2] * a + dst[2] * inv;
    dst[3] = a + dst[3] * inv;
}

#[allow(clippy::too_many_arguments)]
fn draw_back_card(
    canvas: &mut [[f32; 4]],
    canvas_w: u32,
    canvas_h: u32,
    cx: f32,
    cy: f32,
    half_w: f32,
    half_h: f32,
    radius: f32,
    fill: [f32; 3],
    fill_alpha: f32,
    border_alpha: f32,
) {
    for y in 0..canvas_h {
        let py = y as f32 + 0.5;
        let row = (y as usize) * (canvas_w as usize);
        for x in 0..canvas_w {
            let px = x as f32 + 0.5;
            let sd_shadow = rounded_rect_sdf(px, py - 2.5, cx, cy, half_w, half_h, radius);
            if sd_shadow > 0.0 && sd_shadow < 12.0 {
                let falloff = (-0.5 * (sd_shadow / 4.2).powi(2)).exp();
                blend_over(&mut canvas[row + x as usize], SHADOW_COLOR, falloff * 0.24);
            }
            let sd = rounded_rect_sdf(px, py, cx, cy, half_w, half_h, radius);
            let cov = (0.5 - sd).clamp(0.0, 1.0);
            if cov > 0.0 {
                let px_out = &mut canvas[row + x as usize];
                blend_over(px_out, fill, cov * fill_alpha);
                if sd > -1.2 {
                    let edge = (1.0 - (sd + 0.6).abs() / 0.8).clamp(0.0, 1.0);
                    blend_over(px_out, [255.0, 255.0, 255.0], edge * cov * border_alpha);
                }
            }
        }
    }
}

fn draw_front_shadow(
    canvas: &mut [[f32; 4]],
    canvas_w: u32,
    canvas_h: u32,
    cx: f32,
    cy: f32,
    half_w: f32,
    half_h: f32,
) {
    for y in 0..canvas_h {
        let py = y as f32 + 0.5;
        let row = (y as usize) * (canvas_w as usize);
        for x in 0..canvas_w {
            let px = x as f32 + 0.5;
            let sd = rounded_rect_sdf(
                px,
                py - SHADOW_OFFSET_Y,
                cx,
                cy,
                half_w - 1.0,
                half_h - 1.0,
                CARD_CORNER_RADIUS,
            );
            if sd < SHADOW_SIGMA * 3.0 {
                let d = sd.max(0.0);
                let falloff = (-0.5 * (d / SHADOW_SIGMA).powi(2)).exp();
                blend_over(
                    &mut canvas[row + x as usize],
                    SHADOW_COLOR,
                    falloff * SHADOW_MAX_ALPHA,
                );
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_front_card(
    canvas: &mut [[f32; 4]],
    canvas_w: u32,
    canvas_h: u32,
    card_x: f32,
    card_y: f32,
    card_w: u32,
    card_h: u32,
    rgb: &[u8],
) {
    let cw = card_w as f32;
    let ch = card_h as f32;
    let half_w = cw * 0.5;
    let half_h = ch * 0.5;
    let cx = card_x + half_w;
    let cy = card_y + half_h;

    let x0 = (card_x.floor() as i32 - 2).max(0) as u32;
    let y0 = (card_y.floor() as i32 - 2).max(0) as u32;
    let x1 = ((card_x + cw).ceil() as u32 + 2).min(canvas_w);
    let y1 = ((card_y + ch).ceil() as u32 + 2).min(canvas_h);

    for y in y0..y1 {
        let py = y as f32 + 0.5;
        let row = (y as usize) * (canvas_w as usize);
        let sy = ((py - card_y - 0.5).round() as i32).clamp(0, card_h as i32 - 1) as usize;
        let sheen_t = (1.0 - (py - card_y) / (ch * 0.30)).clamp(0.0, 1.0);
        let sheen_alpha = sheen_t * sheen_t * 0.14;

        for x in x0..x1 {
            let px = x as f32 + 0.5;
            let sd = rounded_rect_sdf(px, py, cx, cy, half_w, half_h, CARD_CORNER_RADIUS);
            let cov = (0.5 - sd).clamp(0.0, 1.0);
            if cov <= 0.0 {
                continue;
            }

            let sx = ((px - card_x - 0.5).round() as i32).clamp(0, card_w as i32 - 1) as usize;
            let idx = (sy * (card_w as usize) + sx) * 3;
            let img_rgb = [rgb[idx] as f32, rgb[idx + 1] as f32, rgb[idx + 2] as f32];

            let px_out = &mut canvas[row + x as usize];
            blend_over(px_out, img_rgb, cov);

            // Subtle top specular sheen echoing L-MPV's Liquid Glass card look.
            if sheen_alpha > 0.0 {
                blend_over(px_out, [255.0, 255.0, 255.0], cov * sheen_alpha);
            }

            // Inner dark hairline + crisp translucent outer light rim for contrast on any backdrop.
            if sd > -(BORDER_WIDTH + INNER_RIM_WIDTH + 0.6) {
                let inner_cov = (1.0
                    - ((sd + BORDER_WIDTH + INNER_RIM_WIDTH * 0.5).abs()
                        / (INNER_RIM_WIDTH * 0.8 + 0.4)))
                    .clamp(0.0, 1.0);
                if inner_cov > 0.0 {
                    blend_over(px_out, [12.0, 18.0, 30.0], inner_cov * cov * 0.34);
                }

                let border_cov = ((sd + BORDER_WIDTH + 0.5).clamp(0.0, 1.0)) * cov;
                if border_cov > 0.0 {
                    blend_over(px_out, [255.0, 255.0, 255.0], border_cov * 0.78);
                }
            }
        }
    }
}

/// Returns normalized stroke segments `[ax, ay, bx, by]` inside `[0..1] x [0..1]`
/// for crisp vector-SDF rendering of count badge digits without external font files.
fn glyph_segments(ch: char) -> &'static [[f32; 4]] {
    match ch {
        '0' => &[
            [0.25, 0.12, 0.75, 0.12],
            [0.75, 0.12, 0.85, 0.28],
            [0.85, 0.28, 0.85, 0.72],
            [0.85, 0.72, 0.75, 0.88],
            [0.75, 0.88, 0.25, 0.88],
            [0.25, 0.88, 0.15, 0.72],
            [0.15, 0.72, 0.15, 0.28],
            [0.15, 0.28, 0.25, 0.12],
        ],
        '1' => &[
            [0.30, 0.26, 0.55, 0.12],
            [0.55, 0.12, 0.55, 0.88],
            [0.28, 0.88, 0.80, 0.88],
        ],
        '2' => &[
            [0.18, 0.26, 0.30, 0.12],
            [0.30, 0.12, 0.72, 0.12],
            [0.72, 0.12, 0.84, 0.26],
            [0.84, 0.26, 0.84, 0.40],
            [0.84, 0.40, 0.16, 0.88],
            [0.16, 0.88, 0.86, 0.88],
        ],
        '3' => &[
            [0.18, 0.14, 0.74, 0.14],
            [0.74, 0.14, 0.84, 0.28],
            [0.84, 0.28, 0.72, 0.48],
            [0.38, 0.48, 0.72, 0.48],
            [0.72, 0.48, 0.86, 0.64],
            [0.86, 0.64, 0.86, 0.74],
            [0.86, 0.74, 0.72, 0.88],
            [0.72, 0.88, 0.18, 0.88],
        ],
        '4' => &[
            [0.72, 0.88, 0.72, 0.12],
            [0.72, 0.12, 0.14, 0.64],
            [0.14, 0.64, 0.88, 0.64],
        ],
        '5' => &[
            [0.82, 0.14, 0.20, 0.14],
            [0.20, 0.14, 0.18, 0.48],
            [0.18, 0.48, 0.70, 0.46],
            [0.70, 0.46, 0.85, 0.60],
            [0.85, 0.60, 0.85, 0.74],
            [0.85, 0.74, 0.70, 0.88],
            [0.70, 0.88, 0.18, 0.88],
        ],
        '6' => &[
            [0.78, 0.14, 0.34, 0.14],
            [0.34, 0.14, 0.16, 0.38],
            [0.16, 0.38, 0.16, 0.74],
            [0.16, 0.74, 0.30, 0.88],
            [0.30, 0.88, 0.72, 0.88],
            [0.72, 0.88, 0.85, 0.74],
            [0.85, 0.74, 0.85, 0.60],
            [0.85, 0.60, 0.70, 0.48],
            [0.70, 0.48, 0.16, 0.48],
        ],
        '7' => &[
            [0.16, 0.14, 0.86, 0.14],
            [0.86, 0.14, 0.38, 0.88],
        ],
        '8' => &[
            [0.28, 0.12, 0.72, 0.12],
            [0.72, 0.12, 0.82, 0.28],
            [0.82, 0.28, 0.70, 0.48],
            [0.70, 0.48, 0.30, 0.48],
            [0.30, 0.48, 0.18, 0.28],
            [0.18, 0.28, 0.28, 0.12],
            [0.30, 0.48, 0.15, 0.66],
            [0.15, 0.66, 0.15, 0.76],
            [0.15, 0.76, 0.28, 0.88],
            [0.28, 0.88, 0.72, 0.88],
            [0.72, 0.88, 0.85, 0.76],
            [0.85, 0.76, 0.85, 0.66],
            [0.85, 0.66, 0.70, 0.48],
        ],
        '9' => &[
            [0.22, 0.88, 0.66, 0.88],
            [0.66, 0.88, 0.84, 0.62],
            [0.84, 0.62, 0.84, 0.26],
            [0.84, 0.26, 0.70, 0.12],
            [0.70, 0.12, 0.28, 0.12],
            [0.28, 0.12, 0.15, 0.26],
            [0.15, 0.26, 0.15, 0.40],
            [0.15, 0.40, 0.30, 0.52],
            [0.30, 0.52, 0.84, 0.52],
        ],
        '+' => &[
            [0.50, 0.24, 0.50, 0.76],
            [0.20, 0.50, 0.80, 0.50],
        ],
        _ => &[],
    }
}

fn draw_count_badge(
    canvas: &mut [[f32; 4]],
    canvas_w: u32,
    canvas_h: u32,
    cx: f32,
    cy: f32,
    label: &str,
) {
    let char_count = label.chars().count();
    let glyph_w = 7.4f32;
    let glyph_h = 10.6f32;
    let glyph_gap = 1.6f32;
    let text_w = char_count as f32 * glyph_w + (char_count.saturating_sub(1)) as f32 * glyph_gap;
    let pill_w = (text_w + 13.0).max(BADGE_HEIGHT);
    let half_w = pill_w * 0.5;
    let half_h = BADGE_HEIGHT * 0.5;

    let x0 = ((cx - half_w - 8.0).floor() as i32).max(0) as u32;
    let y0 = ((cy - half_h - 6.0).floor() as i32).max(0) as u32;
    let x1 = ((cx + half_w + 8.0).ceil() as u32).min(canvas_w);
    let y1 = ((cy + half_h + 10.0).ceil() as u32).min(canvas_h);

    for y in y0..y1 {
        let py = y as f32 + 0.5;
        let row = (y as usize) * (canvas_w as usize);
        for x in x0..x1 {
            let px = x as f32 + 0.5;
            let sd_shadow = rounded_rect_sdf(px, py - 2.0, cx, cy, half_w, half_h, BADGE_RADIUS);
            if sd_shadow < 8.0 {
                let d = sd_shadow.max(0.0);
                let falloff = (-0.5 * (d / 2.6).powi(2)).exp();
                blend_over(&mut canvas[row + x as usize], SHADOW_COLOR, falloff * 0.45);
            }

            let sd = rounded_rect_sdf(px, py, cx, cy, half_w, half_h, BADGE_RADIUS);
            let outer_cov = (0.5 - sd).clamp(0.0, 1.0);
            if outer_cov <= 0.0 {
                continue;
            }
            let px_out = &mut canvas[row + x as usize];
            blend_over(px_out, BADGE_RING_COLOR, outer_cov);

            let inner_cov = (0.5 - (sd + BADGE_RING)).clamp(0.0, 1.0);
            if inner_cov > 0.0 {
                blend_over(px_out, BADGE_FILL, inner_cov);
            }
        }
    }

    let start_x = cx - text_w * 0.5;
    let start_y = cy - glyph_h * 0.5;
    let stroke_half = 0.92f32;
    for (idx, ch) in label.chars().enumerate() {
        let gx = start_x + idx as f32 * (glyph_w + glyph_gap);
        let segs = glyph_segments(ch);
        let bx0 = ((gx - 2.0).floor() as i32).max(0) as u32;
        let by0 = ((start_y - 2.0).floor() as i32).max(0) as u32;
        let bx1 = ((gx + glyph_w + 2.0).ceil() as u32).min(canvas_w);
        let by1 = ((start_y + glyph_h + 2.0).ceil() as u32).min(canvas_h);
        for y in by0..by1 {
            let py = y as f32 + 0.5;
            let row = (y as usize) * (canvas_w as usize);
            for x in bx0..bx1 {
                let px = x as f32 + 0.5;
                let mut min_d = f32::INFINITY;
                for seg in segs {
                    let d = segment_dist(
                        px,
                        py,
                        gx + seg[0] * glyph_w,
                        start_y + seg[1] * glyph_h,
                        gx + seg[2] * glyph_w,
                        start_y + seg[3] * glyph_h,
                    );
                    if d < min_d {
                        min_d = d;
                    }
                }
                let cov = (stroke_half + 0.5 - min_d).clamp(0.0, 1.0);
                if cov > 0.0 {
                    blend_over(&mut canvas[row + x as usize], BADGE_TEXT_COLOR, cov);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pixel_at(preview: &DragPreview, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y * preview.width + x) as usize) * 4;
        let b = preview.bgra_straight[idx];
        let g = preview.bgra_straight[idx + 1];
        let r = preview.bgra_straight[idx + 2];
        let a = preview.bgra_straight[idx + 3];
        [r, g, b, a]
    }

    #[test]
    fn single_card_keeps_transparent_corners_and_opaque_pure_black_center() {
        let black = image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(
            320,
            180,
            image::Rgb([0, 0, 0]),
        ));
        let preview = build_drag_preview(&black, 1).expect("preview must render");
        assert_eq!(pixel_at(&preview, 0, 0)[3], 0, "outer corner must be transparent");
        let center = pixel_at(&preview, preview.hotspot_x as u32, preview.hotspot_y as u32);
        assert_eq!(center, [0, 0, 0, 255], "pure black screenshot center stays opaque");
        assert!(preview.hotspot_x > 100 && preview.hotspot_y > 50);
    }

    #[test]
    fn multi_card_expands_canvas_and_draws_badge() {
        let sample = image::DynamicImage::ImageRgb8(image::RgbImage::from_fn(480, 270, |x, y| {
            image::Rgb([(x / 2) as u8, (y) as u8, 180])
        }));
        let single = build_drag_preview(&sample, 1).expect("single preview");
        let multi = build_drag_preview(&sample, 12).expect("multi preview");
        let overflow = build_drag_preview(&sample, 120).expect("99+ preview");
        assert!(multi.width > single.width);
        assert!(multi.height > single.height);
        assert_eq!(overflow.width, multi.width);
        let badge_px = pixel_at(&multi, (multi.width - 28).min(multi.width - 1), 22);
        assert!(badge_px[3] > 200, "count badge area must be opaque");
    }
}
