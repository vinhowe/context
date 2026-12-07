//! Incremental `O(1)`-per-sample wet-ink tessellation cache for active 240Hz strokes.
//! Avoids re-walking `points[0..M]` on every frame while producing segments bit-identical
//! to `pack_ink_segments`.

use super::tessellate::{midpoint, push_projected_seg, world_linear_seg, world_quad_seg};
use super::{CachedInkSeg, WorldSample, clamp_pressure, radius_for};
use crate::state::WetInkStroke;
use canvas_math::{Camera, LinearRgb, Rect, Vec2};
use canvas_schema::{InkPointDelta, NodeId};

#[derive(Debug, Default)]
pub(crate) struct WetInkCache {
    stroke_id: Option<NodeId>,
    origin: Vec2,
    base_width_bits: u32,
    samples: Vec<WorldSample>,
    /// Finalized interior quadratic segments (`i = 1 .. samples.len() - 2`) that never change
    /// when more points are appended to the active wet stroke.
    finalized: Vec<CachedInkSeg>,
    last_raw_pos: Vec2,
    last_smooth_p: f32,
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
}

impl WetInkCache {
    pub(crate) fn clear(&mut self) {
        self.stroke_id = None;
        self.samples.clear();
        self.finalized.clear();
    }

    /// Incrementally tessellate `wet` into `out` relative to `pack_camera`, returning tight world bounds.
    pub(crate) fn pack_incremental(
        &mut self,
        wet: &WetInkStroke,
        color: LinearRgb,
        pack_camera: Camera,
        out: &mut Vec<f32>,
    ) -> Rect {
        let (origin, base_width, points) = (wet.origin, wet.base_width, wet.points.as_slice());
        if points.is_empty() {
            self.clear();
            return Rect::new(origin.x, origin.y, 0.0, 0.0);
        }
        let width_bits = base_width.to_bits();
        let same_stroke = self.stroke_id.as_ref() == Some(&wet.stroke_id)
            && self.origin.x.to_bits() == origin.x.to_bits()
            && self.origin.y.to_bits() == origin.y.to_bits()
            && self.base_width_bits == width_bits
            && points.len() >= self.samples.len();

        if !same_stroke {
            self.reset(&wet.stroke_id, origin, width_bits);
        }
        self.ingest_new_points(origin, base_width, points);
        self.emit_to_gpu(color, pack_camera, out);
        self.world_bounds(base_width)
    }

    fn reset(&mut self, stroke_id: &NodeId, origin: Vec2, width_bits: u32) {
        self.stroke_id = Some(stroke_id.clone());
        self.origin = origin;
        self.base_width_bits = width_bits;
        self.samples.clear();
        self.finalized.clear();
        self.last_raw_pos = origin;
        self.last_smooth_p = 0.5;
        self.min_x = f64::INFINITY;
        self.min_y = f64::INFINITY;
        self.max_x = f64::NEG_INFINITY;
        self.max_y = f64::NEG_INFINITY;
    }

    fn ingest_new_points(&mut self, origin: Vec2, base_width: f32, points: &[InkPointDelta]) {
        let start_idx = self.samples.len();
        let Some(tail) = points.get(start_idx..) else {
            return;
        };
        if tail.is_empty() {
            return;
        }
        self.samples.reserve(tail.len());
        for (offset, pt) in tail.iter().enumerate() {
            let idx = start_idx.saturating_add(offset);
            let (raw_pos, smooth_p) = if idx == 0 {
                (
                    Vec2::new(origin.x + f64::from(pt.dx), origin.y + f64::from(pt.dy)),
                    clamp_pressure(pt.pressure),
                )
            } else {
                (
                    Vec2::new(
                        self.last_raw_pos.x + f64::from(pt.dx),
                        self.last_raw_pos.y + f64::from(pt.dy),
                    ),
                    self.last_smooth_p * 0.65 + clamp_pressure(pt.pressure) * 0.35,
                )
            };
            self.last_raw_pos = raw_pos;
            self.last_smooth_p = smooth_p;
            self.min_x = self.min_x.min(raw_pos.x);
            self.min_y = self.min_y.min(raw_pos.y);
            self.max_x = self.max_x.max(raw_pos.x);
            self.max_y = self.max_y.max(raw_pos.y);
            self.samples.push(WorldSample {
                pos: raw_pos,
                radius: radius_for(base_width, smooth_p),
            });
        }
        self.advance_finalized();
    }

    fn advance_finalized(&mut self) {
        // Interior segments exist for i in 1..(samples.len() - 2).
        // `finalized.len()` holds segments for i = 1..=(finalized.len()).
        let target_finalized = self.samples.len().saturating_sub(3);
        while self.finalized.len() < target_finalized {
            let i = self.finalized.len().saturating_add(1);
            let prev = if i == 1 {
                self.samples.first().copied()
            } else {
                self.samples
                    .get(i.saturating_sub(1))
                    .zip(self.samples.get(i))
                    .map(|(&a, &b)| midpoint(a, b))
            };
            let (Some(p), Some(&ctrl), Some(&next)) = (
                prev,
                self.samples.get(i),
                self.samples.get(i.saturating_add(1)),
            ) else {
                break;
            };
            let end = midpoint(ctrl, next);
            self.finalized
                .push(world_quad_seg((p, ctrl, end), (i > 1, true)));
        }
    }

    fn emit_to_gpu(&self, color: LinearRgb, pack_camera: Camera, out: &mut Vec<f32>) {
        match self.samples.as_slice() {
            [] => {}
            [a] => push_projected_seg(world_linear_seg(*a, *a), color, pack_camera, out),
            [a, b] => push_projected_seg(world_linear_seg(*a, *b), color, pack_camera, out),
            samples => {
                out.reserve((self.finalized.len().saturating_add(1)).saturating_mul(12));
                for &seg in &self.finalized {
                    push_projected_seg(seg, color, pack_camera, out);
                }
                let last_ctrl_idx = samples.len().saturating_sub(2);
                let prev = if last_ctrl_idx == 1 {
                    samples.first().copied()
                } else {
                    samples
                        .get(last_ctrl_idx.saturating_sub(1))
                        .zip(samples.get(last_ctrl_idx))
                        .map(|(&a, &b)| midpoint(a, b))
                };
                if let (Some(p), Some(&ctrl), Some(&next)) = (
                    prev,
                    samples.get(last_ctrl_idx),
                    samples.get(last_ctrl_idx.saturating_add(1)),
                ) {
                    let tail = world_quad_seg((p, ctrl, next), (last_ctrl_idx > 1, false));
                    push_projected_seg(tail, color, pack_camera, out);
                }
            }
        }
    }

    fn world_bounds(&self, base_width: f32) -> Rect {
        if !self.min_x.is_finite() || !self.min_y.is_finite() {
            return Rect::new(self.origin.x, self.origin.y, 0.0, 0.0);
        }
        let pad = f64::from(base_width.max(1.0));
        Rect::new(
            self.min_x - pad,
            self.min_y - pad,
            (self.max_x - self.min_x + pad * 2.0).max(0.0),
            (self.max_y - self.min_y + pad * 2.0).max(0.0),
        )
    }
}
