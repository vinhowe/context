mod smooth;
mod tessellate;

use crate::state::WetInkStroke;
use canvas_math::{Camera, LinearRgb, Oklch, Rect, Vec2};
use canvas_schema::{
    InkLiveTransform, InkPointDelta, InkStroke, Node, NodeId, NodeKind, StylusSample,
};
use std::collections::BTreeMap;

pub use tessellate::{emit_cached_ink_segments, pack_ink_segments, tessellate_world_segments};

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
    /// `zoom >= 2.75`: close-up inspection with high-zoom sub-pixel flatness.
    Ultra = 0,
    /// `1.25 <= zoom < 2.75`: full curvature detail (matches high-zoom Apple Pencil inspection).
    High = 1,
    /// `0.45 <= zoom < 1.25`: standard 100% reading/writing zoom with sub-pixel curve fidelity.
    Medium = 2,
    /// `0.16 <= zoom < 0.45`: zoomed-out overview with Douglas-Peucker simplification + light curves.
    Low = 3,
    /// `zoom < 0.16`: macro board overview (aggressive simplification preserving stroke silhouette).
    Macro = 4,
}

impl InkLodTier {
    #[must_use]
    pub fn from_zoom(zoom: f64) -> Self {
        let z = Camera::clamped_zoom(zoom);
        if z >= 2.75 {
            Self::Ultra
        } else if z >= 1.25 {
            Self::High
        } else if z >= 0.45 {
            Self::Medium
        } else if z >= 0.16 {
            Self::Low
        } else {
            Self::Macro
        }
    }

    pub(crate) const fn simplify_tol_world(self) -> f64 {
        match self {
            Self::Ultra | Self::High => 0.0,
            Self::Medium => 0.08,
            Self::Low => 1.5,
            Self::Macro => 4.2,
        }
    }

    pub(crate) const fn ref_zoom(self) -> f64 {
        match self {
            Self::Ultra => 6.0,
            Self::High => 2.75,
            Self::Medium => 1.25,
            Self::Low => 0.45,
            Self::Macro => 0.16,
        }
    }

    pub(crate) const fn max_subdiv(self) -> u32 {
        match self {
            Self::Ultra => 16,
            Self::High => 12,
            Self::Medium => 8,
            Self::Low => 2,
            Self::Macro => 1,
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
pub(crate) struct WorldSample {
    pub(crate) pos: Vec2,
    pub(crate) radius: f32,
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

/// Append a coalesced sample into an active wet-ink stroke with speed-adaptive position smoothing.
pub fn push_wet_sample(wet: &mut WetInkStroke, camera: Camera, sample: StylusSample) {
    append_wet_sample(wet, camera, sample, true);
}

/// Append the final `PointerUp` sample unsmoothed so the committed stroke ends cleanly at release.
pub fn finish_wet_sample(wet: &mut WetInkStroke, camera: Camera, sample: StylusSample) {
    append_wet_sample(wet, camera, sample, false);
}

#[expect(clippy::cast_possible_truncation, reason = "ink deltas stored as f32")]
fn append_wet_sample(
    wet: &mut WetInkStroke,
    camera: Camera,
    sample: StylusSample,
    apply_smoothing: bool,
) {
    if sample.is_predicted || !sample.screen.is_finite() {
        return;
    }
    let raw_world = camera.screen_to_world(sample.screen);
    if !crate::is_bounded_world(raw_world) {
        return;
    }
    let dt_ms = u32::try_from(sample.timestamp_ms.saturating_sub(wet.last_ts_ms).max(0))
        .unwrap_or(u32::MAX);
    let zoom = Camera::clamped_zoom(camera.zoom);
    let world = if apply_smoothing {
        smooth::smooth_wet_position(wet.last_world, raw_world, dt_ms, zoom)
    } else {
        raw_world
    };
    let delta = world - wet.last_world;
    let dist_sq = delta.x * delta.x + delta.y * delta.y;
    let min_step = (0.35 / zoom).max(0.05);
    if dist_sq < min_step * min_step {
        return;
    }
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

/// Finalize a wet-ink stroke into a scene-graph `Node` with endpoint-preserving curve smoothing.
#[must_use]
pub fn finalize_wet_stroke(mut wet: WetInkStroke, z_order: String) -> Node {
    smooth::smooth_committed_deltas(wet.origin, &mut wet.points);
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

pub(crate) fn clamp_pressure(pressure: f32) -> f32 {
    if pressure.is_finite() && pressure > 0.0 {
        pressure.clamp(0.15, 1.0)
    } else {
        0.55
    }
}

pub(crate) fn radius_for(base_width: f32, pressure: f32) -> f32 {
    let factor = 0.45 + 0.85 * clamp_pressure(pressure);
    (base_width * 0.5 * factor).max(0.5)
}

#[cfg(test)]
mod tests;
