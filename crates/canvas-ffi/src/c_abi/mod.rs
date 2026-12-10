mod generated;
mod macros;
#[cfg(test)]
mod tests;
mod tile_bake;

pub use crate::ffi_bindings;
pub use generated::*;
pub use tile_bake::{CanvasTileBakeView, canvas_prepare_tile_bake_frame};

use canvas_client::CanvasClientCore;
use core::ffi::{CStr, c_char};
use core::ptr;
use std::ffi::CString;
use std::panic::{AssertUnwindSafe, catch_unwind};

/// Opaque C-ABI handle owned by the Swift/Metal shell.
#[derive(Debug)]
pub struct CanvasHandle {
    pub(super) core: CanvasClientCore,
}

impl core::ops::Deref for CanvasHandle {
    type Target = CanvasClientCore;

    fn deref(&self) -> &Self::Target {
        &self.core
    }
}

/// Zero-copy borrowed view over Rust's 48-byte aligned GPU instance buffers.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct CanvasFrameView {
    pub origin_x: f64,
    pub origin_y: f64,
    pub zoom: f64,
    pub rect_ptr: *const f32,
    pub rect_float_len: usize,
    pub ink_ptr: *const f32,
    pub ink_float_len: usize,
    pub draw_op_ptr: *const f32,
    pub draw_op_float_len: usize,
    pub node_count: usize,
    pub tool_mode: u8,
    pub eraser_mode: u8,
    pub active_pen_width: f32,
    pub active_eraser_radius: f32,
    pub active_color_r: f32,
    pub active_color_g: f32,
    pub active_color_b: f32,
    pub active_color_a: f32,
    pub can_undo: bool,
    pub can_redo: bool,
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
    pub anchor_offset_rel_x: f32,
    pub anchor_offset_rel_y: f32,
    pub static_epoch: u64,
    pub static_rect_float_len: usize,
    pub static_ink_float_len: usize,
    pub static_glyph_float_len: usize,
    pub static_image_quad_float_len: usize,
    pub tile_composite_ptr: *const f32,
    pub tile_composite_float_len: usize,
    pub pending_tile_bake_count: usize,
}

impl CanvasFrameView {
    pub(super) const fn empty() -> Self {
        Self {
            origin_x: 0.0,
            origin_y: 0.0,
            zoom: 1.0,
            rect_ptr: ptr::null(),
            rect_float_len: 0,
            ink_ptr: ptr::null(),
            ink_float_len: 0,
            draw_op_ptr: ptr::null(),
            draw_op_float_len: 0,
            node_count: 0,
            tool_mode: 0,
            eraser_mode: 0,
            active_pen_width: 4.0,
            active_eraser_radius: 16.0,
            active_color_r: 0.2,
            active_color_g: 0.4,
            active_color_b: 0.9,
            active_color_a: 1.0,
            can_undo: false,
            can_redo: false,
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
            anchor_offset_rel_x: 0.0,
            anchor_offset_rel_y: 0.0,
            static_epoch: 0,
            static_rect_float_len: 0,
            static_ink_float_len: 0,
            static_glyph_float_len: 0,
            static_image_quad_float_len: 0,
            tile_composite_ptr: ptr::null(),
            tile_composite_float_len: 0,
            pending_tile_bake_count: 0,
        }
    }
}

pub(super) const fn slice_ptr_len<T>(slice: &[T]) -> (*const T, usize) {
    if slice.is_empty() {
        (ptr::null(), 0)
    } else {
        (slice.as_ptr(), slice.len())
    }
}

pub(super) fn with_handle<R: Default>(
    handle: *mut CanvasHandle,
    f: impl FnOnce(&mut CanvasClientCore) -> R,
) -> R {
    if handle.is_null() {
        return R::default();
    }
    catch_unwind(AssertUnwindSafe(|| {
        let h = unsafe { &mut *handle };
        f(&mut h.core)
    }))
    .unwrap_or_default()
}

pub(super) unsafe fn str_from_c<'a>(ptr: *const c_char) -> Option<&'a str> {
    if ptr.is_null() {
        return None;
    }
    unsafe { CStr::from_ptr(ptr) }.to_str().ok()
}

pub(super) fn to_c_string(s: &str) -> *mut c_char {
    CString::new(s).map_or(ptr::null_mut(), CString::into_raw)
}

pub(super) unsafe fn to_c_bytes(bytes: Vec<u8>, out_len: *mut usize) -> *mut u8 {
    if bytes.is_empty() || out_len.is_null() {
        return ptr::null_mut();
    }
    let mut boxed = bytes.into_boxed_slice();
    let len = boxed.len();
    let ptr = boxed.as_mut_ptr();
    core::mem::forget(boxed);
    unsafe { *out_len = len };
    ptr
}

/// Create a new heap-allocated `CanvasHandle` owned by the caller until `canvas_destroy`.
///
/// # Safety
/// `board_id` may be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_create(board_id: *const c_char) -> *mut CanvasHandle {
    catch_unwind(AssertUnwindSafe(|| {
        let id = if board_id.is_null() {
            "home".to_owned()
        } else {
            unsafe { CStr::from_ptr(board_id) }
                .to_string_lossy()
                .into_owned()
        };
        Box::into_raw(Box::new(CanvasHandle {
            core: CanvasClientCore::new(id),
        }))
    }))
    .unwrap_or(ptr::null_mut())
}

/// Free a `CanvasHandle` allocated by `canvas_create`.
///
/// # Safety
/// `handle` must be null or a pointer returned by `canvas_create` not yet destroyed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_destroy(handle: *mut CanvasHandle) {
    if handle.is_null() {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| {
        drop(unsafe { Box::from_raw(handle) });
    }));
}

/// Free a UTF-8 C string returned by `canvas_*` functions.
///
/// # Safety
/// `ptr` must be null or a pointer previously returned by a `canvas_*` function.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_free_string(ptr: *mut c_char) {
    if !ptr.is_null() {
        let _ = catch_unwind(AssertUnwindSafe(|| {
            drop(unsafe { CString::from_raw(ptr) });
        }));
    }
}

/// Free a byte buffer returned by `canvas_export_snapshot_bin` or `canvas_inject_png_cicp_chunk`.
///
/// # Safety
/// `ptr` and `len` must have come from a byte-returning FFI function and not be freed twice.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_free_bytes(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| {
        drop(unsafe { Box::from_raw(ptr::slice_from_raw_parts_mut(ptr, len)) });
    }));
}

/// Return whether the engine currently needs a redraw.
///
/// # Safety
/// `handle` must be null or point to a valid `CanvasHandle`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_needs_redraw(handle: *const CanvasHandle) -> bool {
    if handle.is_null() {
        return false;
    }
    unsafe { &(*handle).core }.engine.needs_redraw()
}

/// Return whether the engine needs a redraw and clear the flag.
///
/// # Safety
/// `handle` must be null or point to a valid `CanvasHandle`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_take_needs_redraw(handle: *mut CanvasHandle) -> bool {
    with_handle(handle, |c| c.engine.take_needs_redraw())
}

/// Prepare flat 48-byte aligned GPU buffers and return a borrowed zero-copy view.
///
/// # Safety
/// `handle` must be null or a valid pointer returned by `canvas_create`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_prepare_frame(
    handle: *mut CanvasHandle,
    viewport_w: f64,
    viewport_h: f64,
) -> CanvasFrameView {
    if handle.is_null() {
        return CanvasFrameView::empty();
    }
    catch_unwind(AssertUnwindSafe(|| {
        let h = unsafe { &mut *handle };
        let frame = h.core.prepare_frame(viewport_w, viewport_h);
        let (rect_ptr, rect_float_len) = slice_ptr_len(frame.rect_floats);
        let (ink_ptr, ink_float_len) = slice_ptr_len(frame.ink_floats);
        let (draw_op_ptr, draw_op_float_len) = slice_ptr_len(frame.draw_ops);
        let (glyph_ptr, glyph_float_len) = slice_ptr_len(frame.glyph_floats);
        let (slug_curve_ptr, slug_curve_float_len) = slice_ptr_len(frame.slug_curves);
        let (slug_band_ptr, slug_band_u32_len) = slice_ptr_len(frame.slug_bands);
        let (image_quad_ptr, image_quad_float_len) = slice_ptr_len(frame.image_quad_floats);
        let (tile_composite_ptr, tile_composite_float_len) =
            slice_ptr_len(frame.tile_composite_floats);
        let slug_epoch = frame.slug_epoch;
        let image_assets_epoch = frame.image_assets_epoch;
        let anchor_offset_rel = frame.anchor_offset_rel;
        let static_epoch = frame.static_epoch;
        let static_rect_float_len = frame.static_rect_floats;
        let static_ink_float_len = frame.static_ink_floats;
        let static_glyph_float_len = frame.static_glyph_floats;
        let static_image_quad_float_len = frame.static_image_quad_floats;
        let eng = h.core.engine();
        let pending_tile_bake_count = eng.pending_tile_bake_count();
        let active_col = eng
            .prefs
            .active_color()
            .adapt_for_theme(eng.is_dark)
            .to_linear_srgb_in_display_p3();
        CanvasFrameView {
            origin_x: eng.camera.origin.x,
            origin_y: eng.camera.origin.y,
            zoom: eng.camera.zoom,
            rect_ptr,
            rect_float_len,
            ink_ptr,
            ink_float_len,
            draw_op_ptr,
            draw_op_float_len,
            node_count: eng.doc().nodes.len(),
            tool_mode: eng.tool_mode.to_u8(),
            eraser_mode: eng.prefs.eraser_mode.to_u8(),
            active_pen_width: eng.prefs.active_pen_width(),
            active_eraser_radius: eng.prefs.active_eraser_radius(),
            active_color_r: active_col.r,
            active_color_g: active_col.g,
            active_color_b: active_col.b,
            active_color_a: active_col.a,
            can_undo: eng.undo.can_undo(),
            can_redo: eng.undo.can_redo(),
            glyph_ptr,
            glyph_float_len,
            slug_curve_ptr,
            slug_curve_float_len,
            slug_band_ptr,
            slug_band_u32_len,
            slug_epoch,
            image_quad_ptr,
            image_quad_float_len,
            image_assets_epoch,
            anchor_offset_rel_x: anchor_offset_rel[0],
            anchor_offset_rel_y: anchor_offset_rel[1],
            static_epoch,
            static_rect_float_len,
            static_ink_float_len,
            static_glyph_float_len,
            static_image_quad_float_len,
            tile_composite_ptr,
            tile_composite_float_len,
            pending_tile_bake_count,
        }
    }))
    .unwrap_or_else(|_| CanvasFrameView::empty())
}

/// Zero-allocation 120Hz 3D toolbar spring step & 24-float GPU instance packer.
///
/// # Safety
/// `spring_21`, `slot_10`, `ptr_9`, and `out_24` must be valid pointers for 21, 10, 9, and 24 `f32`s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_toolbar3d_step_and_pack(
    spring_21: *mut f32,
    slot_10: *const f32,
    ptr_9: *const f32,
    dt: f32,
    out_24: *mut f32,
) -> bool {
    if spring_21.is_null() || slot_10.is_null() || ptr_9.is_null() || out_24.is_null() {
        return false;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let spring = unsafe { &mut *spring_21.cast::<[f32; 21]>() };
        let slot = unsafe { &*slot_10.cast::<[f32; 10]>() };
        let ptr = unsafe { &*ptr_9.cast::<[f32; 9]>() };
        let out = unsafe { &mut *out_24.cast::<[f32; 24]>() };
        canvas_client::step_and_pack_toolbar_icon_flat(spring, slot, ptr, dt, out)
    }))
    .unwrap_or(false)
}

/// Zero-allocation 120Hz 3D Context logo spring step & 24-float GPU instance packer.
///
/// # Safety
/// `spring_18`, `input_12`, and `out_24` must be valid pointers for 18, 12, and 24 `f32`s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_logo3d_step_and_pack(
    spring_18: *mut f32,
    input_12: *const f32,
    dt: f32,
    out_24: *mut f32,
) -> bool {
    if spring_18.is_null() || input_12.is_null() || out_24.is_null() {
        return false;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let spring = unsafe { &mut *spring_18.cast::<[f32; 18]>() };
        let input = unsafe { &*input_12.cast::<[f32; 12]>() };
        let out = unsafe { &mut *out_24.cast::<[f32; 24]>() };
        canvas_client::step_and_pack_logo_3d_flat(spring, input, dt, out)
    }))
    .unwrap_or(false)
}
