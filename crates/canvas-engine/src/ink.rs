use crate::state::WetInkStroke;
use canvas_math::{Camera, LinearRgb, Oklch, Rect, Vec2};
use canvas_schema::{
    InkLiveTransform, InkPointDelta, InkStroke, Node, NodeId, NodeKind, StylusSample,
};
use std::collections::BTreeMap;

/// Borrowed view over either a committed or wet ink stroke for GPU packing.
#[derive(Debug, Clone, Copy)]
pub struct InkSlice<'a> {
    pub origin: Vec2,
    pub color: LinearRgb,
    pub base_width: f32,
    pub points: &'a [InkPointDelta],
    pub transform: Option<InkLiveTransform>,
}

/// Zoom-adaptive level-of-detail tier for cached world-space ink tessellation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum InkLodTier {
    /// `zoom >= 1.25`: full curvature detail (matches high-zoom Apple Pencil inspection).
    High = 0,
    /// `0.45 <= zoom < 1.25`: standard 100% reading/writing zoom with sub-pixel micro-noise filtered.
    Medium = 1,
    /// `0.16 <= zoom < 0.45`: zoomed-out overview with Douglas-Peucker chord simplification.
    Low = 2,
    /// `zoom < 0.16`: macro board overview (aggressive simplification preserving stroke silhouette).
    Macro = 3,
}

impl InkLodTier {
    #[must_use]
    pub fn from_zoom(zoom: f64) -> Self {
        let z = Camera::clamped_zoom(zoom);
        if z >= 1.25 {
            Self::High
        } else if z >= 0.45 {
            Self::Medium
        } else if z >= 0.16 {
            Self::Low
        } else {
            Self::Macro
        }
    }

    const fn simplify_tol_world(self) -> f64 {
        match self {
            Self::High => 0.0,
            Self::Medium => 0.3,
            Self::Low => 1.5,
            Self::Macro => 4.2,
        }
    }

    const fn ref_zoom(self) -> f64 {
        match self {
            Self::High => 2.0,
            Self::Medium => 0.85,
            Self::Low => 0.25,
            Self::Macro => 0.10,
        }
    }

    const fn max_subdiv(self) -> u32 {
        match self {
            Self::High => 6,
            Self::Medium => 4,
            Self::Low | Self::Macro => 1,
        }
    }
}

/// Camera-independent world-space ink capsule ready for zero-allocation camera-relative projection.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CachedInkSeg {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
    pub r0: f32,
    pub r1: f32,
}

#[derive(Debug, Clone, Copy)]
struct WorldSample {
    pos: Vec2,
    radius: f32,
}

/// Begin a new wet-ink stroke from a `PointerDown` sample.
#[must_use]
pub fn begin_wet_stroke(
    stroke_id: NodeId,
    camera: Camera,
    sample: StylusSample,
    color: Oklch,
    base_width: f32,
) -> WetInkStroke {
    let origin = camera.screen_to_world(sample.screen);
    let initial = InkPointDelta {
        dx: 0.0,
        dy: 0.0,
        dt_ms: 0,
        pressure: clamp_pressure(sample.pressure),
        tilt_x: sample.tilt_x,
        tilt_y: sample.tilt_y,
    };
    WetInkStroke {
        stroke_id,
        origin,
        created_at_ms: sample.timestamp_ms,
        last_world: origin,
        last_ts_ms: sample.timestamp_ms,
        color,
        base_width,
        points: vec![initial],
    }
}

/// Append a coalesced sample into an active wet-ink stroke (ignoring predicted samples).
#[expect(clippy::cast_possible_truncation, reason = "ink deltas stored as f32")]
pub fn push_wet_sample(wet: &mut WetInkStroke, camera: Camera, sample: StylusSample) {
    if sample.is_predicted || !sample.screen.is_finite() {
        return;
    }
    let world = camera.screen_to_world(sample.screen);
    if !crate::is_bounded_world(world) {
        return;
    }
    let delta = world - wet.last_world;
    let dist_sq = delta.x * delta.x + delta.y * delta.y;
    let min_step = (0.35 / Camera::clamped_zoom(camera.zoom)).max(0.05);
    if dist_sq < min_step * min_step {
        return;
    }
    let dt_ms = u32::try_from(sample.timestamp_ms.saturating_sub(wet.last_ts_ms).max(0))
        .unwrap_or(u32::MAX);
    wet.points.push(InkPointDelta {
        dx: delta.x as f32,
        dy: delta.y as f32,
        dt_ms,
        pressure: clamp_pressure(sample.pressure),
        tilt_x: sample.tilt_x,
        tilt_y: sample.tilt_y,
    });
    wet.last_world = world;
    wet.last_ts_ms = sample.timestamp_ms;
}

/// Finalize a wet-ink stroke into a scene-graph `Node` with tight world bounding box.
#[must_use]
pub fn finalize_wet_stroke(wet: WetInkStroke, z_order: String) -> Node {
    let stroke = InkStroke {
        origin: wet.origin,
        created_at_ms: wet.created_at_ms,
        color: wet.color,
        base_width: wet.base_width,
        points: wet.points,
        ocr_text: None,
        ocr_confidence: None,
        ocr_lang: None,
        ocr_updated_at_ms: None,
    };
    let bounds = stroke_bounds(&stroke);
    Node {
        id: wet.stroke_id,
        parent: None,
        bounds,
        rotation_rad: 0.0,
        z_order,
        kind: NodeKind::Ink(stroke),
        extra: BTreeMap::new(),
    }
}

/// Compute tight axis-aligned world bounds padded by half stroke width.
#[must_use]
pub fn stroke_bounds(stroke: &InkStroke) -> Rect {
    let mut cur = stroke.origin;
    let mut min_x = cur.x;
    let mut min_y = cur.y;
    let mut max_x = cur.x;
    let mut max_y = cur.y;

    for pt in &stroke.points {
        cur = Vec2::new(cur.x + f64::from(pt.dx), cur.y + f64::from(pt.dy));
        min_x = min_x.min(cur.x);
        min_y = min_y.min(cur.y);
        max_x = max_x.max(cur.x);
        max_y = max_y.max(cur.y);
    }

    let pad = f64::from(stroke.base_width.max(1.0));
    Rect::new(
        min_x - pad,
        min_y - pad,
        (max_x - min_x) + pad * 2.0,
        (max_y - min_y) + pad * 2.0,
    )
}

/// Tessellate delta-encoded ink points into smooth 12-float (48-byte) aligned GPU capsule segments
/// using quadratic Bezier midpoint subdivision (adaptive to curvature so straight runs stay cheap
/// while tight corners stay silky smooth on both Metal and WebGPU).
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

    let mut prev_mid = start;
    for win in samples.windows(2).skip(1) {
        if let [ctrl, next] = *win {
            let next_mid = midpoint(ctrl, next);
            emit_quad_curve((prev_mid, ctrl, next_mid), stroke.color, camera, out);
            prev_mid = next_mid;
        }
    }
    if let Some(&last) = samples.last() {
        emit_segment(prev_mid, last, stroke.color, camera, out);
    }
}

fn midpoint(a: WorldSample, b: WorldSample) -> WorldSample {
    WorldSample {
        pos: Vec2::new((a.pos.x + b.pos.x) * 0.5, (a.pos.y + b.pos.y) * 0.5),
        radius: (a.radius + b.radius) * 0.5,
    }
}

fn emit_quad_curve(
    pts: (WorldSample, WorldSample, WorldSample),
    color: LinearRgb,
    camera: Camera,
    out: &mut Vec<f32>,
) {
    let (a, ctrl, b) = pts;
    let mid_chord = Vec2::new((a.pos.x + b.pos.x) * 0.5, (a.pos.y + b.pos.y) * 0.5);
    let dev = ctrl.pos - mid_chord;
    let screen_dev = (dev.x * dev.x + dev.y * dev.y).sqrt() * Camera::clamped_zoom(camera.zoom);

    let steps: u32 = if screen_dev < 0.35 {
        1
    } else if screen_dev < 1.5 {
        2
    } else if screen_dev < 4.5 {
        4
    } else {
        6
    };

    let mut prev = a;
    let inv = 1.0 / f64::from(steps);
    for i in 1..=steps {
        let t = f64::from(i) * inv;
        let cur = eval_quad(a, ctrl, b, t);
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

fn clamp_pressure(pressure: f32) -> f32 {
    if pressure.is_finite() && pressure > 0.0 {
        pressure.clamp(0.15, 1.0)
    } else {
        0.55
    }
}

fn radius_for(base_width: f32, pressure: f32) -> f32 {
    let factor = 0.45 + 0.85 * clamp_pressure(pressure);
    (base_width * 0.5 * factor).max(0.5)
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
    let mid_chord = Vec2::new((a.pos.x + b.pos.x) * 0.5, (a.pos.y + b.pos.y) * 0.5);
    let dev = ctrl.pos - mid_chord;
    let screen_dev = (dev.x * dev.x + dev.y * dev.y).sqrt() * lod.ref_zoom();
    let raw_steps: u32 = if screen_dev < 0.35 {
        1
    } else if screen_dev < 1.5 {
        2
    } else if screen_dev < 4.5 {
        4
    } else {
        6
    };
    let steps = raw_steps.min(lod.max_subdiv()).max(1);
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
