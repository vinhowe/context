//! Pure viewport-clipped live widget slice & scale calculator shared by Web & iPad.

use serde::{Deserialize, Serialize};

const SLICE_ZOOM_BUCKETS: [f64; 11] = [1.0, 1.5, 2.0, 3.0, 4.0, 6.0, 8.0, 12.0, 16.0, 24.0, 32.0];
const MAX_SLICE_ZOOM_BUCKET: f64 = 32.0;
const DEFAULT_MAX_BACKING_EDGE_PX: f64 = 3840.0;
const HYSTERESIS_RATIO: f64 = 0.15;
const PROMOTE_THRESHOLD: f64 = 0.85;
const OVERSCAN_FRACTION: f64 = 0.2;
const MAX_OVERSCAN_PX: f64 = 240.0;
const MIN_OVERSCAN_PX: f64 = 48.0;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct LiveWidgetUvRect {
    pub u0: f64,
    pub v0: f64,
    pub u1: f64,
    pub v1: f64,
}

impl LiveWidgetUvRect {
    pub const FULL: Self = Self {
        u0: 0.0,
        v0: 0.0,
        u1: 1.0,
        v1: 1.0,
    };

    #[must_use]
    pub fn is_full(self) -> bool {
        self.u0 <= 1e-6 && self.v0 <= 1e-6 && self.u1 >= 1.0 - 1e-6 && self.v1 >= 1.0 - 1e-6
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct QuadUvRemap {
    pub u_min: f64,
    pub v_min: f64,
    pub u_max: f64,
    pub v_max: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct LiveWidgetPose {
    pub screen_x: f64,
    pub screen_y: f64,
    pub screen_width: f64,
    pub screen_height: f64,
    pub zoom: f64,
    pub rotation_rad: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct LiveWidgetSlice {
    pub world_w: i32,
    pub world_h: i32,
    pub crop_x: i32,
    pub crop_y: i32,
    pub crop_w: i32,
    pub crop_h: i32,
    pub host_w: i32,
    pub host_h: i32,
    pub raster_scale: f64,
    pub uv_rect: LiveWidgetUvRect,
    pub is_full: bool,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct LiveWidgetSliceRequest {
    pub widget: LiveWidgetPose,
    pub viewport_w: f64,
    pub viewport_h: f64,
    pub dpr: f64,
    pub camera_moving: bool,
    #[serde(default)]
    pub previous: Option<LiveWidgetSlice>,
    #[serde(default)]
    pub max_backing_edge_px: Option<f64>,
}

#[derive(Debug, Clone, Copy)]
struct WorldBounds {
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
}

fn finite_or(v: f64, fallback: f64) -> f64 {
    if v.is_finite() { v } else { fallback }
}

fn clamp_f64(v: f64, lo: f64, hi: f64) -> f64 {
    let hi = hi.max(lo);
    if !v.is_finite() {
        return lo;
    }
    v.clamp(lo, hi)
}

/// True when `outer` completely covers `inner` in normalized quad UV space `[0..1]`.
#[must_use]
pub fn uv_rect_covers(outer: LiveWidgetUvRect, inner: LiveWidgetUvRect, eps: f64) -> bool {
    let eps = finite_or(eps, 0.0).max(0.0);
    outer.u0 <= inner.u0 + eps
        && outer.v0 <= inner.v0 + eps
        && outer.u1 >= inner.u1 - eps
        && outer.v1 >= inner.v1 - eps
}

/// Project the visible screen viewport onto a quad's normalized `[0..1, 0..1]` UV space.
#[must_use]
pub fn compute_visible_quad_uv_rect(
    quad: (f64, f64, f64, f64, f64),
    camera: (f64, f64, f64),
) -> LiveWidgetUvRect {
    let origin_rel_x = finite_or(quad.0, 0.0);
    let origin_rel_y = finite_or(quad.1, 0.0);
    let world_w = finite_or(quad.2, 1.0).max(0.0);
    let world_h = finite_or(quad.3, 1.0).max(0.0);
    let rotation_rad = finite_or(quad.4, 0.0);
    let z = finite_or(camera.0, 1.0).max(0.01);
    let viewport_w = finite_or(camera.1, 1.0).max(0.0);
    let viewport_h = finite_or(camera.2, 1.0).max(0.0);
    let size_px_x = (world_w * z).max(1e-4);
    let size_px_y = (world_h * z).max(1e-4);
    let center_x = (origin_rel_x + world_w * 0.5) * z;
    let center_y = (origin_rel_y + world_h * 0.5) * z;
    let (sin_r, cos_r) = rotation_rad.sin_cos();
    let (mut min_u, mut min_v) = (f64::INFINITY, f64::INFINITY);
    let (mut max_u, mut max_v) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
    for sx in [0.0, viewport_w] {
        for sy in [0.0, viewport_h] {
            let (dx, dy) = (sx - center_x, sy - center_y);
            let u = 0.5 + (dx * cos_r + dy * sin_r) / size_px_x;
            let v = 0.5 + (-dx * sin_r + dy * cos_r) / size_px_y;
            if u.is_finite() {
                min_u = min_u.min(u);
                max_u = max_u.max(u);
            }
            if v.is_finite() {
                min_v = min_v.min(v);
                max_v = max_v.max(v);
            }
        }
    }
    let u0 = clamp_f64(min_u, 0.0, 1.0);
    let v0 = clamp_f64(min_v, 0.0, 1.0);
    LiveWidgetUvRect {
        u0,
        v0,
        u1: clamp_f64(max_u, u0, 1.0),
        v1: clamp_f64(max_v, v0, 1.0),
    }
}

/// Remap quad `uv_min`/`uv_max` so a clipped slice texture covering `[u0..u1, v0..v1]` renders at its exact sub-region.
#[must_use]
pub fn remap_quad_uvs_for_slice(uv: LiveWidgetUvRect) -> QuadUvRemap {
    let u0 = finite_or(uv.u0, 0.0);
    let v0 = finite_or(uv.v0, 0.0);
    let u1 = finite_or(uv.u1, 1.0);
    let v1 = finite_or(uv.v1, 1.0);
    let u_span = (u1 - u0).max(1e-6);
    let v_span = (v1 - v0).max(1e-6);
    QuadUvRemap {
        u_min: if u0 == 0.0 { 0.0 } else { -u0 / u_span },
        v_min: if v0 == 0.0 { 0.0 } else { -v0 / v_span },
        u_max: (1.0 - u0) / u_span,
        v_max: (1.0 - v0) / v_span,
    }
}

fn compute_overscan(vp_span: f64, z: f64, dpr: f64, max_edge: f64) -> f64 {
    let max_span = max_edge / dpr;
    let budget_pad = (max_span - vp_span - 2.0 * z) * 0.4;
    clamp_f64(
        (vp_span * OVERSCAN_FRACTION).min(budget_pad),
        MIN_OVERSCAN_PX,
        MAX_OVERSCAN_PX,
    )
}

fn project_viewport_to_widget_world(
    pose: LiveWidgetPose,
    world_w: f64,
    world_h: f64,
    rect: (f64, f64, f64, f64),
) -> WorldBounds {
    let z = finite_or(pose.zoom, 1.0).max(0.01);
    let cx = finite_or(pose.screen_x, 0.0) + finite_or(pose.screen_width, 1.0) * 0.5;
    let cy = finite_or(pose.screen_y, 0.0) + finite_or(pose.screen_height, 1.0) * 0.5;
    let (sin_r, cos_r) = finite_or(pose.rotation_rad, 0.0).sin_cos();
    let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
    let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
    for px in [rect.0, rect.2] {
        for py in [rect.1, rect.3] {
            let (dx, dy) = (px - cx, py - cy);
            let wx = (dx * cos_r + dy * sin_r) / z + world_w * 0.5;
            let wy = (-dx * sin_r + dy * cos_r) / z + world_h * 0.5;
            if wx.is_finite() {
                min_x = min_x.min(wx);
                max_x = max_x.max(wx);
            }
            if wy.is_finite() {
                min_y = min_y.min(wy);
                max_y = max_y.max(wy);
            }
        }
    }
    let ww = world_w.max(0.0);
    let wh = world_h.max(0.0);
    WorldBounds {
        min_x: clamp_f64(min_x, 0.0, ww),
        min_y: clamp_f64(min_y, 0.0, wh),
        max_x: clamp_f64(max_x, 0.0, ww),
        max_y: clamp_f64(max_y, 0.0, wh),
    }
}

fn pick_slice_scale(zoom: f64, max_scale: f64, previous: Option<f64>) -> f64 {
    let max_s = finite_or(max_scale, 1.0).max(1.0);
    let desired = clamp_f64(finite_or(zoom, 1.0), 1.0, max_s);
    if let Some(prev) = previous
        && prev.is_finite()
        && (1.0..=max_s).contains(&prev)
        && desired >= prev * (1.0 - HYSTERESIS_RATIO)
        && desired <= prev * (1.0 + HYSTERESIS_RATIO)
    {
        return prev;
    }
    let mut chosen = 1.0;
    for bucket in SLICE_ZOOM_BUCKETS {
        if bucket > max_s {
            break;
        }
        if desired >= bucket * PROMOTE_THRESHOLD {
            chosen = bucket;
        }
    }
    chosen
}

fn slice_covers_visible(slice: LiveWidgetSlice, visible: WorldBounds) -> bool {
    if !slice.raster_scale.is_finite() || slice.raster_scale <= 0.0 {
        return false;
    }
    let right = f64::from(slice.crop_x) + f64::from(slice.host_w) / slice.raster_scale;
    let bottom = f64::from(slice.crop_y) + f64::from(slice.host_h) / slice.raster_scale;
    visible.min_x >= f64::from(slice.crop_x) - 0.5
        && visible.max_x <= right + 0.5
        && visible.min_y >= f64::from(slice.crop_y) - 0.5
        && visible.max_y <= bottom + 0.5
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "clamped positive pixel dimension fits i32"
)]
fn round_pos_i32(v: f64) -> i32 {
    if !v.is_finite() {
        return 1;
    }
    v.round().clamp(1.0, f64::from(i32::MAX)) as i32
}

fn make_full_slice(world_w: i32, world_h: i32, raster_scale: f64) -> LiveWidgetSlice {
    LiveWidgetSlice {
        world_w,
        world_h,
        crop_x: 0,
        crop_y: 0,
        crop_w: world_w,
        crop_h: world_h,
        host_w: round_pos_i32(f64::from(world_w) * raster_scale),
        host_h: round_pos_i32(f64::from(world_h) * raster_scale),
        raster_scale,
        uv_rect: LiveWidgetUvRect::FULL,
        is_full: true,
    }
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "crop coordinates bounded by world_w/world_h i32"
)]
fn make_cropped_slice(
    world: (i32, i32),
    bounds: WorldBounds,
    cfg: (f64, f64, f64, Option<f64>),
) -> LiveWidgetSlice {
    let (world_w, world_h) = world;
    let (zoom, dpr, max_edge, prev_scale) = cfg;
    let crop_x = (bounds.min_x.floor() as i32).clamp(0, world_w - 1);
    let crop_y = (bounds.min_y.floor() as i32).clamp(0, world_h - 1);
    let crop_right = (bounds.max_x.ceil() as i32).clamp(crop_x + 1, world_w);
    let crop_bottom = (bounds.max_y.ceil() as i32).clamp(crop_y + 1, world_h);
    let (crop_w, crop_h) = (crop_right - crop_x, crop_bottom - crop_y);
    let max_scale = (max_edge / (f64::from(crop_w.max(crop_h)) * dpr)).max(1.0);
    let raster_scale = pick_slice_scale(zoom, max_scale, prev_scale);
    let host_w = round_pos_i32(f64::from(crop_w) * raster_scale)
        .min(round_pos_i32(f64::from(world_w - crop_x) * raster_scale));
    let host_h = round_pos_i32(f64::from(crop_h) * raster_scale)
        .min(round_pos_i32(f64::from(world_h - crop_y) * raster_scale));
    let uv_rect = LiveWidgetUvRect {
        u0: f64::from(crop_x) / f64::from(world_w),
        v0: f64::from(crop_y) / f64::from(world_h),
        u1: ((f64::from(crop_x) + f64::from(host_w) / raster_scale) / f64::from(world_w)).min(1.0),
        v1: ((f64::from(crop_y) + f64::from(host_h) / raster_scale) / f64::from(world_h)).min(1.0),
    };
    LiveWidgetSlice {
        world_w,
        world_h,
        crop_x,
        crop_y,
        crop_w,
        crop_h,
        host_w,
        host_h,
        raster_scale,
        uv_rect,
        is_full: uv_rect.is_full(),
    }
}

/// Compute the viewport-clipped live widget slice & rasterization scale.
#[must_use]
pub fn compute_live_widget_slice(req: &LiveWidgetSliceRequest) -> LiveWidgetSlice {
    let z = finite_or(req.widget.zoom, 1.0).max(0.01);
    let world_w = round_pos_i32(finite_or(req.widget.screen_width, 1.0) / z);
    let world_h = round_pos_i32(finite_or(req.widget.screen_height, 1.0) / z);
    let dpr = finite_or(req.dpr, 1.0).max(1.0);
    let max_edge = finite_or(
        req.max_backing_edge_px
            .unwrap_or(DEFAULT_MAX_BACKING_EDGE_PX),
        DEFAULT_MAX_BACKING_EDGE_PX,
    )
    .max(256.0);
    let vp_w = finite_or(req.viewport_w, 1.0).max(1.0);
    let vp_h = finite_or(req.viewport_h, 1.0).max(1.0);
    let visible = project_viewport_to_widget_world(
        req.widget,
        f64::from(world_w),
        f64::from(world_h),
        (0.0, 0.0, vp_w, vp_h),
    );
    let prev = req.previous.filter(|p| {
        p.world_w == world_w
            && p.world_h == world_h
            && p.raster_scale.is_finite()
            && p.raster_scale > 0.0
    });
    if let Some(p) = prev
        && req.camera_moving
        && slice_covers_visible(p, visible)
    {
        return p;
    }
    let full_max_scale = (max_edge / (f64::from(world_w.max(world_h)) * dpr)).max(1.0);
    let desired_bucket = pick_slice_scale(z, MAX_SLICE_ZOOM_BUCKET, prev.map(|p| p.raster_scale));
    if desired_bucket <= full_max_scale {
        return make_full_slice(world_w, world_h, desired_bucket);
    }
    let pad_x = compute_overscan(vp_w, z, dpr, max_edge);
    let pad_y = compute_overscan(vp_h, z, dpr, max_edge);
    let overscanned = project_viewport_to_widget_world(
        req.widget,
        f64::from(world_w),
        f64::from(world_h),
        (-pad_x, -pad_y, vp_w + pad_x, vp_h + pad_y),
    );
    if overscanned.max_x <= overscanned.min_x || overscanned.max_y <= overscanned.min_y {
        return prev.unwrap_or_else(|| make_full_slice(world_w, world_h, full_max_scale.min(1.0)));
    }
    let next = make_cropped_slice(
        (world_w, world_h),
        overscanned,
        (z, dpr, max_edge, prev.map(|p| p.raster_scale)),
    );
    if let Some(p) = prev
        && !p.is_full
        && (p.raster_scale - next.raster_scale).abs() <= f64::EPSILON
        && slice_covers_visible(p, visible)
    {
        return p;
    }
    next
}

/// JSON wrapper over `compute_live_widget_slice` for FFI/WASM callers.
#[must_use]
pub fn compute_live_widget_slice_json(request_json: &str) -> String {
    let Ok(req) = serde_json::from_str::<LiveWidgetSliceRequest>(request_json) else {
        return "null".to_owned();
    };
    serde_json::to_string(&compute_live_widget_slice(&req)).unwrap_or_else(|_| "null".to_owned())
}

/// JSON wrapper over `remap_quad_uvs_for_slice` for FFI/WASM callers.
#[must_use]
pub fn remap_quad_uvs_for_slice_json(u0: f64, v0: f64, u1: f64, v1: f64) -> String {
    let remap = remap_quad_uvs_for_slice(LiveWidgetUvRect { u0, v0, u1, v1 });
    serde_json::to_string(&remap).unwrap_or_else(|_| "{}".to_owned())
}
