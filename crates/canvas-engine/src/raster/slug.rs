//! CPU Slug quadratic Bézier glyph rasterizer (`DRAW_OP_GLYPH = 2`) shared by `raster`.

use super::{CanvasBuf, clamp_pixel_box, linear_to_srgb, non_neg_usize};
use crate::frame::{GLYPH_FLOATS_PER_INSTANCE, GpuFrame, SLUG_FLOATS_PER_CURVE};

pub(super) fn draw_glyph_batch(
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

#[expect(clippy::cast_precision_loss, reason = "pixel loop coords to f32")]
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
    let ox = (inst[0] + buf.anchor_offset_rel[0]) * zoom;
    let oy = (inst[1] + buf.anchor_offset_rel[1]) * zoom;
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
            let h_idx = non_neg_usize((ny * (h_bands as f32)).floor()).min(h_bands as usize - 1);
            let v_idx = non_neg_usize((nx * (v_bands as f32)).floor()).min(v_bands as usize - 1);
            let (xcov, xwgt) = eval_slug_band(
                [em_x, em_y],
                ppe_x,
                band_offset + h_idx * 2,
                true,
                (curves, bands),
            );
            let (ycov, ywgt) = eval_slug_band(
                [em_x, em_y],
                ppe_y,
                band_offset + (h_bands as usize + v_idx) * 2,
                false,
                (curves, bands),
            );
            let weighted = (xcov * xwgt + ycov * ywgt).abs() / (xwgt + ywgt).max(1.0 / 65536.0);
            let cov = weighted.max(xcov.abs().min(ycov.abs())).clamp(0.0, 1.0);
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
) -> (f32, f32) {
    let (curves, bands) = geom;
    let (Some(&list_off), Some(&count)) = (bands.get(hdr_idx), bands.get(hdr_idx + 1)) else {
        return (0.0, 0.0);
    };
    let (mut cov, mut wgt) = (0.0_f32, 0.0_f32);
    let sign = if horizontal { 1.0_f32 } else { -1.0_f32 };
    let start = list_off as usize;
    let Some(indices) = bands.get(start..start.saturating_add(count as usize)) else {
        return (0.0, 0.0);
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
        let (ao, bo) = (o0 - 2.0 * o1 + o2, o0 - o1);
        let (ap, bp) = (p0 - 2.0 * p1 + p2, p0 - p1);
        let (t1, t2) = solve_quad_roots(ao, bo, o0);
        if (code & 1) != 0 {
            let r = ((ap * t1 - 2.0 * bp) * t1 + p0) * ppe;
            cov -= sign * (r + 0.5).clamp(0.0, 1.0);
            wgt = wgt.max((1.0 - r.abs() * 2.0).clamp(0.0, 1.0));
        }
        if (code & 2) != 0 {
            let r = ((ap * t2 - 2.0 * bp) * t2 + p0) * ppe;
            cov += sign * (r + 0.5).clamp(0.0, 1.0);
            wgt = wgt.max((1.0 - r.abs() * 2.0).clamp(0.0, 1.0));
        }
    }
    (cov, wgt)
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
