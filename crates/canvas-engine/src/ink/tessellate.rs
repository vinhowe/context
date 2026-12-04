use super::{CachedInkSeg, InkLodTier, InkSlice, WorldSample, clamp_pressure, radius_for};
use canvas_math::{Camera, LinearRgb, Vec2};
use canvas_schema::InkStroke;

/// Pack delta-encoded ink points into 12-float (48-byte) aligned GPU quadratic Bezier capsules.
/// Each interior control point emits one exact C1-continuous quadratic Bezier `(prev_mid, ctrl, next_mid)`
/// evaluated analytically per pixel in WebGPU (`INK_WGSL`/`INK_ATLAS_WGSL`) and Metal (`InkShaders.metal`).
pub fn pack_ink_segments(stroke: InkSlice<'_>, camera: Camera, out: &mut Vec<f32>) {
    let Some(first) = stroke.points.first() else {
        return;
    };
    let apply_xf = |p: Vec2| match stroke.transform {
        Some(xf) => xf.transform_point(p),
        None => p,
    };
    let mut raw_pos = Vec2::new(
        stroke.origin.x + f64::from(first.dx),
        stroke.origin.y + f64::from(first.dy),
    );
    let mut smooth_p = clamp_pressure(first.pressure);
    let start = WorldSample {
        pos: apply_xf(raw_pos),
        radius: radius_for(stroke.base_width, smooth_p),
    };

    if stroke.points.len() == 1 {
        emit_linear(start, start, stroke.color, camera, out);
        return;
    }

    let mut samples = Vec::with_capacity(stroke.points.len());
    samples.push(start);
    for pt in stroke.points.iter().skip(1) {
        raw_pos = Vec2::new(raw_pos.x + f64::from(pt.dx), raw_pos.y + f64::from(pt.dy));
        smooth_p = smooth_p * 0.65 + clamp_pressure(pt.pressure) * 0.35;
        samples.push(WorldSample {
            pos: apply_xf(raw_pos),
            radius: radius_for(stroke.base_width, smooth_p),
        });
    }

    if samples.len() == 2 {
        if let [a, b] = samples.as_slice() {
            emit_linear(*a, *b, stroke.color, camera, out);
        }
        return;
    }

    let mut prev = start;
    let last_ctrl_idx = samples.len().saturating_sub(2);
    for i in 1..=last_ctrl_idx {
        let Some(&ctrl) = samples.get(i) else {
            continue;
        };
        let Some(&next) = samples.get(i.saturating_add(1)) else {
            continue;
        };
        let end = if i == last_ctrl_idx {
            next
        } else {
            midpoint(ctrl, next)
        };
        emit_quad((prev, ctrl, end), stroke.color, camera, out);
        prev = end;
    }
}

/// Build world-space cached quadratic Bezier capsule segments for `stroke` at zoom-adaptive `lod`.
#[must_use]
pub fn tessellate_world_segments(stroke: &InkStroke, lod: InkLodTier) -> Vec<CachedInkSeg> {
    let samples = collect_world_samples(stroke);
    if samples.is_empty() {
        return Vec::new();
    }
    let reduced = simplify_samples(&samples, lod.simplify_tol_world());
    let active = if reduced.is_empty() {
        &samples
    } else {
        &reduced
    };
    emit_world_samples(active, lod)
}

/// Project cached world-space quadratic Bezier segments into `out` with zero heap allocations.
#[expect(clippy::cast_possible_truncation, reason = "GPU ink buffer f32")]
pub fn emit_cached_ink_segments(
    segs: &[CachedInkSeg],
    color: LinearRgb,
    camera: Camera,
    out: &mut Vec<f32>,
) {
    let ox = camera.origin.x;
    let oy = camera.origin.y;
    out.reserve(segs.len().saturating_mul(12));
    for seg in segs {
        out.extend_from_slice(&[
            (seg.x0 - ox) as f32,
            (seg.y0 - oy) as f32,
            (seg.x1 - ox) as f32,
            (seg.y1 - oy) as f32,
            color.r,
            color.g,
            color.b,
            color.a,
            seg.r0,
            seg.r1,
            seg.cx as f32,
            seg.cy as f32,
        ]);
    }
}

fn midpoint(a: WorldSample, b: WorldSample) -> WorldSample {
    WorldSample {
        pos: Vec2::new((a.pos.x + b.pos.x) * 0.5, (a.pos.y + b.pos.y) * 0.5),
        radius: (a.radius + b.radius) * 0.5,
    }
}

#[expect(clippy::cast_possible_truncation, reason = "GPU ink buffer f32")]
fn emit_quad(
    pts: (WorldSample, WorldSample, WorldSample),
    c: LinearRgb,
    camera: Camera,
    out: &mut Vec<f32>,
) {
    let (a, ctrl, b) = pts;
    let p0 = camera.world_to_camera_f32(a.pos);
    let p1 = camera.world_to_camera_f32(b.pos);
    let mid_x = (a.pos.x + b.pos.x) * 0.5;
    let mid_y = (a.pos.y + b.pos.y) * 0.5;
    out.extend_from_slice(&[
        p0.x,
        p0.y,
        p1.x,
        p1.y,
        c.r,
        c.g,
        c.b,
        c.a,
        a.radius,
        b.radius,
        (ctrl.pos.x - mid_x) as f32,
        (ctrl.pos.y - mid_y) as f32,
    ]);
}

fn emit_linear(a: WorldSample, b: WorldSample, c: LinearRgb, camera: Camera, out: &mut Vec<f32>) {
    let p0 = camera.world_to_camera_f32(a.pos);
    let p1 = camera.world_to_camera_f32(b.pos);
    out.extend_from_slice(&[
        p0.x, p0.y, p1.x, p1.y, c.r, c.g, c.b, c.a, a.radius, b.radius, 0.0, 0.0,
    ]);
}

fn collect_world_samples(stroke: &InkStroke) -> Vec<WorldSample> {
    let Some(first) = stroke.points.first() else {
        return Vec::new();
    };
    let mut raw_pos = Vec2::new(
        stroke.origin.x + f64::from(first.dx),
        stroke.origin.y + f64::from(first.dy),
    );
    let mut smooth_p = clamp_pressure(first.pressure);
    let mut samples = Vec::with_capacity(stroke.points.len());
    samples.push(WorldSample {
        pos: raw_pos,
        radius: radius_for(stroke.base_width, smooth_p),
    });
    for pt in stroke.points.iter().skip(1) {
        raw_pos = Vec2::new(raw_pos.x + f64::from(pt.dx), raw_pos.y + f64::from(pt.dy));
        smooth_p = smooth_p * 0.65 + clamp_pressure(pt.pressure) * 0.35;
        samples.push(WorldSample {
            pos: raw_pos,
            radius: radius_for(stroke.base_width, smooth_p),
        });
    }
    samples
}

fn simplify_samples(samples: &[WorldSample], tol: f64) -> Vec<WorldSample> {
    if tol <= 0.0 || samples.len() <= 2 {
        return Vec::new();
    }
    let tol_sq = tol * tol;
    let mut keep = vec![false; samples.len()];
    if let Some(slot) = keep.first_mut() {
        *slot = true;
    }
    if let Some(slot) = keep.last_mut() {
        *slot = true;
    }
    let mut stack = vec![(0_usize, samples.len().saturating_sub(1))];
    while let Some((lo, hi)) = stack.pop() {
        if hi <= lo.saturating_add(1) {
            continue;
        }
        if let Some(split) = furthest_point_exceeding(samples, lo, hi, tol_sq) {
            if let Some(slot) = keep.get_mut(split) {
                *slot = true;
            }
            stack.push((lo, split));
            stack.push((split, hi));
        }
    }
    samples
        .iter()
        .zip(keep.iter())
        .filter_map(|(&s, &k)| k.then_some(s))
        .collect()
}

fn furthest_point_exceeding(
    samples: &[WorldSample],
    lo: usize,
    hi: usize,
    tol_sq: f64,
) -> Option<usize> {
    let a = samples.get(lo)?.pos;
    let b = samples.get(hi)?.pos;
    let ab = b - a;
    let ab_len_sq = ab.x * ab.x + ab.y * ab.y;
    let mut best_idx = None;
    let mut best_sq = tol_sq;
    let mid_slice = samples.get(lo.saturating_add(1)..hi)?;
    for (offset, sample) in mid_slice.iter().enumerate() {
        let d_sq = point_segment_dist_sq(sample.pos, a, ab, ab_len_sq);
        if d_sq > best_sq {
            best_sq = d_sq;
            best_idx = Some(lo.saturating_add(1).saturating_add(offset));
        }
    }
    best_idx
}

fn point_segment_dist_sq(p: Vec2, a: Vec2, ab: Vec2, ab_len_sq: f64) -> f64 {
    let ap = p - a;
    if ab_len_sq <= 1e-12 {
        return ap.x * ap.x + ap.y * ap.y;
    }
    let t = ((ap.x * ab.x + ap.y * ab.y) / ab_len_sq).clamp(0.0, 1.0);
    let dx = ap.x - ab.x * t;
    let dy = ap.y - ab.y * t;
    dx * dx + dy * dy
}

fn emit_world_samples(samples: &[WorldSample], lod: InkLodTier) -> Vec<CachedInkSeg> {
    let Some(&first) = samples.first() else {
        return Vec::new();
    };
    if samples.len() == 1 {
        return vec![world_linear_seg(first, first)];
    }
    if samples.len() == 2 {
        return match samples {
            [a, b] => vec![world_linear_seg(*a, *b)],
            _ => Vec::new(),
        };
    }
    let mut out = Vec::with_capacity(samples.len());
    if !lod.use_curves() {
        for win in samples.windows(2) {
            if let [a, b] = *win {
                out.push(world_linear_seg(a, b));
            }
        }
        return out;
    }
    let mut prev = first;
    let last_ctrl_idx = samples.len().saturating_sub(2);
    for i in 1..=last_ctrl_idx {
        let Some(&ctrl) = samples.get(i) else {
            continue;
        };
        let Some(&next) = samples.get(i.saturating_add(1)) else {
            continue;
        };
        let end = if i == last_ctrl_idx {
            next
        } else {
            midpoint(ctrl, next)
        };
        out.push(world_quad_seg(prev, ctrl, end));
        prev = end;
    }
    out
}

fn world_quad_seg(a: WorldSample, ctrl: WorldSample, b: WorldSample) -> CachedInkSeg {
    let mid_x = (a.pos.x + b.pos.x) * 0.5;
    let mid_y = (a.pos.y + b.pos.y) * 0.5;
    CachedInkSeg {
        x0: a.pos.x,
        y0: a.pos.y,
        x1: b.pos.x,
        y1: b.pos.y,
        cx: ctrl.pos.x - mid_x,
        cy: ctrl.pos.y - mid_y,
        r0: a.radius,
        r1: b.radius,
    }
}

const fn world_linear_seg(a: WorldSample, b: WorldSample) -> CachedInkSeg {
    CachedInkSeg {
        x0: a.pos.x,
        y0: a.pos.y,
        x1: b.pos.x,
        y1: b.pos.y,
        cx: 0.0,
        cy: 0.0,
        r0: a.radius,
        r1: b.radius,
    }
}
