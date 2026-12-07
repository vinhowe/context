//! GPU draw-op batching, color conversion, capsule emission, and anchor-relative bounds helpers.

use super::{
    DRAW_OP_FLOATS, DRAW_OP_INK, DRAW_OP_RECT, MAX_ISOLATED_PASSES, RECT_FLOATS_PER_INSTANCE,
};
use canvas_math::{Camera, LinearRgb, Oklch, Rect, Vec2};

#[derive(Debug, Clone, Copy)]
pub(crate) struct ScreenRect {
    pub min_x: f32,
    pub min_y: f32,
    pub max_x: f32,
    pub max_y: f32,
}

impl ScreenRect {
    fn intersects(self, o: Self) -> bool {
        self.min_x <= o.max_x
            && self.max_x >= o.min_x
            && self.min_y <= o.max_y
            && self.max_y >= o.min_y
    }
}

/// Parameters for emitting one GPU `RectInstance` into `rect_floats` / `draw_ops`.
#[derive(Debug, Clone, Copy)]
pub(crate) struct RectOpSpec {
    pub bounds: Rect,
    pub rotation_rad: f64,
    pub color: LinearRgb,
    pub corner_radius: f32,
    pub stroke_width: f32,
    pub stroke_mode: f32,
}

pub(crate) fn surface_oklch(is_dark: bool) -> Oklch {
    Oklch::new(if is_dark { 0.205 } else { 1.0 }, 0.0, 0.0, 1.0)
}

pub(crate) fn safe_linear_srgb(color: Oklch) -> LinearRgb {
    if !(color.l.is_finite() && color.c.is_finite() && color.h.is_finite() && color.a.is_finite()) {
        return LinearRgb {
            r: 0.0,
            g: 0.0,
            b: 0.0,
            a: 1.0,
        };
    }
    let l = color.l.clamp(0.0, 1.0);
    let a = color.a.clamp(0.0, 1.0);
    if color.c <= 0.0 {
        let v = l * l * l;
        return LinearRgb {
            r: v,
            g: v,
            b: v,
            a,
        };
    }
    Oklch::new(l, color.c.clamp(0.0, 0.5), color.h.rem_euclid(360.0), a).to_extended_linear_srgb()
}

pub(crate) fn emit_capsule(
    seg: (Vec2, Vec2),
    c: LinearRgb,
    radius: f32,
    camera: Camera,
    out: &mut Vec<f32>,
) {
    let p0 = camera.world_to_camera_f32(seg.0);
    let p1 = camera.world_to_camera_f32(seg.1);
    out.extend_from_slice(&[
        p0.x, p0.y, p1.x, p1.y, c.r, c.g, c.b, c.a, radius, radius, 0.0, 0.0,
    ]);
}

pub(crate) fn sanitize_viewport(viewport: Vec2) -> Vec2 {
    let clamp = |v: f64| {
        if v.is_finite() {
            v.clamp(0.0, f64::from(f32::MAX))
        } else {
            0.0
        }
    };
    Vec2::new(clamp(viewport.x), clamp(viewport.y))
}

#[expect(clippy::cast_possible_truncation, reason = "bounded anchor rel f32")]
fn finite_f32(value: f64) -> f32 {
    if value.is_finite() {
        value.clamp(f64::from(f32::MIN), f64::from(f32::MAX)) as f32
    } else {
        0.0
    }
}

/// Pack world bounds padded by `pad_world` into anchor-relative `f32` coordinates so translucent
/// `draw_ops[4..8]` remain invariant across pans while the static scene is retained.
pub(crate) fn pack_anchor_bounds(world: Rect, pack_camera: Camera, pad_world: f64) -> ScreenRect {
    let pad = if pad_world.is_finite() {
        pad_world.max(0.0)
    } else {
        0.0
    };
    let min_x = finite_f32(world.x - pad - pack_camera.origin.x);
    let min_y = finite_f32(world.y - pad - pack_camera.origin.y);
    let max_x = finite_f32(world.x + world.width.max(0.0) + pad - pack_camera.origin.x).max(min_x);
    let max_y = finite_f32(world.y + world.height.max(0.0) + pad - pack_camera.origin.y).max(min_y);
    ScreenRect {
        min_x,
        min_y,
        max_x,
        max_y,
    }
}

#[expect(clippy::cast_precision_loss, reason = "op span in f32")]
pub(crate) fn push_ink_op(
    draw_ops: &mut Vec<f32>,
    span: (usize, usize),
    opacity: f32,
    bounds: ScreenRect,
    isolated_passes: &mut usize,
) {
    let (start_seg, seg_count) = span;
    if seg_count == 0 {
        return;
    }
    let is_opaque = opacity >= 0.999;

    if let Some([kind, _, count, last_op, bmin_x, bmin_y, bmax_x, bmax_y]) =
        draw_ops.last_chunk_mut::<DRAW_OP_FLOATS>()
        && (*kind - DRAW_OP_INK).abs() < 0.5
    {
        let last_opaque = *last_op >= 0.999;
        let same_translucent = !is_opaque && (*last_op - opacity).abs() < 0.005;
        let last_bounds = ScreenRect {
            min_x: *bmin_x,
            min_y: *bmin_y,
            max_x: *bmax_x,
            max_y: *bmax_y,
        };
        let can_merge = (is_opaque && last_opaque)
            || (same_translucent
                && (!last_bounds.intersects(bounds) || *isolated_passes >= MAX_ISOLATED_PASSES));
        if can_merge {
            *count += seg_count as f32;
            *bmin_x = bmin_x.min(bounds.min_x);
            *bmin_y = bmin_y.min(bounds.min_y);
            *bmax_x = bmax_x.max(bounds.max_x);
            *bmax_y = bmax_y.max(bounds.max_y);
            return;
        }
    }

    if !is_opaque {
        *isolated_passes = isolated_passes.saturating_add(1);
    }
    draw_ops.extend_from_slice(&[
        DRAW_OP_INK,
        start_seg as f32,
        seg_count as f32,
        opacity,
        bounds.min_x,
        bounds.min_y,
        bounds.max_x,
        bounds.max_y,
    ]);
}

/// Coalesce unit-opacity GPU draw-op instances (`RECT`, `GLYPH`, `IMAGE`) onto the last batch.
#[inline]
#[expect(clippy::cast_precision_loss, reason = "op span in f32")]
pub(crate) fn push_draw_op_span(
    draw_ops: &mut Vec<f32>,
    op_kind: f32,
    start_idx: usize,
    item_count: usize,
) {
    if item_count == 0 {
        return;
    }
    if let Some([kind, _, count, ..]) = draw_ops.last_chunk_mut::<DRAW_OP_FLOATS>()
        && (*kind - op_kind).abs() < 0.5
    {
        *count += item_count as f32;
        return;
    }
    draw_ops.extend_from_slice(&[
        op_kind,
        start_idx as f32,
        item_count as f32,
        1.0,
        0.0,
        0.0,
        0.0,
        0.0,
    ]);
}

#[inline]
pub(crate) fn push_draw_op(draw_ops: &mut Vec<f32>, op_kind: f32, start_idx: usize) {
    push_draw_op_span(draw_ops, op_kind, start_idx, 1);
}

#[expect(clippy::cast_possible_truncation, reason = "GPU rect f32")]
pub(crate) fn push_rect_op_with_mode(
    draw_ops: &mut Vec<f32>,
    out: &mut Vec<f32>,
    spec: RectOpSpec,
    camera: Camera,
) {
    let start_idx = out.len() / RECT_FLOATS_PER_INSTANCE;
    let origin = camera.world_to_camera_f32(Vec2::new(spec.bounds.x, spec.bounds.y));
    out.extend_from_slice(&[
        origin.x,
        origin.y,
        spec.bounds.width as f32,
        spec.bounds.height as f32,
        spec.color.r,
        spec.color.g,
        spec.color.b,
        spec.color.a,
        spec.corner_radius,
        spec.rotation_rad as f32,
        spec.stroke_width,
        spec.stroke_mode,
    ]);
    push_draw_op(draw_ops, DRAW_OP_RECT, start_idx);
}

#[expect(clippy::too_many_arguments, reason = "flat helper over RectOpSpec")]
pub(crate) fn push_rect_op(
    draw_ops: &mut Vec<f32>,
    out: &mut Vec<f32>,
    bounds: Rect,
    rotation_rad: f64,
    fill: Oklch,
    corner_radius: f32,
    stroke_width: f32,
    camera: Camera,
) {
    push_rect_op_with_mode(
        draw_ops,
        out,
        RectOpSpec {
            bounds,
            rotation_rad,
            color: safe_linear_srgb(fill),
            corner_radius,
            stroke_width,
            stroke_mode: 0.0,
        },
        camera,
    );
}
