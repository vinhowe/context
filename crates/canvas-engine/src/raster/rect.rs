//! Fast CPU rectangle rasterizer with axis-aligned interior scanline fill/blend fast paths.

use super::{
    CanvasBuf, clamp_pixel_box, clamped_u8, linear_to_srgb, mix_rgb, non_neg_usize, sdf, smoothstep,
};

struct RectStyle {
    cx: f32,
    cy: f32,
    half_w: f32,
    half_h: f32,
    radius: f32,
    stroke_px: f32,
    shape_kind: f32,
    is_hollow: bool,
    fill_srgb: [f32; 3],
    border_srgb: [f32; 3],
    base_a: f32,
    opacity: f32,
}

#[expect(clippy::cast_precision_loss, reason = "rect pixel loop coords to f32")]
pub(super) fn draw_one_rect(buf: &mut CanvasBuf, inst: [f32; 12], opacity: f32) {
    let zoom = buf.zoom;
    let half_w = inst[2] * zoom * 0.5;
    let half_h = inst[3] * zoom * 0.5;
    if half_w <= 0.1 || half_h <= 0.1 {
        return;
    }
    let cx = (inst[0] + buf.anchor_offset_rel[0] + inst[2] * 0.5) * zoom;
    let cy = (inst[1] + buf.anchor_offset_rel[1] + inst[3] * 0.5) * zoom;
    let rot = inst[9];
    let (sin_r, cos_r) = rot.sin_cos();
    let ext_x = half_w * cos_r.abs() + half_h * sin_r.abs() + 2.0;
    let ext_y = half_w * sin_r.abs() + half_h * cos_r.abs() + 2.0;
    let Some((x0, x1, y0, y1)) =
        clamp_pixel_box(buf, cx - ext_x, cx + ext_x, cy - ext_y, cy + ext_y)
    else {
        return;
    };

    let radius = (inst[8] * zoom).min(half_w.min(half_h)).max(0.0);
    let stroke_raw = inst[10];
    let (shape_kind, hollow_flag) = sdf::decode_shape_mode(inst[11]);
    let is_hollow = stroke_raw > 0.0 && hollow_flag;
    let stroke_px = if stroke_raw <= 0.0 {
        0.0
    } else if is_hollow {
        (stroke_raw * zoom).max(0.5)
    } else {
        (stroke_raw * zoom.min(1.5)).max(1.0)
    };
    let fill_srgb = linear_to_srgb([inst[4], inst[5], inst[6]]);
    let border_srgb = if buf.is_dark {
        [
            (fill_srgb[0] * 1.18 + 0.08).min(1.0),
            (fill_srgb[1] * 1.18 + 0.08).min(1.0),
            (fill_srgb[2] * 1.18 + 0.08).min(1.0),
        ]
    } else {
        [
            (fill_srgb[0] * 0.86).max(0.0),
            (fill_srgb[1] * 0.86).max(0.0),
            (fill_srgb[2] * 0.86).max(0.0),
        ]
    };
    let style = RectStyle {
        cx,
        cy,
        half_w,
        half_h,
        radius,
        stroke_px,
        shape_kind,
        is_hollow,
        fill_srgb,
        border_srgb,
        base_a: inst[7] * opacity,
        opacity,
    };

    if rot.abs() < 1e-5 && shape_kind < 0.5 {
        draw_axis_aligned_rect(buf, &style, (x0, x1, y0, y1));
        return;
    }

    for py in y0..=y1 {
        let dy = (py as f32 + 0.5) - cy;
        for px in x0..=x1 {
            let dx = (px as f32 + 0.5) - cx;
            let lx = dx * cos_r + dy * sin_r;
            let ly = -dx * sin_r + dy * cos_r;
            shade_rect_px(buf, (px, py), (lx, ly), &style);
        }
    }
}

#[expect(clippy::cast_precision_loss, reason = "rect pixel loop coords to f32")]
fn draw_axis_aligned_rect(
    buf: &mut CanvasBuf,
    style: &RectStyle,
    box_px: (usize, usize, usize, usize),
) {
    let (x0, x1, y0, y1) = box_px;
    let inset = style.radius.max(style.stroke_px) + 1.5;
    let has_interior = style.half_w > inset + 1.0 && style.half_h > inset + 1.0;
    let (in_left, in_right, in_top, in_bottom) = if has_interior {
        let left = non_neg_usize((style.cx - (style.half_w - inset)).ceil()).clamp(x0, x1 + 1);
        let right = non_neg_usize((style.cx + (style.half_w - inset)).floor()).min(x1);
        let top = non_neg_usize((style.cy - (style.half_h - inset)).ceil()).clamp(y0, y1 + 1);
        let bottom = non_neg_usize((style.cy + (style.half_h - inset)).floor()).min(y1);
        (left, right, top, bottom)
    } else {
        (1, 0, 1, 0)
    };

    for py in y0..=y1 {
        let dy = (py as f32 + 0.5) - style.cy;
        if py >= in_top && py <= in_bottom && in_left <= in_right {
            for px in x0..in_left {
                shade_rect_px(buf, (px, py), ((px as f32 + 0.5) - style.cx, dy), style);
            }
            if !style.is_hollow {
                fill_scanline_span(buf, (py, in_left, in_right), style.fill_srgb, style.base_a);
            }
            for px in (in_right + 1)..=x1 {
                shade_rect_px(buf, (px, py), ((px as f32 + 0.5) - style.cx, dy), style);
            }
        } else {
            for px in x0..=x1 {
                shade_rect_px(buf, (px, py), ((px as f32 + 0.5) - style.cx, dy), style);
            }
        }
    }
}

#[inline]
fn shade_rect_px(buf: &mut CanvasBuf, pt: (usize, usize), local: (f32, f32), s: &RectStyle) {
    let (px, py) = pt;
    let (lx, ly) = local;
    let d = sdf::sd_card_shape(s.shape_kind, (lx, ly), (s.half_w, s.half_h), s.radius);
    let fill_cov = 1.0 - smoothstep(-1.0, 1.0, d);
    if fill_cov <= 0.002 {
        return;
    }
    if s.stroke_px <= 0.0 {
        buf.blend_px(px, py, s.fill_srgb, s.base_a * fill_cov);
    } else {
        let border_cov = fill_cov * smoothstep(-s.stroke_px - 1.0, -s.stroke_px + 1.0, d);
        if s.is_hollow {
            buf.blend_px(px, py, s.fill_srgb, s.base_a * border_cov);
        } else {
            let out_a = (s.base_a * fill_cov).max(border_cov * 0.85 * s.opacity);
            let rgb = mix_rgb(s.fill_srgb, s.border_srgb, border_cov);
            buf.blend_px(px, py, rgb, out_a);
        }
    }
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "clamped 0..=256 fixed-point alpha"
)]
fn fill_scanline_span(
    buf: &mut CanvasBuf,
    span_px: (usize, usize, usize),
    srgb: [f32; 3],
    alpha: f32,
) {
    let (py, x0, x1) = span_px;
    if alpha <= 0.002 || py >= buf.h || x0 > x1 || x1 >= buf.w {
        return;
    }
    let start = py
        .saturating_mul(buf.w)
        .saturating_add(x0)
        .saturating_mul(4);
    let end = py
        .saturating_mul(buf.w)
        .saturating_add(x1)
        .saturating_add(1)
        .saturating_mul(4);
    let Some(span) = buf.rgba.get_mut(start..end) else {
        return;
    };
    let sr = clamped_u8(srgb[0] * 255.0 + 0.5);
    let sg = clamped_u8(srgb[1] * 255.0 + 0.5);
    let sb = clamped_u8(srgb[2] * 255.0 + 0.5);
    let a = alpha.clamp(0.0, 1.0);
    if a >= 0.998 {
        let px_bytes = [sr, sg, sb, 255];
        for dst in span.chunks_exact_mut(4) {
            dst.copy_from_slice(&px_bytes);
        }
        return;
    }
    let a_q = (a * 256.0 + 0.5).clamp(0.0, 256.0) as u32;
    let inv_q = 256_u32.saturating_sub(a_q);
    let pr = u32::from(sr) * a_q + 128;
    let pg = u32::from(sg) * a_q + 128;
    let pb = u32::from(sb) * a_q + 128;
    for dst in span.chunks_exact_mut(4) {
        if let [dr, dg, db, da] = dst {
            *dr = ((pr + u32::from(*dr) * inv_q) >> 8) as u8;
            *dg = ((pg + u32::from(*dg) * inv_q) >> 8) as u8;
            *db = ((pb + u32::from(*db) * inv_q) >> 8) as u8;
            *da = 255;
        }
    }
}
