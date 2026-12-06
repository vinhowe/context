use crate::frame::push_rect_op;
use crate::pack_viewport::FrameBuffers;
use canvas_math::{Camera, Oklch, Rect};
use canvas_schema::MediaFrame;

const PHOTO_FRAME_PAD: f64 = 8.0;
const PHOTO_FRAME_OUTER_RADIUS: f32 = 12.0;

/// Sanitize an optional normalized `0..1` crop rect into GPU `(uv_min_x, uv_min_y, uv_max_x, uv_max_y)`.
#[must_use]
#[expect(clippy::cast_possible_truncation, reason = "GPU UV f32 in 0..=1")]
pub(super) fn media_uv_bounds(crop: Option<Rect>) -> (f32, f32, f32, f32) {
    let Some(r) = crop else {
        return (0.0, 0.0, 1.0, 1.0);
    };
    if !r.is_valid() {
        return (0.0, 0.0, 1.0, 1.0);
    }
    let u0 = r.x.clamp(0.0, 0.99);
    let v0 = r.y.clamp(0.0, 0.99);
    let u1 = (u0 + r.width.max(0.01)).clamp(u0 + 0.01, 1.0);
    let v1 = (v0 + r.height.max(0.01)).clamp(v0 + 0.01, 1.0);
    (u0 as f32, v0 as f32, u1 as f32, v1 as f32)
}

/// Emit the backing photo mat for `MediaFrame::Photo` and return the `(image_bounds, image_corner_radius, extra_flags)`
/// for the inner textured quad. Concentric Geometry Law: `inner_radius = max(outer - pad, 4.0)`.
#[expect(clippy::cast_possible_truncation, reason = "GPU corner radius f32")]
pub(super) fn apply_media_frame(
    frame: MediaFrame,
    pose: (Rect, f64),
    style: (f32, bool),
    camera: Camera,
    bufs: &mut FrameBuffers,
) -> (Rect, f32, u32) {
    let (bounds, rot) = pose;
    let (alpha, is_dark) = style;
    match frame {
        MediaFrame::None => (bounds, PHOTO_FRAME_OUTER_RADIUS, 0),
        MediaFrame::Subtle => (bounds, PHOTO_FRAME_OUTER_RADIUS, super::IMAGE_FLAG_BORDER),
        MediaFrame::Photo => {
            let pad = PHOTO_FRAME_PAD
                .min(bounds.width * 0.12)
                .min(bounds.height * 0.12);
            let mat_l = if is_dark { 0.95 } else { 0.99 };
            push_rect_op(
                &mut bufs.draw_ops,
                &mut bufs.rect_floats,
                bounds,
                rot,
                Oklch::new(mat_l, 0.0, 0.0, alpha),
                PHOTO_FRAME_OUTER_RADIUS,
                1.0,
                camera,
            );
            let inner = Rect::new(
                bounds.x + pad,
                bounds.y + pad,
                (bounds.width - pad * 2.0).max(1.0),
                (bounds.height - pad * 2.0).max(1.0),
            );
            let inner_radius = (PHOTO_FRAME_OUTER_RADIUS - pad as f32).max(4.0);
            (inner, inner_radius, 0)
        }
    }
}
