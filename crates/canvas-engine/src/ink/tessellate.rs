use super::{CachedInkSeg, InkLodTier, InkSlice, WorldSample, clamp_pressure, radius_for};
use canvas_math::{Camera, LinearRgb, Vec2};
use canvas_schema::InkStroke;

/// Maximum screen-space curve sagitta error in CSS pixels (`0.12px` stays invisible on Retina 2x).
const MAX_SAGITTA_PX: f64 = 0.12;
/// Maximum tangent turn per capsule segment in radians (`~6 deg`) so thick strokes stay faceless.
const MAX_TURN_RAD: f64 = 0.105;
/// Minimum chord screen length (px) before angle-based outer-edge subdivision kicks in.
const MIN_ANGLE_CHORD_PX: f64 = 2.0;
/// Maximum subdivisions for live wet / transformed ink rendering at arbitrary zoom.
const LIVE_MAX_SUBDIV: u32 = 16;

/// Tessellate delta-encoded ink points into smooth 12-float (48-byte) aligned GPU capsule segments
/// using quadratic Bezier midpoint subdivision adapted to sub-pixel flatness and turning angle.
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
        emit_segment(start, start, stroke.color, camera, out);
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
            emit_segment(*a, *b, stroke.color, camera, out);
        }
        return;
    }

    let zoom = Camera::clamped_zoom(camera.zoom);
    let mut prev_mid = start;
    for win in samples.windows(2).skip(1) {
        if let [ctrl, next] = *win {
            let next_mid = midpoint(ctrl, next);
            emit_quad_curve(
                (prev_mid, ctrl, next_mid),
                (stroke.color, zoom),
                camera,
                out,
            );
            prev_mid = next_mid;
        }
    }
    if let Some(&last) = samples.last() {
        emit_segment(prev_mid, last, stroke.color, camera, out);
    }
}

/// Build world-space cached capsule segments for `stroke` at zoom-adaptive `lod`.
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

/// Project cached world-space segments into `out` with zero heap allocations or curve math.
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
            0.0,
            0.0,
        ]);
    }
}

pub(crate) fn quad_subdiv_steps(pts: (Vec2, Vec2, Vec2), zoom: f64, max_subdiv: u32) -> u32 {
    if max_subdiv <= 1 {
        return 1;
    }
    let (a, ctrl, b) = pts;
    let mid_chord = Vec2::new((a.x + b.x) * 0.5, (a.y + b.y) * 0.5);
    let dev = ctrl - mid_chord;
    let dev_px = (dev.x * dev.x + dev.y * dev.y).sqrt() * zoom;
    // Quadratic midpoint sagitta is `0.5 * |ctrl - mid_chord|`; bound `sagitta / n^2 <= MAX_SAGITTA_PX`.
    let flat_steps = if dev_px <= 2.0 * MAX_SAGITTA_PX {
        1.0
    } else {
        (dev_px / (2.0 * MAX_SAGITTA_PX)).sqrt().ceil()
    };

    let chord = b - a;
    let chord_px = (chord.x * chord.x + chord.y * chord.y).sqrt() * zoom;
    let angle_steps = if chord_px >= MIN_ANGLE_CHORD_PX {
        let v0 = ctrl - a;
        let v1 = b - ctrl;
        let cross = (v0.x * v1.y - v0.y * v1.x).abs();
        let dot = v0.x * v1.x + v0.y * v1.y;
        let turn_rad = cross.atan2(dot);
        if turn_rad > MAX_TURN_RAD {
            (turn_rad / MAX_TURN_RAD).ceil()
        } else {
            1.0
        }
    } else {
        1.0
    };

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "clamped positive step count"
    )]
    let raw = flat_steps
        .max(angle_steps)
        .clamp(1.0, f64::from(max_subdiv)) as u32;
    raw.clamp(1, max_subdiv)
}

fn midpoint(a: WorldSample, b: WorldSample) -> WorldSample {
    WorldSample {
        pos: Vec2::new((a.pos.x + b.pos.x) * 0.5, (a.pos.y + b.pos.y) * 0.5),
        radius: (a.radius + b.radius) * 0.5,
    }
}

fn emit_quad_curve(
    pts: (WorldSample, WorldSample, WorldSample),
    style: (LinearRgb, f64),
    camera: Camera,
    out: &mut Vec<f32>,
) {
    let (a, ctrl, b) = pts;
    let (color, zoom) = style;
    let steps = quad_subdiv_steps((a.pos, ctrl.pos, b.pos), zoom, LIVE_MAX_SUBDIV);
    let mut prev = a;
    let inv = 1.0 / f64::from(steps);
    for i in 1..=steps {
        let cur = eval_quad(a, ctrl, b, f64::from(i) * inv);
        emit_segment(prev, cur, color, camera, out);
        prev = cur;
    }
}

#[expect(clippy::cast_possible_truncation, reason = "pressure is f32")]
fn eval_quad(a: WorldSample, ctrl: WorldSample, b: WorldSample, t: f64) -> WorldSample {
    let mt = 1.0 - t;
    let w0 = mt * mt;
    let w1 = 2.0 * mt * t;
    let w2 = t * t;
    WorldSample {
        pos: Vec2::new(
            w0 * a.pos.x + w1 * ctrl.pos.x + w2 * b.pos.x,
            w0 * a.pos.y + w1 * ctrl.pos.y + w2 * b.pos.y,
        ),
        radius: (w0 * f64::from(a.radius) + w1 * f64::from(ctrl.radius) + w2 * f64::from(b.radius))
            as f32,
    }
}

fn emit_segment(a: WorldSample, b: WorldSample, c: LinearRgb, camera: Camera, out: &mut Vec<f32>) {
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
        return vec![world_seg(first, first)];
    }
    if samples.len() == 2 {
        return match samples {
            [a, b] => vec![world_seg(*a, *b)],
            _ => Vec::new(),
        };
    }
    let mut out = Vec::with_capacity(samples.len());
    if lod.max_subdiv() <= 1 {
        for win in samples.windows(2) {
            if let [a, b] = *win {
                out.push(world_seg(a, b));
            }
        }
        return out;
    }
    let mut prev_mid = first;
    for win in samples.windows(2).skip(1) {
        if let [ctrl, next] = *win {
            let next_mid = midpoint(ctrl, next);
            emit_world_quad((prev_mid, ctrl, next_mid), lod, &mut out);
            prev_mid = next_mid;
        }
    }
    if let Some(&last) = samples.last() {
        out.push(world_seg(prev_mid, last));
    }
    out
}

fn emit_world_quad(
    pts: (WorldSample, WorldSample, WorldSample),
    lod: InkLodTier,
    out: &mut Vec<CachedInkSeg>,
) {
    let (a, ctrl, b) = pts;
    let steps = quad_subdiv_steps((a.pos, ctrl.pos, b.pos), lod.ref_zoom(), lod.max_subdiv());
    let mut prev = a;
    let inv = 1.0 / f64::from(steps);
    for i in 1..=steps {
        let cur = eval_quad(a, ctrl, b, f64::from(i) * inv);
        out.push(world_seg(prev, cur));
        prev = cur;
    }
}

const fn world_seg(a: WorldSample, b: WorldSample) -> CachedInkSeg {
    CachedInkSeg {
        x0: a.pos.x,
        y0: a.pos.y,
        x1: b.pos.x,
        y1: b.pos.y,
        r0: a.radius,
        r1: b.radius,
    }
}
