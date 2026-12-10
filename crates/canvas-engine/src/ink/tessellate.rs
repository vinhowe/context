use super::{CachedInkSeg, InkLodTier, InkSlice, WorldSample, clamp_pressure, radius_for};
use canvas_math::{Camera, LinearRgb, Vec2};
use canvas_schema::{InkLiveTransform, InkPointDelta, InkStroke};

/// Pack delta-encoded ink points into 12-float (48-byte) aligned GPU quadratic Bézier capsules.
/// Shares the exact sample/pressure/curve pipeline with `tessellate_world_segments`.
pub fn pack_ink_segments(stroke: InkSlice<'_>, camera: Camera, out: &mut Vec<f32>) {
    let samples = collect_samples(
        stroke.origin,
        stroke.points,
        stroke.base_width,
        stroke.transform,
    );
    if samples.is_empty() {
        return;
    }
    out.reserve(samples.len().saturating_mul(12));
    emit_samples_with(&samples, true, |seg| {
        push_projected_seg(seg, stroke.color, camera, out);
    });
}

/// Build world-space cached quadratic Bézier capsule segments for `stroke` at zoom-adaptive `lod`.
#[cfg(test)]
#[must_use]
pub(crate) fn tessellate_world_segments(stroke: &InkStroke, lod: InkLodTier) -> Vec<CachedInkSeg> {
    let samples = collect_samples(stroke.origin, &stroke.points, stroke.base_width, None);
    if samples.is_empty() {
        return Vec::new();
    }
    let reduced = simplify_samples(&samples, lod.simplify_tol_world());
    let active = if reduced.is_empty() {
        &samples
    } else {
        &reduced
    };
    let mut out = Vec::with_capacity(active.len());
    emit_samples_with(active, lod.use_curves(), |seg| out.push(seg));
    out
}

/// Tessellate `stroke` at zoom-adaptive `lod` and pack 12-float GPU capsules directly relative to `anchor`.
pub(crate) fn tessellate_packed_segments(
    stroke: &InkStroke,
    lod: InkLodTier,
    color: LinearRgb,
    anchor: Vec2,
    out: &mut Vec<f32>,
) {
    let samples = collect_samples(stroke.origin, &stroke.points, stroke.base_width, None);
    if samples.is_empty() {
        return;
    }
    let reduced = simplify_samples(&samples, lod.simplify_tol_world());
    let active = if reduced.is_empty() {
        &samples
    } else {
        &reduced
    };
    let anchor_cam = Camera {
        origin: anchor,
        zoom: 1.0,
    };
    out.reserve(active.len().saturating_mul(12));
    emit_samples_with(active, lod.use_curves(), |seg| {
        push_projected_seg(seg, color, anchor_cam, out);
    });
}

#[expect(clippy::cast_possible_truncation, reason = "GPU ink buffer f32")]
pub(super) fn push_projected_seg(
    seg: CachedInkSeg,
    color: LinearRgb,
    camera: Camera,
    out: &mut Vec<f32>,
) {
    let ox = camera.origin.x;
    let oy = camera.origin.y;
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

fn collect_samples(
    origin: Vec2,
    points: &[InkPointDelta],
    base_width: f32,
    transform: Option<InkLiveTransform>,
) -> Vec<WorldSample> {
    let Some(first) = points.first() else {
        return Vec::new();
    };
    let apply_xf = |p: Vec2| match transform {
        Some(xf) => xf.transform_point(p),
        None => p,
    };
    let mut raw_pos = Vec2::new(
        origin.x + f64::from(first.dx),
        origin.y + f64::from(first.dy),
    );
    let mut smooth_p = clamp_pressure(first.pressure);
    let mut samples = Vec::with_capacity(points.len());
    samples.push(WorldSample {
        pos: apply_xf(raw_pos),
        radius: radius_for(base_width, smooth_p),
    });
    for pt in points.iter().skip(1) {
        raw_pos = Vec2::new(raw_pos.x + f64::from(pt.dx), raw_pos.y + f64::from(pt.dy));
        smooth_p = smooth_p * 0.65 + clamp_pressure(pt.pressure) * 0.35;
        samples.push(WorldSample {
            pos: apply_xf(raw_pos),
            radius: radius_for(base_width, smooth_p),
        });
    }
    samples
}

/// Cosine of the turning angle threshold (~75.5°) above which a vertex splits the midpoint B-spline
/// into a crisp corner join rather than pulling the curve inward across sharp turns (`T`, `W`, `Z`).
const SHARP_CORNER_COS_MAX: f64 = 0.25;

fn is_sharp_corner(prev: Vec2, cur: Vec2, next: Vec2) -> bool {
    let incoming = cur - prev;
    let outgoing = next - cur;
    let in_len_sq = incoming.x * incoming.x + incoming.y * incoming.y;
    let out_len_sq = outgoing.x * outgoing.x + outgoing.y * outgoing.y;
    if in_len_sq <= 1e-8 || out_len_sq <= 1e-8 {
        return false;
    }
    let dot = incoming.x * outgoing.x + incoming.y * outgoing.y;
    dot <= SHARP_CORNER_COS_MAX * (in_len_sq * out_len_sq).sqrt()
}

fn emit_smooth_chain(samples: &[WorldSample], emit: &mut impl FnMut(CachedInkSeg)) {
    let Some(&first) = samples.first() else {
        return;
    };
    if samples.len() == 1 {
        emit(world_linear_seg(first, first));
        return;
    }
    if samples.len() == 2 {
        if let [a, b] = samples {
            emit(world_linear_seg(*a, *b));
        }
        return;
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
        let clip_start = i > 1;
        let clip_end = i < last_ctrl_idx;
        emit(world_quad_seg((prev, ctrl, end), (clip_start, clip_end)));
        prev = end;
    }
}

fn emit_samples_with(
    samples: &[WorldSample],
    use_curves: bool,
    mut emit: impl FnMut(CachedInkSeg),
) {
    if samples.is_empty() {
        return;
    }
    if !use_curves || samples.len() <= 2 {
        if samples.len() <= 2 {
            emit_smooth_chain(samples, &mut emit);
            return;
        }
        for win in samples.windows(2) {
            if let [a, b] = *win {
                emit(world_linear_seg(a, b));
            }
        }
        return;
    }
    let mut start = 0;
    let last_interior = samples.len().saturating_sub(1);
    for i in 1..last_interior {
        if let (Some(&prev), Some(&cur), Some(&next)) = (
            samples.get(i.saturating_sub(1)),
            samples.get(i),
            samples.get(i.saturating_add(1)),
        ) && is_sharp_corner(prev.pos, cur.pos, next.pos)
        {
            if let Some(sub) = samples.get(start..=i) {
                emit_smooth_chain(sub, &mut emit);
            }
            start = i;
        }
    }
    if let Some(tail) = samples.get(start..) {
        emit_smooth_chain(tail, &mut emit);
    }
}

pub(super) fn midpoint(a: WorldSample, b: WorldSample) -> WorldSample {
    WorldSample {
        pos: Vec2::new((a.pos.x + b.pos.x) * 0.5, (a.pos.y + b.pos.y) * 0.5),
        radius: (a.radius + b.radius) * 0.5,
    }
}

/// Sign bits of `r0` / `r1` encode interior C1 join clipping (negative = clipped interior join,
/// positive = round stroke cap) without expanding the 48-byte `InkSegment` GPU ABI.
pub(super) fn world_quad_seg(
    pts: (WorldSample, WorldSample, WorldSample),
    clip: (bool, bool),
) -> CachedInkSeg {
    let (a, ctrl, b) = pts;
    let (clip_start, clip_end) = clip;
    let mid_x = (a.pos.x + b.pos.x) * 0.5;
    let mid_y = (a.pos.y + b.pos.y) * 0.5;
    CachedInkSeg {
        x0: a.pos.x,
        y0: a.pos.y,
        x1: b.pos.x,
        y1: b.pos.y,
        cx: ctrl.pos.x - mid_x,
        cy: ctrl.pos.y - mid_y,
        r0: if clip_start {
            -a.radius.abs()
        } else {
            a.radius.abs()
        },
        r1: if clip_end {
            -b.radius.abs()
        } else {
            b.radius.abs()
        },
    }
}

pub(super) const fn world_linear_seg(a: WorldSample, b: WorldSample) -> CachedInkSeg {
    CachedInkSeg {
        x0: a.pos.x,
        y0: a.pos.y,
        x1: b.pos.x,
        y1: b.pos.y,
        cx: 0.0,
        cy: 0.0,
        r0: a.radius.abs(),
        r1: b.radius.abs(),
    }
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
