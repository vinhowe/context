//! C-ABI zero-copy tile-bake frame view for the Sparse Quadtree Tile Pyramid.

use super::{CanvasHandle, CanvasTileBakeView, slice_ptr_len};
use std::panic::{AssertUnwindSafe, catch_unwind};

/// Prepare flat GPU buffers for baking pending tile `bake_idx` (`0..pending_tile_bake_count`).
///
/// # Safety
/// `handle` must be null or a valid pointer returned by `canvas_create`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_prepare_tile_bake_frame(
    handle: *mut CanvasHandle,
    bake_idx: usize,
) -> CanvasTileBakeView {
    if handle.is_null() {
        return CanvasTileBakeView::empty();
    }
    catch_unwind(AssertUnwindSafe(|| {
        let h = unsafe { &mut *handle };
        let Some(frame) = h.core.engine.prepare_tile_bake_frame(bake_idx) else {
            return CanvasTileBakeView::empty();
        };
        let (rect_ptr, rect_float_len) = slice_ptr_len(frame.rect_floats);
        let (ink_ptr, ink_float_len) = slice_ptr_len(frame.ink_floats);
        let (draw_op_ptr, draw_op_float_len) = slice_ptr_len(frame.draw_ops);
        let (glyph_ptr, glyph_float_len) = slice_ptr_len(frame.glyph_floats);
        let (slug_curve_ptr, slug_curve_float_len) = slice_ptr_len(frame.slug_curves);
        let (slug_band_ptr, slug_band_u32_len) = slice_ptr_len(frame.slug_bands);
        let (image_quad_ptr, image_quad_float_len) = slice_ptr_len(frame.image_quad_floats);
        let (tile_composite_ptr, tile_composite_float_len) =
            slice_ptr_len(frame.tile_composite_floats);
        CanvasTileBakeView {
            valid: true,
            layer: u32::from(frame.layer),
            tile_px: frame.tile_px,
            origin_x: frame.origin_x,
            origin_y: frame.origin_y,
            viewport_w: frame.viewport_w,
            viewport_h: frame.viewport_h,
            zoom: frame.zoom,
            dpr: frame.dpr,
            is_dark: frame.is_dark,
            rect_ptr,
            rect_float_len,
            ink_ptr,
            ink_float_len,
            draw_op_ptr,
            draw_op_float_len,
            glyph_ptr,
            glyph_float_len,
            slug_curve_ptr,
            slug_curve_float_len,
            slug_band_ptr,
            slug_band_u32_len,
            slug_epoch: frame.slug_epoch,
            image_quad_ptr,
            image_quad_float_len,
            image_assets_epoch: frame.image_assets_epoch,
            tile_composite_ptr,
            tile_composite_float_len,
        }
    }))
    .unwrap_or_else(|_| CanvasTileBakeView::empty())
}
