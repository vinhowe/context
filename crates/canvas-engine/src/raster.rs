//! Slice 6B headless CPU rasterizer consuming `GpuFrame` directly (`DRAW_OP_RECT`, `DRAW_OP_INK`,
//! `DRAW_OP_GLYPH` Slug quadratic Bézier winding shader, `DRAW_OP_IMAGE`) -> PNG bytes.
//! Zero GPU driver or Chromium dependency; 100% deterministic panic-free Rust.

use crate::frame::{
    DRAW_OP_FLOATS, DRAW_OP_GLYPH, DRAW_OP_IMAGE, DRAW_OP_INK, DRAW_OP_RECT,
    GLYPH_FLOATS_PER_INSTANCE, GpuFrame, IMAGE_FLOATS_PER_QUAD, INK_FLOATS_PER_SEGMENT,
    RECT_FLOATS_PER_INSTANCE, SLUG_FLOATS_PER_CURVE,
};
use crate::png_encode::encode_rgba_png;
use canvas_math::{Camera, Rect, Vec2};
use canvas_sync::BoardDoc;

pub const MAX_RENDER_WIDTH: u32 = 1920;
pub const MAX_RENDER_HEIGHT: u32 = 1440;

/// Options for headless `render_frame_to_png`.
#[derive(Debug, Clone, Copy)]
pub struct RenderOptions {
    pub width: u32,
    pub height: u32,
    pub is_dark: bool,
    pub show_grid: bool,
}

struct CanvasBuf {
    w: usize,
    h: usize,
    zoom: f32,
    is_dark: bool,
    rgba: Vec<u8>,
}

impl CanvasBuf {
    fn new(w: u32, h: u32, zoom: f32, is_dark: bool) -> Self {
        let uw = w as usize;
        let uh = h as usize;
        let bg = oklch_gray_u8(if is_dark { 0.165 } else { 0.985 });
        let mut rgba = vec![0_u8; uw.saturating_mul(uh).saturating_mul(4)];
        for px in rgba.chunks_exact_mut(4) {
            if let [r, g, b, a] = px {
                *r = bg;
                *g = bg;
                *b = bg;
                *a = 255;
            }
        }
        Self {
            w: uw,
            h: uh,
            zoom,
            is_dark,
            rgba,
        }
    }

    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    fn blend_px(&mut self, x: usize, y: usize, srgb: [f32; 3], alpha: f32) {
        if alpha <= 0.002 || x >= self.w || y >= self.h {
            return;
        }
        let idx = y.saturating_mul(self.w).saturating_add(x).saturating_mul(4);
        let Some(dst) = self.rgba.get_mut(idx..idx.saturating_add(4)) else {
            return;
        };
        let a = alpha.clamp(0.0, 1.0);
        let inv = 1.0 - a;
        if let [dr, dg, db, da] = dst {
            let sr = srgb[0].clamp(0.0, 1.0) * 255.0;
            let sg = srgb[1].clamp(0.0, 1.0) * 255.0;
            let sb = srgb[2].clamp(0.0, 1.0) * 255.0;
            *dr = (sr * a + f32::from(*dr) * inv + 0.5).clamp(0.0, 255.0) as u8;
            *dg = (sg * a + f32::from(*dg) * inv + 0.5).clamp(0.0, 255.0) as u8;
            *db = (sb * a + f32::from(*db) * inv + 0.5).clamp(0.0, 255.0) as u8;
            *da = 255;
        }
    }
}

/// Rasterize a prepared `GpuFrame` into a standard compressed RGBA8 PNG byte buffer.
#[must_use]
pub fn render_frame_to_png(frame: &GpuFrame<'_>, camera: Camera, opts: RenderOptions) -> Vec<u8> {
    let w = opts.width.clamp(1, MAX_RENDER_WIDTH);
    let h = opts.height.clamp(1, MAX_RENDER_HEIGHT);
    let zoom = frame.zoom.max(1e-4);
    let mut buf = CanvasBuf::new(w, h, zoom, opts.is_dark);

    if opts.show_grid {
        draw_dot_grid(&mut buf, camera);
    }

    for op in frame.draw_ops.chunks_exact(DRAW_OP_FLOATS) {
        let Some(&[kind, start_f, count_f, opacity, ..]) = op.first_chunk::<8>() else {
            continue;
        };
        if opacity <= 0.002 || count_f <= 0.0 || start_f < 0.0 {
            continue;
        }
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let start = start_f as usize;
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let count = count_f as usize;
        if (kind - DRAW_OP_RECT).abs() < 0.5 {
            draw_rect_batch(&mut buf, frame.rect_floats, start, count, opacity);
        } else if (kind - DRAW_OP_INK).abs() < 0.5 {
            draw_ink_batch(&mut buf, frame.ink_floats, start, count, opacity);
        } else if (kind - DRAW_OP_GLYPH).abs() < 0.5 {
            draw_glyph_batch(&mut buf, frame, start, count, opacity);
        } else if (kind - DRAW_OP_IMAGE).abs() < 0.5 {
            draw_image_batch(&mut buf, frame.image_quad_floats, start, count, opacity);
        }
    }

    encode_rgba_png(w, h, &buf.rgba)
}

#[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
fn draw_dot_grid(buf: &mut CanvasBuf, camera: Camera) {
    let zoom = f64::from(buf.zoom);
    let log_step = (24.0 / zoom).max(1e-4).log2();
    let base_pow = (log_step / 2.0).floor() * 2.0;
    let coarse = (2.0_f64).powf(base_pow) * 16.0;
    let spacing_px = coarse * zoom;
    if spacing_px < 8.0 || !spacing_px.is_finite() {
        return;
    }
    let dot_val = f32::from(oklch_gray_u8(if buf.is_dark { 0.47 } else { 0.68 })) / 255.0;
    let dot_rgb = [dot_val, dot_val, dot_val];
    let x_start = (camera.origin.x / coarse).floor() * coarse;
    let y_start = (camera.origin.y / coarse).floor() * coarse;
    let x_end = camera.origin.x + (buf.w as f64) / zoom + coarse;
    let y_end = camera.origin.y + (buf.h as f64) / zoom + coarse;

    let mut wy = y_start;
    let mut rows = 0_u32;
    while wy <= y_end && rows < 512 {
        let sy = ((wy - camera.origin.y) * zoom).round() as isize;
        if let Ok(uy) = usize::try_from(sy)
            && uy < buf.h
        {
            let mut wx = x_start;
            let mut cols = 0_u32;
            while wx <= x_end && cols < 512 {
                let sx = ((wx - camera.origin.x) * zoom).round() as isize;
                if let Ok(ux) = usize::try_from(sx)
                    && ux < buf.w
                {
                    stamp_dot(buf, ux, uy, dot_rgb);
                }
                wx += coarse;
                cols += 1;
            }
        }
        wy += coarse;
        rows += 1;
    }
}

fn stamp_dot(buf: &mut CanvasBuf, cx: usize, cy: usize, rgb: [f32; 3]) {
    buf.blend_px(cx, cy, rgb, 0.72);
    if cx > 0 {
        buf.blend_px(cx - 1, cy, rgb, 0.25);
    }
    buf.blend_px(cx + 1, cy, rgb, 0.25);
    if cy > 0 {
        buf.blend_px(cx, cy - 1, rgb, 0.25);
    }
    buf.blend_px(cx, cy + 1, rgb, 0.25);
}

fn draw_rect_batch(buf: &mut CanvasBuf, floats: &[f32], start: usize, count: usize, opacity: f32) {
    let lo = start.saturating_mul(RECT_FLOATS_PER_INSTANCE);
    let hi = start
        .saturating_add(count)
        .saturating_mul(RECT_FLOATS_PER_INSTANCE);
    let Some(slice) = floats.get(lo..hi) else {
        return;
    };
    for raw in slice.chunks_exact(RECT_FLOATS_PER_INSTANCE) {
        if let Some(inst) = raw.first_chunk::<12>() {
            draw_one_rect(buf, *inst, opacity);
        }
    }
}

#[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
fn draw_one_rect(buf: &mut CanvasBuf, inst: [f32; 12], opacity: f32) {
    let zoom = buf.zoom;
    let half_w = inst[2] * zoom * 0.5;
    let half_h = inst[3] * zoom * 0.5;
    if half_w <= 0.1 || half_h <= 0.1 {
        return;
    }
    let cx = (inst[0] + inst[2] * 0.5) * zoom;
    let cy = (inst[1] + inst[3] * 0.5) * zoom;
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
    let is_hollow = stroke_raw > 0.0 && inst[11] >= 0.5;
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
    let base_a = inst[7] * opacity;

    for py in y0..=y1 {
        let dy = (py as f32 + 0.5) - cy;
        for px in x0..=x1 {
            let dx = (px as f32 + 0.5) - cx;
            let lx = dx * cos_r + dy * sin_r;
            let ly = -dx * sin_r + dy * cos_r;
            let d = sd_round_box(lx, ly, half_w, half_h, radius);
            let fill_cov = 1.0 - smoothstep(-1.0, 1.0, d);
            if fill_cov <= 0.002 {
                continue;
            }
            if stroke_px <= 0.0 {
                buf.blend_px(px, py, fill_srgb, base_a * fill_cov);
            } else {
                let border_cov = fill_cov * smoothstep(-stroke_px - 1.0, -stroke_px + 1.0, d);
                if is_hollow {
                    buf.blend_px(px, py, fill_srgb, base_a * border_cov);
                } else {
                    let out_a = (base_a * fill_cov).max(border_cov * 0.85 * opacity);
                    let rgb = mix_rgb(fill_srgb, border_srgb, border_cov);
                    buf.blend_px(px, py, rgb, out_a);
                }
            }
        }
    }
}

fn draw_ink_batch(buf: &mut CanvasBuf, floats: &[f32], start: usize, count: usize, opacity: f32) {
    let lo = start.saturating_mul(INK_FLOATS_PER_SEGMENT);
    let hi = start
        .saturating_add(count)
        .saturating_mul(INK_FLOATS_PER_SEGMENT);
    let Some(slice) = floats.get(lo..hi) else {
        return;
    };
    for raw in slice.chunks_exact(INK_FLOATS_PER_SEGMENT) {
        if let Some(seg) = raw.first_chunk::<12>() {
            draw_one_ink_seg(buf, *seg, opacity);
        }
    }
}

#[allow(clippy::cast_precision_loss)]
fn draw_one_ink_seg(buf: &mut CanvasBuf, seg: [f32; 12], opacity: f32) {
    let zoom = buf.zoom;
    let ax = seg[0] * zoom;
    let ay = seg[1] * zoom;
    let bx = seg[2] * zoom;
    let by = seg[3] * zoom;
    let r0 = (seg[8] * zoom).max(0.6);
    let r1 = (seg[9] * zoom).max(0.6);
    let margin = r0.max(r1) + 1.5;
    let Some((x0, x1, y0, y1)) = clamp_pixel_box(
        buf,
        ax.min(bx) - margin,
        ax.max(bx) + margin,
        ay.min(by) - margin,
        ay.max(by) + margin,
    ) else {
        return;
    };
    let srgb = linear_to_srgb([seg[4], seg[5], seg[6]]);
    let base_a = seg[7] * opacity;
    let span_x = bx - ax;
    let span_y = by - ay;
    let denom = (span_x * span_x + span_y * span_y).max(1e-4);

    for py in y0..=y1 {
        let rel_y = (py as f32 + 0.5) - ay;
        for px in x0..=x1 {
            let rel_x = (px as f32 + 0.5) - ax;
            let t = ((rel_x * span_x + rel_y * span_y) / denom).clamp(0.0, 1.0);
            let dx = rel_x - span_x * t;
            let dy = rel_y - span_y * t;
            let dist = (dx * dx + dy * dy).sqrt();
            let r = r0 + (r1 - r0) * t;
            let cov = 1.0 - smoothstep(r - 0.85, r + 0.85, dist);
            if cov > 0.002 {
                buf.blend_px(px, py, srgb, cov * base_a);
            }
        }
    }
}

fn draw_glyph_batch(
    buf: &mut CanvasBuf,
    frame: &GpuFrame<'_>,
    start: usize,
    count: usize,
    opacity: f32,
) {
    let lo = start.saturating_mul(GLYPH_FLOATS_PER_INSTANCE);
    let hi = start
        .saturating_add(count)
        .saturating_mul(GLYPH_FLOATS_PER_INSTANCE);
    let Some(slice) = frame.glyph_floats.get(lo..hi) else {
        return;
    };
    for raw in slice.chunks_exact(GLYPH_FLOATS_PER_INSTANCE) {
        if let Some(inst) = raw.first_chunk::<16>() {
            draw_one_slug_glyph(buf, *inst, frame.slug_curves, frame.slug_bands, opacity);
        }
    }
}

fn slug_glyph_pixel_box(
    buf: &CanvasBuf,
    origin: [f32; 2],
    mat: [f32; 4],
    em_min: [f32; 2],
    em_max: [f32; 2],
) -> Option<(usize, usize, usize, usize)> {
    let [ox, oy] = origin;
    let [a00, a01, a10, a11] = mat;
    let corners = [
        [
            ox + a00 * em_min[0] + a01 * em_min[1],
            oy + a10 * em_min[0] + a11 * em_min[1],
        ],
        [
            ox + a00 * em_max[0] + a01 * em_min[1],
            oy + a10 * em_max[0] + a11 * em_min[1],
        ],
        [
            ox + a00 * em_min[0] + a01 * em_max[1],
            oy + a10 * em_min[0] + a11 * em_max[1],
        ],
        [
            ox + a00 * em_max[0] + a01 * em_max[1],
            oy + a10 * em_max[0] + a11 * em_max[1],
        ],
    ];
    let min_x = corners.iter().fold(f32::INFINITY, |m, c| m.min(c[0])) - 1.5;
    let max_x = corners.iter().fold(f32::NEG_INFINITY, |m, c| m.max(c[0])) + 1.5;
    let min_y = corners.iter().fold(f32::INFINITY, |m, c| m.min(c[1])) - 1.5;
    let max_y = corners.iter().fold(f32::NEG_INFINITY, |m, c| m.max(c[1])) + 1.5;
    clamp_pixel_box(buf, min_x, max_x, min_y, max_y)
}

#[allow(clippy::cast_precision_loss)]
fn draw_one_slug_glyph(
    buf: &mut CanvasBuf,
    inst: [f32; 16],
    curves: &[f32],
    bands: &[u32],
    opacity: f32,
) {
    let band_meta = inst[15].to_bits();
    let h_bands = band_meta & 0xff;
    let v_bands = (band_meta >> 8) & 0xff;
    if h_bands == 0 || v_bands == 0 {
        return;
    }
    let zoom = buf.zoom;
    let a00 = inst[2] * zoom;
    let a01 = inst[3] * zoom;
    let a10 = inst[4] * zoom;
    let a11 = inst[5] * zoom;
    let det = a00 * a11 - a01 * a10;
    if det.abs() < 1e-10 {
        return;
    }
    let em_min = [inst[10], inst[11]];
    let em_max = [inst[12], inst[13]];
    if em_max[0] <= em_min[0] || em_max[1] <= em_min[1] {
        return;
    }
    let ox = inst[0] * zoom;
    let oy = inst[1] * zoom;
    let Some((x0, x1, y0, y1)) =
        slug_glyph_pixel_box(buf, [ox, oy], [a00, a01, a10, a11], em_min, em_max)
    else {
        return;
    };

    let inv_det = 1.0 / det;
    let ppe_x = det.abs() / (a11 * a11 + a01 * a01).sqrt().max(1e-10);
    let ppe_y = det.abs() / (a10 * a10 + a00 * a00).sqrt().max(1e-10);
    let band_offset = (inst[14].to_bits() & 0x007f_ffff) as usize;
    let srgb = linear_to_srgb([inst[6], inst[7], inst[8]]);
    let base_a = inst[9] * opacity;
    let em_ext_x = (em_max[0] - em_min[0]).max(1e-6);
    let em_ext_y = (em_max[1] - em_min[1]).max(1e-6);

    for py in y0..=y1 {
        let sy = (py as f32 + 0.5) - oy;
        for px in x0..=x1 {
            let sx = (px as f32 + 0.5) - ox;
            let em_x = (a11 * sx - a01 * sy) * inv_det;
            let em_y = (-a10 * sx + a00 * sy) * inv_det;
            let nx = ((em_x - em_min[0]) / em_ext_x).clamp(0.0, 0.999_999);
            let ny = ((em_y - em_min[1]) / em_ext_y).clamp(0.0, 0.999_999);
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let h_idx = ((ny * (h_bands as f32)).floor() as usize).min(h_bands as usize - 1);
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let v_idx = ((nx * (v_bands as f32)).floor() as usize).min(v_bands as usize - 1);
            let xcov = eval_slug_band(
                [em_x, em_y],
                ppe_x,
                band_offset + h_idx * 2,
                true,
                (curves, bands),
            );
            let ycov = eval_slug_band(
                [em_x, em_y],
                ppe_y,
                band_offset + (h_bands as usize + v_idx) * 2,
                false,
                (curves, bands),
            );
            let cx = xcov.abs().clamp(0.0, 1.0);
            let cy = ycov.abs().clamp(0.0, 1.0);
            let cov = ((cx + cy) * 0.5).max(cx.min(cy)).clamp(0.0, 1.0);
            if cov > 0.002 {
                buf.blend_px(px, py, srgb, cov * base_a);
            }
        }
    }
}

fn eval_slug_band(
    em: [f32; 2],
    ppe: f32,
    hdr_idx: usize,
    horizontal: bool,
    geom: (&[f32], &[u32]),
) -> f32 {
    let (curves, bands) = geom;
    let (Some(&list_off), Some(&count)) = (bands.get(hdr_idx), bands.get(hdr_idx + 1)) else {
        return 0.0;
    };
    let mut cov = 0.0_f32;
    let start = list_off as usize;
    let end = start.saturating_add(count as usize);
    let Some(indices) = bands.get(start..end) else {
        return 0.0;
    };
    for &c_idx in indices {
        let base = (c_idx as usize).saturating_mul(SLUG_FLOATS_PER_CURVE);
        let Some(c) = curves
            .get(base..base.saturating_add(6))
            .and_then(|s| s.first_chunk::<6>())
        else {
            continue;
        };
        let q0 = [c[0] - em[0], c[1] - em[1]];
        let q1 = [c[2] - em[0], c[3] - em[1]];
        let q2 = [c[4] - em[0], c[5] - em[1]];
        let (p0, p1, p2, o0, o1, o2) = if horizontal {
            (q0[0], q1[0], q2[0], q0[1], q1[1], q2[1])
        } else {
            (q0[1], q1[1], q2[1], q0[0], q1[0], q2[0])
        };
        if p0.max(p1).max(p2) * ppe < -0.5 {
            break;
        }
        let code = calc_root_code(o0, o1, o2);
        if code == 0 {
            continue;
        }
        let ao = o0 - 2.0 * o1 + o2;
        let bo = o0 - o1;
        let ap = p0 - 2.0 * p1 + p2;
        let bp = p0 - p1;
        let (t1, t2) = solve_quad_roots(ao, bo, o0);
        if (code & 1) != 0 {
            let r = (ap * t1 - 2.0 * bp) * t1 + p0;
            cov -= (r * ppe + 0.5).clamp(0.0, 1.0);
        }
        if (code & 2) != 0 {
            let r = (ap * t2 - 2.0 * bp) * t2 + p0;
            cov += (r * ppe + 0.5).clamp(0.0, 1.0);
        }
    }
    cov
}

fn calc_root_code(y0: f32, y1: f32, y2: f32) -> u32 {
    let shift = u32::from(y0 > 0.0) * 2 + u32::from(y1 > 0.0) * 4 + u32::from(y2 > 0.0) * 8;
    (0x2E74_u32 >> shift) & 0x3
}

fn solve_quad_roots(qa: f32, qb: f32, qc: f32) -> (f32, f32) {
    if qa.abs() < 1e-5 {
        if qb.abs() > 1e-8 {
            let lin = qc / (2.0 * qb);
            return (lin, lin);
        }
        if qa.abs() <= 1e-12 {
            return (0.0, 0.0);
        }
    }
    let disc = qb * qb - qa * qc;
    if disc < 0.0 {
        let tan = if qa.abs() > 1e-12 { qb / qa } else { 0.0 };
        return (tan, tan);
    }
    let root_disc = disc.sqrt();
    if qb >= 0.0 {
        let sum = qb + root_disc;
        if sum == 0.0 {
            return (0.0, 0.0);
        }
        (qc / sum, sum / qa)
    } else {
        let diff = qb - root_disc;
        (diff / qa, qc / diff)
    }
}

fn draw_image_batch(buf: &mut CanvasBuf, floats: &[f32], start: usize, count: usize, opacity: f32) {
    let lo = start.saturating_mul(IMAGE_FLOATS_PER_QUAD);
    let hi = start
        .saturating_add(count)
        .saturating_mul(IMAGE_FLOATS_PER_QUAD);
    let Some(slice) = floats.get(lo..hi) else {
        return;
    };
    let fill = if buf.is_dark { 0.06_f32 } else { 0.88_f32 };
    for raw in slice.chunks_exact(IMAGE_FLOATS_PER_QUAD) {
        if let Some(q) = raw.first_chunk::<16>() {
            let rect_proxy = [
                q[0], q[1], q[2], q[3], fill, fill, fill, q[9], q[10], q[8], 1.25, 0.0,
            ];
            draw_one_rect(buf, rect_proxy, opacity);
        }
    }
}

#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss
)]
fn clamp_pixel_box(
    buf: &CanvasBuf,
    min_x: f32,
    max_x: f32,
    min_y: f32,
    max_y: f32,
) -> Option<(usize, usize, usize, usize)> {
    if !(min_x.is_finite() && max_x.is_finite() && min_y.is_finite() && max_y.is_finite()) {
        return None;
    }
    let max_w = (buf.w.saturating_sub(1)) as f32;
    let max_h = (buf.h.saturating_sub(1)) as f32;
    if max_x < 0.0 || max_y < 0.0 || min_x > max_w || min_y > max_h {
        return None;
    }
    let x0 = min_x.floor().clamp(0.0, max_w) as usize;
    let x1 = max_x.ceil().clamp(0.0, max_w) as usize;
    let y0 = min_y.floor().clamp(0.0, max_h) as usize;
    let y1 = max_y.ceil().clamp(0.0, max_h) as usize;
    (x0 <= x1 && y0 <= y1).then_some((x0, x1, y0, y1))
}

fn sd_round_box(px: f32, py: f32, bx: f32, by: f32, r: f32) -> f32 {
    let qx = px.abs() - bx + r;
    let qy = py.abs() - by + r;
    let mx = qx.max(0.0);
    let my = qy.max(0.0);
    (mx * mx + my * my).sqrt() + qx.max(qy).min(0.0) - r
}

fn smoothstep(e0: f32, e1: f32, x: f32) -> f32 {
    let t = ((x - e0) / (e1 - e0).max(1e-6)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn linear_to_srgb(rgb: [f32; 3]) -> [f32; 3] {
    [
        linear_ch_to_srgb(rgb[0]),
        linear_ch_to_srgb(rgb[1]),
        linear_ch_to_srgb(rgb[2]),
    ]
}

fn linear_ch_to_srgb(v: f32) -> f32 {
    let c = v.clamp(0.0, 1.0);
    if c <= 0.003_130_8 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

fn mix_rgb(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    let u = t.clamp(0.0, 1.0);
    [
        a[0] + (b[0] - a[0]) * u,
        a[1] + (b[1] - a[1]) * u,
        a[2] + (b[2] - a[2]) * u,
    ]
}

#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn oklch_gray_u8(l: f32) -> u8 {
    let lin = l * l * l;
    (linear_ch_to_srgb(lin) * 255.0 + 0.5).clamp(0.0, 255.0) as u8
}

/// Compute a camera framing all nodes in `doc` inside `viewport` with comfortable padding.
#[must_use]
pub fn compute_fit_camera(doc: &BoardDoc, viewport: Vec2) -> Camera {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for node in doc.nodes.values() {
        if !node.has_valid_geometry() {
            continue;
        }
        min_x = min_x.min(node.bounds.x);
        min_y = min_y.min(node.bounds.y);
        max_x = max_x.max(node.bounds.x + node.bounds.width.max(0.0));
        max_y = max_y.max(node.bounds.y + node.bounds.height.max(0.0));
    }
    if !(min_x.is_finite() && min_y.is_finite() && max_x.is_finite() && max_y.is_finite()) {
        return Camera::default();
    }
    let content = Rect::new(
        min_x,
        min_y,
        (max_x - min_x).max(1.0),
        (max_y - min_y).max(1.0),
    );
    let vw = viewport.x.max(64.0);
    let vh = viewport.y.max(64.0);
    let pad = 64.0;
    let cw = content.width.max(1.0);
    let ch = content.height.max(1.0);
    let zx = (vw - pad * 2.0).max(32.0) / cw;
    let zy = (vh - pad * 2.0).max(32.0) / ch;
    let zoom = zx.min(zy).clamp(0.08, 1.5);
    let view_w = vw / zoom;
    let view_h = vh / zoom;
    let cx = content.x + cw * 0.5;
    let cy = content.y + ch * 0.5;
    Camera {
        origin: Vec2::new(cx - view_w * 0.5, cy - view_h * 0.5),
        zoom,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::CanvasEngine;
    use canvas_schema::{BoardId, InputEvent, StylusSample};

    #[test]
    fn headless_raster_renders_cards_ink_and_slug_glyphs_to_valid_png() {
        let mut eng = CanvasEngine::new(BoardId("b-raster".to_owned()));
        let font_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../assets/fonts/dm-sans-latin-wght-normal.ttf");
        if let Ok(bytes) = std::fs::read(&font_path) {
            let _ = eng.register_font("dm-sans-latin-wght-normal.ttf".to_owned(), bytes);
        }
        let _ = eng.create_card(
            Rect::new(40.0, 40.0, 280.0, 140.0),
            "# Architecture\nRender viewport test",
        );
        eng.set_tool_mode(crate::ToolMode::Ink);
        eng.handle_input(&InputEvent::PointerDown(StylusSample {
            screen: Vec2::new(60.0, 240.0),
            pressure: 0.7,
            tilt_x: 0.0,
            tilt_y: 0.0,
            timestamp_ms: 10,
            is_predicted: false,
        }));
        eng.handle_input(&InputEvent::PointerMove(vec![StylusSample {
            screen: Vec2::new(260.0, 290.0),
            pressure: 0.8,
            tilt_x: 0.0,
            tilt_y: 0.0,
            timestamp_ms: 20,
            is_predicted: false,
        }]));
        eng.handle_input(&InputEvent::PointerUp(StylusSample {
            screen: Vec2::new(260.0, 290.0),
            pressure: 0.8,
            tilt_x: 0.0,
            tilt_y: 0.0,
            timestamp_ms: 30,
            is_predicted: false,
        }));

        let vp = Vec2::new(400.0, 360.0);
        eng.camera = compute_fit_camera(eng.doc(), vp);
        let cam = eng.camera;
        let frame = eng.prepare_frame(vp);
        let png = render_frame_to_png(
            &frame,
            cam,
            RenderOptions {
                width: 400,
                height: 360,
                is_dark: false,
                show_grid: true,
            },
        );
        assert!(png.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]));
        assert_eq!(&png[12..16], b"IHDR");
        assert_eq!(
            u32::from_be_bytes([png[16], png[17], png[18], png[19]]),
            400
        );
        assert_eq!(
            u32::from_be_bytes([png[20], png[21], png[22], png[23]]),
            360
        );
        assert!(
            png.len() > 512 && png.len() < 120_000,
            "png len={}",
            png.len()
        );
    }
}
