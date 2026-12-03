mod actions;
mod editing;
mod frame;
mod media;
mod sync;
#[cfg(test)]
mod tests;
mod widgets_media;

pub use actions::*;
pub use editing::*;
pub use frame::*;
pub use media::*;
pub use sync::*;
pub use widgets_media::*;

use canvas_engine::{CanvasEngine, InputModality, ToolMode};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{BoardId, EraserMode, InputEvent, StylusSample};
use core::ffi::{CStr, c_char};
use core::ptr;
use std::ffi::CString;
use std::panic::{AssertUnwindSafe, catch_unwind};

/// Opaque C-ABI handle owned by the Swift/Metal shell.
#[derive(Debug)]
pub struct CanvasHandle {
    pub(super) engine: CanvasEngine,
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

#[expect(
    clippy::cast_possible_truncation,
    reason = "finite ms timestamp fits i64"
)]
pub(super) fn make_sample(x: f64, y: f64, ts_ms: f64, pressure: f32) -> StylusSample {
    StylusSample {
        screen: Vec2::new(x, y),
        timestamp_ms: if ts_ms.is_finite() { ts_ms as i64 } else { 0 },
        pressure,
        tilt_x: 0.0,
        tilt_y: 0.0,
        is_predicted: false,
    }
}

pub(super) fn with_handle<R: Default>(
    handle: *mut CanvasHandle,
    f: impl FnOnce(&mut CanvasEngine) -> R,
) -> R {
    if handle.is_null() {
        return R::default();
    }
    catch_unwind(AssertUnwindSafe(|| {
        let h = unsafe { &mut *handle };
        f(&mut h.engine)
    }))
    .unwrap_or_default()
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
            engine: CanvasEngine::new(BoardId(id)),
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

#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_tool_mode(handle: *mut CanvasHandle, mode: u8) {
    with_handle(handle, |eng| {
        eng.set_tool_mode(ToolMode::from_u8(mode));
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_primary_input_coarse(handle: *mut CanvasHandle, coarse: bool) {
    with_handle(handle, |eng| {
        eng.set_input_modality(if coarse {
            InputModality::Coarse
        } else {
            InputModality::Fine
        });
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_theme_dark(handle: *mut CanvasHandle, is_dark: bool) {
    with_handle(handle, |eng| {
        eng.set_theme_dark(is_dark);
    });
}

/// Register raw TrueType/OpenType font bytes into the engine's shared font registry.
///
/// # Safety
/// `handle` must be null or valid; `key` must be null or NUL-terminated UTF-8;
/// `bytes_ptr` must be valid for `bytes_len` bytes when non-null and `bytes_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_register_font(
    handle: *mut CanvasHandle,
    key: *const c_char,
    bytes_ptr: *const u8,
    bytes_len: usize,
) -> bool {
    if key.is_null() || bytes_ptr.is_null() || bytes_len == 0 {
        return false;
    }
    with_handle(handle, |eng| {
        let key_str = unsafe { CStr::from_ptr(key) }
            .to_string_lossy()
            .into_owned();
        let bytes = unsafe { core::slice::from_raw_parts(bytes_ptr, bytes_len) }.to_vec();
        eng.register_font(key_str, bytes)
    })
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
    let eng = unsafe { &(*handle).engine };
    eng.needs_redraw()
}

/// Return whether the engine needs a redraw and clear the flag.
///
/// # Safety
/// `handle` must be null or point to a valid `CanvasHandle`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_take_needs_redraw(handle: *mut CanvasHandle) -> bool {
    with_handle(handle, canvas_engine::CanvasEngine::take_needs_redraw)
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_toggle_eraser(handle: *mut CanvasHandle) -> u8 {
    with_handle(handle, |eng| eng.toggle_eraser().to_u8())
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_toggle_previous_tool(handle: *mut CanvasHandle) -> u8 {
    with_handle(handle, |eng| eng.toggle_previous_tool().to_u8())
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_select_pen_preset(handle: *mut CanvasHandle, index: u8) {
    with_handle(handle, |eng| eng.prefs.select_pen_preset(index));
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_pen_preset_width(handle: *mut CanvasHandle, index: u8, width: f32) {
    with_handle(handle, |eng| eng.prefs.set_pen_preset_width(index, width));
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_select_eraser_preset(handle: *mut CanvasHandle, index: u8) {
    with_handle(handle, |eng| eng.prefs.select_eraser_preset(index));
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_eraser_preset_radius(
    handle: *mut CanvasHandle,
    index: u8,
    radius: f32,
) {
    with_handle(handle, |eng| {
        eng.prefs.set_eraser_preset_radius(index, radius);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_eraser_mode(handle: *mut CanvasHandle, mode: u8) {
    with_handle(handle, |eng| {
        eng.prefs.eraser_mode = EraserMode::from_u8(mode);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_select_color(handle: *mut CanvasHandle, index: usize) {
    with_handle(handle, |eng| eng.prefs.select_color(index));
}

pub(super) fn sanitize_oklch(l: f32, c: f32, h: f32, a: f32) -> Option<Oklch> {
    if !(l.is_finite() && c.is_finite() && h.is_finite() && a.is_finite()) {
        return None;
    }
    Some(Oklch::new(
        l.clamp(0.0, 1.0),
        c.clamp(0.0, 1.0),
        h.rem_euclid(360.0),
        a.clamp(0.0, 1.0),
    ))
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_add_color_oklch(
    handle: *mut CanvasHandle,
    l: f32,
    c: f32,
    h: f32,
) -> usize {
    with_handle(handle, |eng| {
        let Some(clean) = sanitize_oklch(l, c, h, 1.0) else {
            return eng.prefs.active_color_index;
        };
        eng.prefs.add_color(clean)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_pan(handle: *mut CanvasHandle, dx: f64, dy: f64) {
    with_handle(handle, |eng| {
        eng.handle_input(&InputEvent::Pan {
            delta: Vec2::new(dx, dy),
        });
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_zoom(
    handle: *mut CanvasHandle,
    anchor_x: f64,
    anchor_y: f64,
    factor: f64,
) {
    with_handle(handle, |eng| {
        eng.handle_input(&InputEvent::Zoom {
            screen_anchor: Vec2::new(anchor_x, anchor_y),
            factor,
        });
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_reset_camera(handle: *mut CanvasHandle) {
    with_handle(handle, CanvasEngine::reset_camera);
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_pointer_down(
    handle: *mut CanvasHandle,
    x: f64,
    y: f64,
    ts_ms: f64,
    pressure: f32,
) {
    with_handle(handle, |eng| {
        eng.handle_input(&InputEvent::PointerDown(make_sample(x, y, ts_ms, pressure)));
    });
}

/// Feed a flat batch of coalesced stylus samples packed as `[x, y, ts_ms, pressure, ...]`.
///
/// # Safety
/// If `len > 0`, `packed_xy_ts_p` must point to `len` readable `f64` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_pointer_move_batch(
    handle: *mut CanvasHandle,
    packed_xy_ts_p: *const f64,
    len: usize,
) {
    if packed_xy_ts_p.is_null() || len < 4 {
        return;
    }
    with_handle(handle, |eng| {
        let slice = unsafe { core::slice::from_raw_parts(packed_xy_ts_p, len) };
        let mut samples = Vec::with_capacity(len / 4);
        for chunk in slice.chunks_exact(4) {
            if let [x, y, ts_ms, pressure] = *chunk {
                #[expect(clippy::cast_possible_truncation, reason = "stylus pressure is f32")]
                samples.push(make_sample(x, y, ts_ms, pressure as f32));
            }
        }
        if !samples.is_empty() {
            eng.handle_input(&InputEvent::PointerMove(samples));
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_pointer_up(
    handle: *mut CanvasHandle,
    x: f64,
    y: f64,
    ts_ms: f64,
    pressure: f32,
) {
    with_handle(handle, |eng| {
        eng.handle_input(&InputEvent::PointerUp(make_sample(x, y, ts_ms, pressure)));
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_pointer_cancel(handle: *mut CanvasHandle) {
    with_handle(handle, |eng| {
        eng.handle_input(&InputEvent::PointerCancel);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_create_card_centered(
    handle: *mut CanvasHandle,
    viewport_w: f64,
    viewport_h: f64,
) -> bool {
    with_handle(handle, |eng| {
        let count = eng.doc().nodes.len();
        let stagger = f64::from(u32::try_from(count % 5).unwrap_or(0)) * 24.0;
        let center = eng
            .camera
            .screen_to_world(Vec2::new(viewport_w * 0.5, viewport_h * 0.5));
        let bounds = Rect::new(
            center.x - 150.0 + stagger,
            center.y - 75.0 + stagger,
            300.0,
            150.0,
        );
        if let Ok(id) = eng.create_card(bounds, "") {
            eng.selection.clear();
            eng.selection.insert(id.clone());
            let _ = eng.begin_editing_node(&id);
            true
        } else {
            false
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_undo(handle: *mut CanvasHandle) -> bool {
    with_handle(handle, CanvasEngine::undo)
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_redo(handle: *mut CanvasHandle) -> bool {
    with_handle(handle, CanvasEngine::redo)
}

/// Free a UTF-8 C string returned by `canvas_*_json` functions.
///
/// # Safety
/// `ptr` must be null or a pointer previously returned by a `canvas_*_json` function.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_free_string(ptr: *mut c_char) {
    if !ptr.is_null() {
        let _ = catch_unwind(AssertUnwindSafe(|| {
            drop(unsafe { CString::from_raw(ptr) });
        }));
    }
}

/// Free a byte buffer returned by `canvas_export_snapshot_bin`.
///
/// # Safety
/// `ptr` and `len` must have come from `canvas_export_snapshot_bin` and not be freed twice.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_free_bytes(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    let _ = unsafe { Vec::from_raw_parts(ptr, len, len) };
}

pub(super) fn optional_cstr(ptr: *const c_char) -> Option<String> {
    if ptr.is_null() {
        None
    } else {
        Some(
            unsafe { CStr::from_ptr(ptr) }
                .to_str()
                .unwrap_or("")
                .to_owned(),
        )
    }
}
