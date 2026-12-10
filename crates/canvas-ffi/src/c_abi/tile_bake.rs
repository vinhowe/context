//! C-ABI zero-copy tile-bake frame view for the Sparse Quadtree Tile Pyramid.

use super::{CanvasHandle, slice_ptr_len};
use core::ptr;
use std::panic::{AssertUnwindSafe, catch_unwind};

/// Zero-copy borrowed view over Rust's staging GPU buffers for baking one `512×512` tile layer.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct CanvasTileBakeView {
    pub valid: bool,
    pub layer: u32,
    pub tile_px: u32,
    pub origin_x: f64,
    pub origin_y: f64,
    pub viewport_w: f32,
    pub viewport_h: f32,
    pub zoom: f32,
    pub dpr: f32,
    pub is_dark: bool,
    pub rect_ptr: *const f32,
    pub rect_float_len: usize,
    pub ink_ptr: *const f32,
    pub ink_float_len: usize,
    pub draw_op_ptr: *const f32,
    pub draw_op_float_len: usize,
    pub glyph_ptr: *const f32,
    pub glyph_float_len: usize,
    pub slug_curve_ptr: *const f32,
    pub slug_curve_float_len: usize,
    pub slug_band_ptr: *const u32,
    pub slug_band_u32_len: usize,
    pub slug_epoch: u64,
    pub image_quad_ptr: *const f32,
    pub image_quad_float_len: usize,
    pub image_assets_epoch: u64,
    pub tile_composite_ptr: *const f32,
    pub tile_composite_float_len: usize,
}

impl CanvasTileBakeView {
    #[must_use]
    pub const fn empty() -> Self {
        Self {
            valid: false,
            layer: 0,
            tile_px: 0,
            origin_x: 0.0,
            origin_y: 0.0,
            viewport_w: 0.0,
            viewport_h: 0.0,
            zoom: 1.0,
            dpr: 1.0,
            is_dark: false,
            rect_ptr: ptr::null(),
            rect_float_len: 0,
            ink_ptr: ptr::null(),
            ink_float_len: 0,
            draw_op_ptr: ptr::null(),
            draw_op_float_len: 0,
            glyph_ptr: ptr::null(),
            glyph_float_len: 0,
            slug_curve_ptr: ptr::null(),
            slug_curve_float_len: 0,
            slug_band_ptr: ptr::null(),
            slug_band_u32_len: 0,
            slug_epoch: 0,
            image_quad_ptr: ptr::null(),
            image_quad_float_len: 0,
            image_assets_epoch: 0,
            tile_composite_ptr: ptr::null(),
            tile_composite_float_len: 0,
        }
    }
}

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
