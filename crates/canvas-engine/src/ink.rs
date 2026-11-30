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
#[allow(clippy::cast_possible_truncation)]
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

#[allow(clippy::cast_possible_truncation)]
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
