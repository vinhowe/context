use super::{CanvasFrameView, CanvasHandle, slice_ptr_len, with_handle};
use canvas_engine::MediaAssetStatus;
use canvas_math::Vec2;
use core::ffi::{CStr, c_char};
use core::ptr;
use std::ffi::CString;
use std::panic::{AssertUnwindSafe, catch_unwind};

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
        let frame = h.engine.prepare_frame(Vec2::new(viewport_w, viewport_h));
        let (rect_ptr, rect_float_len) = slice_ptr_len(frame.rect_floats);
        let (ink_ptr, ink_float_len) = slice_ptr_len(frame.ink_floats);
        let (draw_op_ptr, draw_op_float_len) = slice_ptr_len(frame.draw_ops);
        let (glyph_ptr, glyph_float_len) = slice_ptr_len(frame.glyph_floats);
        let (slug_curve_ptr, slug_curve_float_len) = slice_ptr_len(frame.slug_curves);
        let (slug_band_ptr, slug_band_u32_len) = slice_ptr_len(frame.slug_bands);
        let (image_quad_ptr, image_quad_float_len) = slice_ptr_len(frame.image_quad_floats);
        let slug_epoch = frame.slug_epoch;
        let image_assets_epoch = frame.image_assets_epoch;
        let active_col = h.engine.prefs.active_color().to_extended_linear_srgb();
        CanvasFrameView {
            origin_x: h.engine.camera.origin.x,
            origin_y: h.engine.camera.origin.y,
            zoom: h.engine.camera.zoom,
            rect_ptr,
            rect_float_len,
            ink_ptr,
            ink_float_len,
            draw_op_ptr,
            draw_op_float_len,
            node_count: h.engine.doc().nodes.len(),
            tool_mode: h.engine.tool_mode.to_u8(),
            eraser_mode: h.engine.prefs.eraser_mode.to_u8(),
            active_pen_width: h.engine.prefs.active_pen_width(),
            active_eraser_radius: h.engine.prefs.active_eraser_radius(),
            active_color_r: active_col.r,
            active_color_g: active_col.g,
            active_color_b: active_col.b,
            active_color_a: active_col.a,
            can_undo: h.engine.undo.can_undo(),
            can_redo: h.engine.undo.can_redo(),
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
        }
    }))
    .unwrap_or_else(|_| CanvasFrameView::empty())
}

/// Update active host device pixel ratio (used by `canvas_inspect_viewport_json`).
#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_dpr(handle: *mut CanvasHandle, dpr: f64) {
    with_handle(handle, |eng| {
        eng.set_dpr(dpr);
    });
}

/// Enable or disable host-backed live HTML widget quads (`ImageAssetKind::WidgetHtml`).
#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_html_in_canvas_enabled(handle: *mut CanvasHandle, enabled: bool) {
    with_handle(handle, |eng| {
        eng.set_html_in_canvas_enabled(enabled);
    });
}

/// Report client-side media blob / PDF page resolution status (`"loading" | "loaded" | "missing" | "error"`).
///
/// # Safety
/// `sha256` and `status` must be null or valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_media_asset_status(
    handle: *mut CanvasHandle,
    sha256: *const c_char,
    has_page_index: bool,
    page_index: u32,
    status: *const c_char,
) {
    if sha256.is_null() || status.is_null() {
        return;
    }
    let Ok(sha) = unsafe { CStr::from_ptr(sha256) }.to_str() else {
        return;
    };
    let Ok(status_raw) = unsafe { CStr::from_ptr(status) }.to_str() else {
        return;
    };
    let Some(parsed) = MediaAssetStatus::parse(status_raw) else {
        return;
    };
    let sha_owned = sha.to_owned();
    let page = has_page_index.then_some(page_index);
    with_handle(handle, |eng| {
        eng.set_media_asset_status(&sha_owned, page, parsed);
    });
}

/// Return the current frame's `ImageAssetDescriptor[]` table as JSON; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_image_assets_json(handle: *mut CanvasHandle) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(eng.scratch().image_assets()).unwrap_or_else(|_| "[]".to_owned())
    });
    if json.is_empty() {
        return CString::new("[]").map_or(ptr::null_mut(), CString::into_raw);
    }
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Return the current frame's `ImageAssetDescriptor[]` metadata without large base64 `data_url`
/// payloads (carrying `data_url_hash` instead so native hosts fetch payloads once on cache miss).
#[unsafe(no_mangle)]
pub extern "C" fn canvas_image_assets_meta_json(handle: *mut CanvasHandle) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        let views: Vec<_> = eng
            .scratch()
            .image_assets()
            .iter()
            .map(canvas_engine::ImageAssetDescriptor::meta_view)
            .collect();
        serde_json::to_string(&views).unwrap_or_else(|_| "[]".to_owned())
    });
    if json.is_empty() {
        return CString::new("[]").map_or(ptr::null_mut(), CString::into_raw);
    }
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Fetch a single descriptor's `data_url` by `texture_id` on cold texture cache miss; returns NULL if absent.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_image_asset_data_url(
    handle: *mut CanvasHandle,
    texture_id: u32,
) -> *mut c_char {
    let url = with_handle(handle, |eng| {
        eng.scratch()
            .image_assets()
            .iter()
            .find(|d| d.texture_id == texture_id)
            .and_then(|d| d.data_url.as_ref().map(|s| s.as_str().to_owned()))
    });
    let Some(s) = url else {
        return ptr::null_mut();
    };
    CString::new(s).map_or(ptr::null_mut(), CString::into_raw)
}

/// Return typed screen-space viewport inspection JSON (`CanvasViewportInspection`); caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_inspect_viewport_json(handle: *mut CanvasHandle) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.inspect_viewport()).unwrap_or_else(|_| "{}".to_owned())
    });
    if json.is_empty() {
        return CString::new("{}").map_or(ptr::null_mut(), CString::into_raw);
    }
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Return the canonical Semantic Tree as JSON for `VoiceOver` accessibility elements; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_semantic_tree_json(handle: *mut CanvasHandle) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.semantic_tree())
            .unwrap_or_else(|_| r#"{"reading_order":[]}"#.to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Deterministic fingerprint of the semantic tree (including quantized camera when non-empty).
#[unsafe(no_mangle)]
pub extern "C" fn canvas_semantic_hash(handle: *mut CanvasHandle) -> u64 {
    with_handle(handle, |eng| eng.semantic_tree_hash())
}

/// Lightweight per-frame overlay presence flags (`1 = widgets`, `2 = selection`, `4 = card editor`).
#[unsafe(no_mangle)]
pub extern "C" fn canvas_frame_overlay_flags(handle: *mut CanvasHandle) -> u32 {
    with_handle(handle, |eng| eng.frame_overlay_flags())
}
