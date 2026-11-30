use canvas_engine::{
    ActionId, CanvasEngine, InkOcrResult, InputModality, InvocationSource, KeyPress,
    MediaAssetStatus, ToolMode, WidgetCreateSpec,
};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{
    BlobHash, BoardId, ClientId, ClientKind, Command, ConnectorCap, EraserMode, InputEvent,
    MediaSource, Node, NodeId, NodeKind, StylusSample, SyncServerMsg, TextAlign, TextFont,
    TextSizing,
};
use canvas_sync::Utf16Splice;
use core::ffi::{CStr, c_char};
use core::ptr;
use std::collections::BTreeMap;
use std::ffi::CString;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicU64, Ordering};

/// Opaque C-ABI handle owned by the Swift/Metal shell.
#[derive(Debug)]
pub struct CanvasHandle {
    engine: CanvasEngine,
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
    const fn empty() -> Self {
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

const fn slice_ptr_len<T>(slice: &[T]) -> (*const T, usize) {
    if slice.is_empty() {
        (ptr::null(), 0)
    } else {
        (slice.as_ptr(), slice.len())
    }
}

#[allow(clippy::cast_possible_truncation)]
fn make_sample(x: f64, y: f64, ts_ms: f64, pressure: f32) -> StylusSample {
    StylusSample {
        screen: Vec2::new(x, y),
        timestamp_ms: if ts_ms.is_finite() { ts_ms as i64 } else { 0 },
        pressure,
        tilt_x: 0.0,
        tilt_y: 0.0,
        is_predicted: false,
    }
}

fn with_handle<R: Default>(handle: *mut CanvasHandle, f: impl FnOnce(&mut CanvasEngine) -> R) -> R {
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

fn sanitize_oklch(l: f32, c: f32, h: f32, a: f32) -> Option<Oklch> {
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
                #[allow(clippy::cast_possible_truncation)]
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
        #[allow(clippy::cast_precision_loss)]
        let stagger = ((count % 5) as f64) * 24.0;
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

/// Dispatch a JSON-encoded `Command` through `CanvasEngine::dispatch`.
///
/// # Safety
/// `handle` must be null or valid; `command_json` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_dispatch_json(
    handle: *mut CanvasHandle,
    command_json: *const c_char,
) -> bool {
    if command_json.is_null() {
        return false;
    }
    let Ok(raw) = unsafe { CStr::from_ptr(command_json) }.to_str() else {
        return false;
    };
    with_handle(handle, |eng| {
        let Ok(cmd) = serde_json::from_str::<Command>(raw) else {
            return false;
        };
        eng.dispatch(&cmd).is_ok()
    })
}

/// Return JSON-encoded fuzzy-matched action descriptors; caller frees with `canvas_free_string`.
///
/// # Safety
/// `query` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_search_actions_json(
    handle: *mut CanvasHandle,
    query: *const c_char,
    is_apple: bool,
) -> *mut c_char {
    let q = if query.is_null() {
        ""
    } else {
        unsafe { CStr::from_ptr(query) }.to_str().unwrap_or("")
    };
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.search_actions(q, is_apple)).unwrap_or_else(|_| "[]".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Execute a registered action by key (`0=ignored, 1=handled, 2=open_palette, 3=export_trace, 4=edit_connector_label`).
///
/// # Safety
/// `action_id` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_run_action(
    handle: *mut CanvasHandle,
    action_id: *const c_char,
    viewport_w: f64,
    viewport_h: f64,
) -> u8 {
    if action_id.is_null() {
        return 0;
    }
    let key = unsafe { CStr::from_ptr(action_id) }.to_str().unwrap_or("");
    let Some(id) = ActionId::from_key(key) else {
        return 0;
    };
    with_handle(handle, |eng| {
        eng.run_action(id, Vec2::new(viewport_w, viewport_h))
            .to_u8()
    })
}

/// Execute a registered action with an `InvocationSource` (`0=shortcut, 1=palette, 2=menu, 3=toolbar`),
/// returning JSON `ActionOutcome` (including optional Feedback Delta `toast`); caller frees with `canvas_free_string`.
///
/// # Safety
/// `action_id` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_run_action_with_source_json(
    handle: *mut CanvasHandle,
    action_id: *const c_char,
    source: u8,
    viewport_w: f64,
    viewport_h: f64,
) -> *mut c_char {
    let fallback = r#"{"effect":"ignored","handled":false,"toast":null}"#;
    if action_id.is_null() {
        return CString::new(fallback).map_or(ptr::null_mut(), CString::into_raw);
    }
    let key = unsafe { CStr::from_ptr(action_id) }.to_str().unwrap_or("");
    let Some(id) = ActionId::from_key(key) else {
        return CString::new(fallback).map_or(ptr::null_mut(), CString::into_raw);
    };
    let json = with_handle(handle, |eng| {
        let out = eng.execute_action_with_source(
            id,
            Vec2::new(viewport_w, viewport_h),
            InvocationSource::from_u8(source),
        );
        serde_json::to_string(&out).unwrap_or_else(|_| fallback.to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Resolve and execute a normalized hardware key-down, returning JSON `KeyOutcome`
/// (including optional Feedback Delta `toast`); caller frees with `canvas_free_string`.
///
/// # Safety
/// `key` and `code` must be null or valid NUL-terminated UTF-8 C strings.
#[allow(clippy::too_many_arguments, clippy::cast_possible_truncation)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_handle_key_down_json(
    handle: *mut CanvasHandle,
    key: *const c_char,
    code: *const c_char,
    mods: u8,
    now_ms: f64,
    viewport_w: f64,
    viewport_h: f64,
) -> *mut c_char {
    let fallback =
        r#"{"handled":false,"effect":"ignored","action_id":null,"space_pan":null,"toast":null}"#;
    let key_s = if key.is_null() {
        ""
    } else {
        unsafe { CStr::from_ptr(key) }.to_str().unwrap_or("")
    };
    let code_s = if code.is_null() {
        ""
    } else {
        unsafe { CStr::from_ptr(code) }.to_str().unwrap_or("")
    };
    let ts = if now_ms.is_finite() { now_ms as i64 } else { 0 };
    let json = with_handle(handle, |eng| {
        let out = eng.handle_key_down(
            &KeyPress {
                key: key_s,
                code: code_s,
                mods,
                now_ms: ts,
            },
            Vec2::new(viewport_w, viewport_h),
        );
        serde_json::to_string(&out).unwrap_or_else(|_| fallback.to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Resolve and execute a normalized hardware key-down (`0=ignored, 1=handled, 2=open_palette, 3=export_trace, 4=space_pan_on, 6=edit_connector_label`).
///
/// # Safety
/// `key` and `code` must be null or valid NUL-terminated UTF-8 C strings.
#[allow(clippy::too_many_arguments, clippy::cast_possible_truncation)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_handle_key_down(
    handle: *mut CanvasHandle,
    key: *const c_char,
    code: *const c_char,
    mods: u8,
    now_ms: f64,
    viewport_w: f64,
    viewport_h: f64,
) -> u8 {
    let key_s = if key.is_null() {
        ""
    } else {
        unsafe { CStr::from_ptr(key) }.to_str().unwrap_or("")
    };
    let code_s = if code.is_null() {
        ""
    } else {
        unsafe { CStr::from_ptr(code) }.to_str().unwrap_or("")
    };
    let ts = if now_ms.is_finite() { now_ms as i64 } else { 0 };
    with_handle(handle, |eng| {
        let out = eng.handle_key_down(
            &KeyPress {
                key: key_s,
                code: code_s,
                mods,
                now_ms: ts,
            },
            Vec2::new(viewport_w, viewport_h),
        );
        if out.space_pan == Some(true) {
            return 4;
        }
        match out.effect {
            "handled" => 1,
            "open_palette" => 2,
            "export_trace" => 3,
            "edit_connector_label" => 6,
            _ => 0,
        }
    })
}

/// Handle hardware key-up for spring-loaded tool/pan holds (`0=ignored, 1=handled, 5=space_pan_off`).
///
/// # Safety
/// `code` must be null or a valid NUL-terminated UTF-8 C string.
#[allow(clippy::cast_possible_truncation)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_handle_key_up(
    handle: *mut CanvasHandle,
    code: *const c_char,
    now_ms: f64,
) -> u8 {
    let code_s = if code.is_null() {
        ""
    } else {
        unsafe { CStr::from_ptr(code) }.to_str().unwrap_or("")
    };
    let ts = if now_ms.is_finite() { now_ms as i64 } else { 0 };
    with_handle(handle, |eng| {
        let out = eng.handle_key_up(code_s, ts);
        if out.space_pan == Some(false) {
            return 5;
        }
        u8::from(out.handled)
    })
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

/// Set the client identity used for globally unique node/op IDs and sync `Hello`.
///
/// # Safety
/// `client_id`, `display_name`, and `client_kind` must be null or valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_client_identity(
    handle: *mut CanvasHandle,
    client_id: *const c_char,
    display_name: *const c_char,
    client_kind: *const c_char,
) {
    let cid = if client_id.is_null() {
        "ipad".to_owned()
    } else {
        unsafe { CStr::from_ptr(client_id) }
            .to_string_lossy()
            .into_owned()
    };
    let name = if display_name.is_null() {
        "iPad".to_owned()
    } else {
        unsafe { CStr::from_ptr(display_name) }
            .to_string_lossy()
            .into_owned()
    };
    let kind = if client_kind.is_null() {
        ClientKind::Ipad
    } else {
        let raw = unsafe { CStr::from_ptr(client_kind) }.to_string_lossy();
        ClientKind::parse(&raw)
    };
    with_handle(handle, |eng| {
        eng.set_client_identity(ClientId(cid), name, kind);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_sync_connected(handle: *mut CanvasHandle) {
    with_handle(handle, CanvasEngine::sync_connected);
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_sync_disconnected(handle: *mut CanvasHandle) {
    with_handle(handle, CanvasEngine::sync_disconnected);
}

/// Drain outbound sync protocol messages as a JSON array; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_drain_sync_outbox_json(handle: *mut CanvasHandle) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.drain_sync_outbox()).unwrap_or_else(|_| "[]".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Feed a JSON-encoded `SyncServerMsg`; returns `true` if redraw is needed.
///
/// # Safety
/// `msg_json` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_receive_sync_msg_json(
    handle: *mut CanvasHandle,
    msg_json: *const c_char,
) -> bool {
    if msg_json.is_null() {
        return false;
    }
    let raw = unsafe { CStr::from_ptr(msg_json) }.to_str().unwrap_or("");
    let Ok(msg) = serde_json::from_str::<SyncServerMsg>(raw) else {
        return false;
    };
    with_handle(handle, |eng| eng.receive_sync_msg(msg))
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_queue_presence(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
    visible: bool,
) {
    let pos = if visible {
        Some(Vec2::new(screen_x, screen_y))
    } else {
        None
    };
    with_handle(handle, |eng| eng.queue_presence_screen(pos));
}

/// Advance remote cursor & ephemeral scene springs (`bit 1 = cursors_moved`, `bit 2 = scene_moved`).
#[unsafe(no_mangle)]
pub extern "C" fn canvas_step_presence(handle: *mut CanvasHandle, dt_secs: f64) -> u8 {
    with_handle(handle, |eng| eng.step_presence(dt_secs).to_bits())
}

/// Return screen-projected remote peers as JSON; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_remote_peers_screen_json(handle: *mut CanvasHandle) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.remote_peers_screen()).unwrap_or_else(|_| "[]".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Hit-test a card at `(screen_x, screen_y)` and enter Focus-Swap editing; returns JSON `EditSessionView | null`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_begin_editing_at(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.begin_editing_at(Vec2::new(screen_x, screen_y)))
            .unwrap_or_else(|_| "null".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_end_editing(handle: *mut CanvasHandle) {
    with_handle(handle, CanvasEngine::end_editing);
}

/// Return active Focus-Swap edit session as JSON (`EditSessionView | null`).
#[unsafe(no_mangle)]
pub extern "C" fn canvas_active_edit_session_json(handle: *mut CanvasHandle) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.active_edit_session()).unwrap_or_else(|_| "null".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Apply a UTF-16 splice from `UITextView` into `Loro` CRDT and queue sync delta.
///
/// # Safety
/// `node_id` and `insert_text` must be null or valid NUL-terminated UTF-8 C strings.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_apply_text_splice(
    handle: *mut CanvasHandle,
    node_id: *const c_char,
    utf16_start: usize,
    utf16_delete_len: usize,
    insert_text: *const c_char,
    next_caret: usize,
) -> bool {
    if node_id.is_null() {
        return false;
    }
    let id = unsafe { CStr::from_ptr(node_id) }.to_str().unwrap_or("");
    let text = if insert_text.is_null() {
        ""
    } else {
        unsafe { CStr::from_ptr(insert_text) }
            .to_str()
            .unwrap_or("")
    };
    with_handle(handle, |eng| {
        eng.apply_text_splice(
            &NodeId(id.to_owned()),
            &Utf16Splice {
                utf16_start,
                utf16_delete_len,
                insert_text: text.to_owned(),
            },
            next_caret,
        )
    })
}

/// Return visible cards with Rust-laid-out Markdown + LaTeX runs as JSON; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_visible_cards_json(
    handle: *mut CanvasHandle,
    viewport_w: f64,
    viewport_h: f64,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.visible_rendered_cards(Vec2::new(viewport_w, viewport_h)))
            .unwrap_or_else(|_| "[]".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_update_hover_screen(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
) {
    with_handle(handle, |eng| {
        eng.update_hover_screen(Vec2::new(screen_x, screen_y));
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_select_pointer_down(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
    shift: bool,
) {
    with_handle(handle, |eng| {
        eng.select_pointer_down(Vec2::new(screen_x, screen_y), shift);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_select_pointer_move(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
    shift: bool,
) {
    with_handle(handle, |eng| {
        eng.select_pointer_move(Vec2::new(screen_x, screen_y), shift);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_select_pointer_up(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
) {
    with_handle(handle, |eng| {
        eng.select_pointer_up(Vec2::new(screen_x, screen_y));
    });
}

/// Return current selection box, handles, hover outline, marquee, & snap guides as JSON; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_selection_overlay_json(handle: *mut CanvasHandle) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.selection_overlay()).unwrap_or_else(|_| "{}".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Set the typography voice (`"serif" | "sans" | "rounded" | "sketch" | "mono"`) on selected cards/loose text.
///
/// # Safety
/// `font` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_selection_font(handle: *mut CanvasHandle, font: *const c_char) {
    if font.is_null() {
        return;
    }
    let raw = unsafe { CStr::from_ptr(font) }.to_str().unwrap_or("serif");
    let parsed = match raw {
        "sans" => TextFont::Sans,
        "rounded" => TextFont::Rounded,
        "sketch" => TextFont::Sketch,
        "mono" => TextFont::Mono,
        _ => TextFont::Serif,
    };
    with_handle(handle, |eng| eng.set_selection_font(parsed));
}

/// Set the horizontal alignment (`"left" | "center" | "right"`) on selected cards/loose text.
///
/// # Safety
/// `align` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_selection_align(
    handle: *mut CanvasHandle,
    align: *const c_char,
) {
    if align.is_null() {
        return;
    }
    let raw = unsafe { CStr::from_ptr(align) }.to_str().unwrap_or("left");
    let parsed = match raw {
        "center" => TextAlign::Center,
        "right" => TextAlign::Right,
        _ => TextAlign::Left,
    };
    with_handle(handle, |eng| eng.set_selection_align(parsed));
}

/// Set the Figma text sizing mode (`"auto_width" | "auto_height" | "fixed"`) on selected cards/loose text.
///
/// # Safety
/// `sizing` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_selected_text_sizing(
    handle: *mut CanvasHandle,
    sizing: *const c_char,
) {
    if sizing.is_null() {
        return;
    }
    let raw = unsafe { CStr::from_ptr(sizing) }.to_str().unwrap_or("");
    let parsed = match raw {
        "auto_width" => TextSizing::AutoWidth,
        "auto_height" => TextSizing::AutoHeight,
        "fixed" => TextSizing::Fixed,
        _ => return,
    };
    with_handle(handle, |eng| eng.set_selected_text_sizing(parsed));
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_selected_text_size(handle: *mut CanvasHandle, size_px: f64) {
    with_handle(handle, |eng| eng.set_selected_text_size(size_px));
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_adjust_selection_font_size(handle: *mut CanvasHandle, delta_px: f64) {
    with_handle(handle, |eng| eng.adjust_selection_font_size(delta_px));
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_selection_ink_color(
    handle: *mut CanvasHandle,
    l: f32,
    c: f32,
    h: f32,
) {
    let Some(clean) = sanitize_oklch(l, c, h, 1.0) else {
        return;
    };
    with_handle(handle, |eng| {
        eng.set_selection_ink_color(clean);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_adjust_selection_ink_width(handle: *mut CanvasHandle, delta: f32) {
    with_handle(handle, |eng| eng.adjust_selection_ink_width(delta));
}

/// Return all visible `FigJam` Sections with screen-space header geometry as JSON; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_visible_sections_json(
    handle: *mut CanvasHandle,
    viewport_w: f64,
    viewport_h: f64,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.visible_sections(Vec2::new(viewport_w, viewport_h)))
            .unwrap_or_else(|_| "[]".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Rename a Section node by ID.
///
/// # Safety
/// `node_id` and `title` must be null or valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_section_title(
    handle: *mut CanvasHandle,
    node_id: *const c_char,
    title: *const c_char,
) -> bool {
    if node_id.is_null() || title.is_null() {
        return false;
    }
    let id = unsafe { CStr::from_ptr(node_id) }.to_str().unwrap_or("");
    let title_s = unsafe { CStr::from_ptr(title) }.to_str().unwrap_or("");
    with_handle(handle, |eng| {
        eng.set_section_title(&NodeId(id.to_owned()), title_s)
    })
}

/// Set or clear the inline-edited `Section` ID (triggers `needs_redraw` when changed).
///
/// # Safety
/// `node_id` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_editing_section(
    handle: *mut CanvasHandle,
    node_id: *const c_char,
) {
    let parsed = if node_id.is_null() {
        None
    } else {
        let Ok(s) = unsafe { CStr::from_ptr(node_id) }.to_str() else {
            return;
        };
        (!s.is_empty()).then(|| NodeId(s.to_owned()))
    };
    with_handle(handle, |eng| {
        eng.set_editing_section(parsed);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_selection_section_fill(
    handle: *mut CanvasHandle,
    l: f32,
    c: f32,
    h: f32,
) {
    let Some(clean) = sanitize_oklch(l, c, h, 0.16) else {
        return;
    };
    with_handle(handle, |eng| {
        eng.set_selection_section_fill(clean);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_selection_connector_color(
    handle: *mut CanvasHandle,
    l: f32,
    c: f32,
    h: f32,
) {
    let Some(clean) = sanitize_oklch(l, c, h, 1.0) else {
        return;
    };
    with_handle(handle, |eng| {
        eng.set_selection_connector_color(clean);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_adjust_selection_connector_width(handle: *mut CanvasHandle, delta: f32) {
    with_handle(handle, |eng| eng.adjust_selection_connector_width(delta));
}

/// Set start and end connector arrowheads (`"none" | "arrow"`) uniformly across selected connectors.
///
/// # Safety
/// `start_cap` and `end_cap` must be null or valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_selection_connector_caps(
    handle: *mut CanvasHandle,
    start_cap: *const c_char,
    end_cap: *const c_char,
) {
    if start_cap.is_null() || end_cap.is_null() {
        return;
    }
    let start_raw = unsafe { CStr::from_ptr(start_cap) }
        .to_str()
        .unwrap_or("none");
    let end_raw = unsafe { CStr::from_ptr(end_cap) }
        .to_str()
        .unwrap_or("none");
    let parse_cap = |raw: &str| match raw {
        "arrow" => ConnectorCap::Arrow,
        _ => ConnectorCap::None,
    };
    with_handle(handle, |eng| {
        eng.set_selection_connector_caps(parse_cap(start_raw), parse_cap(end_raw));
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_cycle_selection_connector_caps(handle: *mut CanvasHandle) {
    with_handle(handle, CanvasEngine::cycle_selection_connector_caps);
}

/// Return visible `FigJam` Connectors with screen-space mid-line label anchors as JSON; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_visible_connectors_json(
    handle: *mut CanvasHandle,
    viewport_w: f64,
    viewport_h: f64,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.visible_connectors(Vec2::new(viewport_w, viewport_h)))
            .unwrap_or_else(|_| "[]".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Set or clear a Connector's mid-line label by ID.
///
/// # Safety
/// `node_id` and `label` must be null or valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_connector_label(
    handle: *mut CanvasHandle,
    node_id: *const c_char,
    label: *const c_char,
) -> bool {
    if node_id.is_null() || label.is_null() {
        return false;
    }
    let id = unsafe { CStr::from_ptr(node_id) }.to_str().unwrap_or("");
    let label_s = unsafe { CStr::from_ptr(label) }.to_str().unwrap_or("");
    with_handle(handle, |eng| {
        eng.set_connector_label(&NodeId(id.to_owned()), label_s)
    })
}

/// Set or clear the inline-edited `Connector` ID (triggers `needs_redraw` when changed).
///
/// # Safety
/// `node_id` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_set_editing_connector(
    handle: *mut CanvasHandle,
    node_id: *const c_char,
) {
    let parsed = if node_id.is_null() {
        None
    } else {
        let Ok(s) = unsafe { CStr::from_ptr(node_id) }.to_str() else {
            return;
        };
        (!s.is_empty()).then(|| NodeId(s.to_owned()))
    };
    with_handle(handle, |eng| {
        eng.set_editing_connector(parsed);
    });
}

/// Hit-test a connector at `(screen_x, screen_y)`; returns node ID C string or null (caller frees with `canvas_free_string`).
#[unsafe(no_mangle)]
pub extern "C" fn canvas_hit_test_connector_at(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
) -> *mut c_char {
    let hit = with_handle(handle, |eng| {
        eng.hit_test_connector_at(Vec2::new(screen_x, screen_y))
            .map(|id| id.0)
    });
    match hit.and_then(|id| CString::new(id).ok()) {
        Some(cs) => cs.into_raw(),
        None => ptr::null_mut(),
    }
}

/// Prepare selection at `(screen_x, screen_y)` and return canonical context-menu actions as JSON; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_prepare_context_menu_at_json(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
    is_apple: bool,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.prepare_context_menu_at(Vec2::new(screen_x, screen_y), is_apple))
            .unwrap_or_else(|_| "[]".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn canvas_pointer_down_unified(
    handle: *mut CanvasHandle,
    x: f64,
    y: f64,
    ts_ms: f64,
    pressure: f32,
    mods: u8,
    force_pan: bool,
) {
    with_handle(handle, |eng| {
        eng.pointer_down_unified(make_sample(x, y, ts_ms, pressure), mods, force_pan);
    });
}

/// Feed a flat batch of coalesced samples `[x, y, ts_ms, pressure, ...]` into unified pointer routing.
///
/// # Safety
/// If `len > 0`, `packed_xy_ts_p` must point to `len` readable `f64` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_pointer_move_unified_batch(
    handle: *mut CanvasHandle,
    packed_xy_ts_p: *const f64,
    len: usize,
    mods: u8,
) {
    if packed_xy_ts_p.is_null() || len < 4 {
        return;
    }
    with_handle(handle, |eng| {
        let slice = unsafe { core::slice::from_raw_parts(packed_xy_ts_p, len) };
        let mut samples = Vec::with_capacity(len / 4);
        for chunk in slice.chunks_exact(4) {
            if let [x, y, ts_ms, pressure] = *chunk {
                #[allow(clippy::cast_possible_truncation)]
                samples.push(make_sample(x, y, ts_ms, pressure as f32));
            }
        }
        if !samples.is_empty() {
            eng.pointer_move_unified(&samples, mods);
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_pointer_up_unified(
    handle: *mut CanvasHandle,
    x: f64,
    y: f64,
    ts_ms: f64,
    pressure: f32,
) {
    with_handle(handle, |eng| {
        eng.pointer_up_unified(make_sample(x, y, ts_ms, pressure));
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_pointer_hover_unified(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
    mods: u8,
) {
    with_handle(handle, |eng| {
        eng.pointer_hover_unified_mods(Vec2::new(screen_x, screen_y), mods);
    });
}

/// Return current syncable `ToolPreferences` as JSON; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_tool_prefs_json(handle: *mut CanvasHandle) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.prefs).unwrap_or_else(|_| "{}".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Hydrate per-user `ToolPreferences` from synced JSON (returns `true` on valid payload).
///
/// # Safety
/// `prefs_json` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_apply_tool_prefs_json(
    handle: *mut CanvasHandle,
    prefs_json: *const c_char,
) -> bool {
    if prefs_json.is_null() {
        return false;
    }
    let raw = unsafe { CStr::from_ptr(prefs_json) }.to_str().unwrap_or("");
    let Ok(prefs) = serde_json::from_str::<canvas_schema::ToolPreferences>(raw) else {
        return false;
    };
    with_handle(handle, |eng| {
        eng.prefs = prefs;
        true
    })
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
        let active_col = h.engine.prefs.active_color().to_linear_srgb();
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

/// Return all visible AI widgets projected to screen coordinates as JSON; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_visible_widgets_json(
    handle: *mut CanvasHandle,
    viewport_w: f64,
    viewport_h: f64,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.visible_widgets(Vec2::new(viewport_w, viewport_h)))
            .unwrap_or_else(|_| "[]".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Return active widget interaction session as JSON (`VisibleWidget | null`); caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_active_widget_session_json(handle: *mut CanvasHandle) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.active_widget_session()).unwrap_or_else(|_| "null".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Enter `InteractingWidget` mode for `node_id`; returns JSON `VisibleWidget | null` freed with `canvas_free_string`.
///
/// # Safety
/// `node_id` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_begin_widget_interaction(
    handle: *mut CanvasHandle,
    node_id: *const c_char,
) -> *mut c_char {
    if node_id.is_null() {
        return CString::new("null").map_or(ptr::null_mut(), CString::into_raw);
    }
    let id = unsafe { CStr::from_ptr(node_id) }.to_str().unwrap_or("");
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.begin_widget_interaction(&NodeId(id.to_owned())))
            .unwrap_or_else(|_| "null".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Hit-test a widget at world coordinates `(world_x, world_y)` and activate it; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_begin_widget_interaction_at(
    handle: *mut CanvasHandle,
    world_x: f64,
    world_y: f64,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.begin_widget_interaction_at(Vec2::new(world_x, world_y)))
            .unwrap_or_else(|_| "null".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Exit `InteractingWidget` mode while preserving widget selection.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_end_widget_interaction(handle: *mut CanvasHandle) {
    with_handle(handle, CanvasEngine::end_widget_interaction);
}

/// Create a widget from JSON (`{ bundle_id, title?, html?, state_json?, summary?, bounds? }`); returns `node_id` or `NULL`.
/// Caller frees returned non-null string with `canvas_free_string`.
///
/// # Safety
/// `spec_json` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_create_widget_json(
    handle: *mut CanvasHandle,
    spec_json: *const c_char,
) -> *mut c_char {
    if spec_json.is_null() {
        return ptr::null_mut();
    }
    let raw = unsafe { CStr::from_ptr(spec_json) }.to_str().unwrap_or("");
    let created = with_handle(handle, |eng| {
        let Ok((bounds, spec)) = parse_widget_spec(raw, eng.camera) else {
            return String::new();
        };
        eng.create_widget(bounds, spec)
            .map_or_else(|_| String::new(), |id| id.0)
    });
    if created.is_empty() {
        ptr::null_mut()
    } else {
        CString::new(created).map_or(ptr::null_mut(), CString::into_raw)
    }
}

/// Create one or more `NodeKind::Media` nodes atomically from JSON spec; returns JSON array of created `NodeId`s or `NULL`.
/// Caller frees returned non-null string with `canvas_free_string`.
///
/// # Safety
/// `handle` must be null or valid; `spec_json` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_create_media_json(
    handle: *mut CanvasHandle,
    spec_json: *const c_char,
) -> *mut c_char {
    if spec_json.is_null() {
        return ptr::null_mut();
    }
    let Ok(raw) = unsafe { CStr::from_ptr(spec_json) }.to_str() else {
        return ptr::null_mut();
    };
    let created_json = with_handle(handle, |eng| create_media_from_json(eng, raw));
    if created_json.is_empty() {
        ptr::null_mut()
    } else {
        CString::new(created_json).map_or(ptr::null_mut(), CString::into_raw)
    }
}

/// Update widget `state_json` (and optional `summary`) via undoable `Command::UpdateNodes`.
///
/// # Safety
/// `node_id`, `state_json`, and `summary` must be null or valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_update_widget_state(
    handle: *mut CanvasHandle,
    node_id: *const c_char,
    state_json: *const c_char,
    summary: *const c_char,
) -> bool {
    if node_id.is_null() || state_json.is_null() {
        return false;
    }
    let id = unsafe { CStr::from_ptr(node_id) }.to_str().unwrap_or("");
    let state_s = unsafe { CStr::from_ptr(state_json) }.to_str().unwrap_or("");
    let summary_opt = optional_cstr(summary);
    with_handle(handle, |eng| {
        eng.update_widget_state(&NodeId(id.to_owned()), state_s, summary_opt)
    })
}

/// Update passive widget runtime metadata (`snapshot_data_url` / `error_message`) without polluting undo.
///
/// # Safety
/// `node_id`, `snapshot_data_url`, and `error_message` must be null or valid NUL-terminated UTF-8 C strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_update_widget_runtime(
    handle: *mut CanvasHandle,
    node_id: *const c_char,
    snapshot_data_url: *const c_char,
    error_message: *const c_char,
) -> bool {
    if node_id.is_null() {
        return false;
    }
    let id = unsafe { CStr::from_ptr(node_id) }.to_str().unwrap_or("");
    let snap_opt = optional_cstr(snapshot_data_url);
    let err_opt = optional_cstr(error_message);
    with_handle(handle, |eng| {
        eng.update_widget_runtime(&NodeId(id.to_owned()), snap_opt, err_opt)
    })
}

/// Return ink strokes pending background OCR as JSON; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_pending_ocr_strokes_json(handle: *mut CanvasHandle) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.pending_ocr_strokes()).unwrap_or_else(|_| "[]".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Write background handwriting OCR result from JSON (`{ node_id, ocr_text, confidence?, lang?, updated_at_ms? }`).
///
/// # Safety
/// `payload_json` must be null or a valid NUL-terminated UTF-8 C string.
#[allow(clippy::cast_possible_truncation)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_apply_ink_ocr_json(
    handle: *mut CanvasHandle,
    payload_json: *const c_char,
) -> bool {
    if payload_json.is_null() {
        return false;
    }
    let raw = unsafe { CStr::from_ptr(payload_json) }
        .to_str()
        .unwrap_or("");
    let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) else {
        return false;
    };
    let Some(node_id) = val
        .get("node_id")
        .and_then(serde_json::Value::as_str)
        .filter(|s| !s.is_empty())
    else {
        return false;
    };
    let Some(ocr_text) = val.get("ocr_text").and_then(serde_json::Value::as_str) else {
        return false;
    };
    let confidence = val
        .get("confidence")
        .and_then(serde_json::Value::as_f64)
        .map_or(1.0_f32, |c| c as f32);
    let lang = val
        .get("lang")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    let updated_at_ms = val
        .get("updated_at_ms")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(0);
    with_handle(handle, |eng| {
        eng.apply_ink_ocr(
            &NodeId(node_id.to_owned()),
            InkOcrResult {
                ocr_text: ocr_text.to_owned(),
                confidence,
                lang,
                updated_at_ms,
            },
        )
    })
}

/// Count pending un-OCR'd ink strokes without JSON allocation.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_pending_ocr_count(handle: *mut CanvasHandle) -> usize {
    with_handle(handle, |eng| eng.pending_ocr_count())
}

/// Return at most `max_strokes` pending ink strokes as JSON for bounded background Vision OCR chunks.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_pending_ocr_strokes_limited_json(
    handle: *mut CanvasHandle,
    max_strokes: usize,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.pending_ocr_strokes_limited(max_strokes))
            .unwrap_or_else(|_| "[]".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Apply a JSON array of background handwriting OCR results in ONE atomic non-undoable patch.
///
/// # Safety
/// `payload_json` must be null or a valid NUL-terminated UTF-8 C string.
#[allow(clippy::cast_possible_truncation)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_apply_ink_ocr_batch_json(
    handle: *mut CanvasHandle,
    payload_json: *const c_char,
) -> usize {
    if payload_json.is_null() {
        return 0;
    }
    let raw = unsafe { CStr::from_ptr(payload_json) }
        .to_str()
        .unwrap_or("");
    let Ok(items) = serde_json::from_str::<Vec<serde_json::Value>>(raw) else {
        return 0;
    };
    let batch: Vec<(NodeId, InkOcrResult)> = items
        .iter()
        .filter_map(|val| {
            let node_id = val
                .get("node_id")
                .and_then(serde_json::Value::as_str)
                .filter(|s| !s.is_empty())?;
            let ocr_text = val.get("ocr_text").and_then(serde_json::Value::as_str)?;
            let confidence = val
                .get("confidence")
                .and_then(serde_json::Value::as_f64)
                .map_or(1.0_f32, |c| c as f32);
            let lang = val
                .get("lang")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned);
            let updated_at_ms = val
                .get("updated_at_ms")
                .and_then(serde_json::Value::as_i64)
                .unwrap_or(0);
            Some((
                NodeId(node_id.to_owned()),
                InkOcrResult {
                    ocr_text: ocr_text.to_owned(),
                    confidence,
                    lang,
                    updated_at_ms,
                },
            ))
        })
        .collect();
    if batch.is_empty() {
        return 0;
    }
    with_handle(handle, |eng| eng.apply_ink_ocr_batch(batch))
}

/// Decode and apply a `CANV1` (`postcard` + `lz4_flex`) binary snapshot; returns `true` if view changed.
///
/// # Safety
/// `ptr` must be null or point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_receive_snapshot_bin(
    handle: *mut CanvasHandle,
    ptr: *const u8,
    len: usize,
) -> bool {
    if ptr.is_null() || len == 0 {
        return false;
    }
    let bytes = unsafe { core::slice::from_raw_parts(ptr, len) };
    with_handle(handle, |eng| {
        eng.receive_snapshot_bin(bytes).unwrap_or(false)
    })
}

/// Export the current synced authoritative board state as a `CANV1` binary snapshot.
/// Free the returned buffer with `canvas_free_bytes(ptr, out_len)`.
///
/// # Safety
/// `out_len` must be null or a valid writable pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_export_snapshot_bin(
    handle: *mut CanvasHandle,
    out_len: *mut usize,
) -> *mut u8 {
    if !out_len.is_null() {
        unsafe { *out_len = 0 };
    }
    let Some(bytes) = with_handle(handle, |eng| eng.export_snapshot_bin().ok()) else {
        return ptr::null_mut();
    };
    if bytes.is_empty() {
        return ptr::null_mut();
    }
    let mut boxed = bytes.into_boxed_slice();
    let len = boxed.len();
    let ptr = boxed.as_mut_ptr();
    core::mem::forget(boxed);
    if !out_len.is_null() {
        unsafe { *out_len = len };
    }
    ptr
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

/// Current authoritative server sequence number hydrated on this engine.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_last_seen_seq(handle: *mut CanvasHandle) -> u64 {
    with_handle(handle, |eng| eng.last_seen_seq())
}

/// Lightweight per-frame overlay presence flags (`1 = widgets`, `2 = selection`, `4 = card editor`).
#[unsafe(no_mangle)]
pub extern "C" fn canvas_frame_overlay_flags(handle: *mut CanvasHandle) -> u32 {
    with_handle(handle, |eng| eng.frame_overlay_flags())
}

fn optional_cstr(ptr: *const c_char) -> Option<String> {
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

fn parse_widget_spec(spec_json: &str, camera: Camera) -> Result<(Rect, WidgetCreateSpec), String> {
    let val: serde_json::Value =
        serde_json::from_str(spec_json).map_err(|e| format!("invalid widget spec JSON: {e}"))?;
    let bundle_id = val
        .get("bundle_id")
        .and_then(serde_json::Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "missing `bundle_id`".to_owned())?
        .to_owned();
    let title = val
        .get("title")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    let html = val
        .get("html")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    let summary = val
        .get("summary")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    let state_json = match val.get("state_json") {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
        None => "{}".to_owned(),
    };
    let bounds = if let Some(b) = val.get("bounds") {
        serde_json::from_value::<Rect>(b.clone()).map_err(|e| format!("invalid bounds: {e}"))?
    } else {
        let w = val
            .get("width")
            .and_then(serde_json::Value::as_f64)
            .unwrap_or(320.0);
        let h = val
            .get("height")
            .and_then(serde_json::Value::as_f64)
            .unwrap_or(220.0);
        let x = val
            .get("x")
            .and_then(serde_json::Value::as_f64)
            .unwrap_or(camera.origin.x + 120.0);
        let y = val
            .get("y")
            .and_then(serde_json::Value::as_f64)
            .unwrap_or(camera.origin.y + 120.0);
        Rect::new(x, y, w, h)
    };
    Ok((
        bounds,
        WidgetCreateSpec {
            bundle_id,
            title,
            html,
            state_json,
            summary,
        },
    ))
}

static NEXT_MEDIA_SEQ: AtomicU64 = AtomicU64::new(1);

struct ParsedMediaItem {
    source: MediaSource,
    explicit_bounds: Option<Rect>,
    width: f64,
    height: f64,
    is_locked: bool,
}

fn alloc_ffi_node_id(eng: &CanvasEngine, prefix: &str, batch_ids: &[NodeId]) -> NodeId {
    loop {
        let seq = NEXT_MEDIA_SEQ.fetch_add(1, Ordering::Relaxed);
        let cand = NodeId(format!("{prefix}-{}-{seq}", eng.sync.client_id.0));
        if !eng.doc().nodes.contains_key(&cand) && !batch_ids.contains(&cand) {
            return cand;
        }
    }
}

fn parse_z_suffix(z: &str) -> Option<(&str, u64)> {
    let (prefix, tail) = z.rsplit_once('z')?;
    if tail.len() != 6 {
        return None;
    }
    let mut acc: u64 = 0;
    for byte in tail.bytes() {
        if !byte.is_ascii_digit() {
            return None;
        }
        acc = acc.checked_mul(10)?.checked_add(u64::from(byte - b'0'))?;
    }
    Some((prefix, acc))
}

fn alloc_monotonic_z_orders(eng: &CanvasEngine, count: usize) -> Vec<String> {
    let max_z = eng.doc().nodes.values().map(|n| n.z_order.as_str()).max();
    let count_u64 = u64::try_from(count).unwrap_or(u64::MAX);
    let mut out = Vec::with_capacity(count);
    let base = max_z.unwrap_or("a000000");
    if let Some((prefix, suffix)) = parse_z_suffix(base)
        && let Some(end) = suffix.checked_add(count_u64)
        && end <= 999_999
    {
        for idx in 0..count_u64 {
            out.push(format!("{prefix}z{:06}", suffix + 1 + idx));
        }
        return out;
    }
    for idx in 0..count_u64 {
        out.push(format!("{base}z{:06}", idx + 1));
    }
    out
}

fn parse_media_source(item: &serde_json::Value) -> Option<MediaSource> {
    let source = if let Some(src_val) = item.get("source") {
        serde_json::from_value::<MediaSource>(src_val.clone()).ok()?
    } else {
        let kind = item.get("kind").and_then(serde_json::Value::as_str)?;
        let hex = item
            .get("blob")
            .or_else(|| item.get("sha256"))
            .and_then(serde_json::Value::as_str)?;
        let blob = BlobHash(hex.to_owned());
        match kind {
            "image" => {
                let mime = item.get("mime").and_then(serde_json::Value::as_str)?;
                MediaSource::Image {
                    blob,
                    mime: mime.to_owned(),
                }
            }
            "pdf_page" => {
                let raw_idx = item.get("page_index").and_then(serde_json::Value::as_u64)?;
                let page_index = u32::try_from(raw_idx).ok()?;
                MediaSource::PdfPage { blob, page_index }
            }
            _ => return None,
        }
    };
    source.is_valid().then_some(source)
}

fn parse_media_item(item: &serde_json::Value) -> Option<ParsedMediaItem> {
    let source = parse_media_source(item)?;
    let is_locked = item
        .get("is_locked")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    if let Some(b) = item.get("bounds") {
        let rect = serde_json::from_value::<Rect>(b.clone()).ok()?;
        if !rect.is_valid() || rect.width <= 0.0 || rect.height <= 0.0 {
            return None;
        }
        return Some(ParsedMediaItem {
            source,
            explicit_bounds: Some(rect),
            width: rect.width,
            height: rect.height,
            is_locked,
        });
    }
    let width = item
        .get("width")
        .and_then(serde_json::Value::as_f64)
        .filter(|v| v.is_finite() && *v > 0.0)?;
    let height = item
        .get("height")
        .and_then(serde_json::Value::as_f64)
        .filter(|v| v.is_finite() && *v > 0.0)?;
    let x = item
        .get("x")
        .and_then(serde_json::Value::as_f64)
        .filter(|v| v.is_finite());
    let y = item
        .get("y")
        .and_then(serde_json::Value::as_f64)
        .filter(|v| v.is_finite());
    let explicit_bounds = match (x, y) {
        (Some(px), Some(py)) => Some(Rect::new(px, py, width, height)),
        (None, None) => None,
        _ => return None,
    };
    Some(ParsedMediaItem {
        source,
        explicit_bounds,
        width,
        height,
        is_locked,
    })
}

fn resolve_media_anchor(eng: &CanvasEngine, val: &serde_json::Value) -> (Vec2, bool) {
    let sx = val
        .get("screen_x")
        .and_then(serde_json::Value::as_f64)
        .filter(|v| v.is_finite());
    let sy = val
        .get("screen_y")
        .and_then(serde_json::Value::as_f64)
        .filter(|v| v.is_finite());
    if let (Some(x), Some(y)) = (sx, sy) {
        return (eng.camera.screen_to_world(Vec2::new(x, y)), true);
    }
    let vp = eng.viewport();
    let center = Vec2::new(vp.x * 0.5, vp.y * 0.5);
    (eng.camera.screen_to_world(center), false)
}

fn build_media_nodes(
    eng: &CanvasEngine,
    val: &serde_json::Value,
    items: Vec<ParsedMediaItem>,
) -> Vec<Node> {
    let gap = val
        .get("gap")
        .and_then(serde_json::Value::as_f64)
        .filter(|g| g.is_finite() && *g >= 0.0)
        .unwrap_or(24.0);
    let (anchor_world, has_screen_anchor) = resolve_media_anchor(eng, val);
    let auto_first_h = items
        .iter()
        .find(|item| item.explicit_bounds.is_none())
        .map_or(0.0, |item| item.height);
    let auto_count = items
        .iter()
        .filter(|item| item.explicit_bounds.is_none())
        .count();
    let mut cursor_y = if auto_count == 1 || !has_screen_anchor {
        anchor_world.y - auto_first_h * 0.5
    } else {
        anchor_world.y
    };

    let z_orders = alloc_monotonic_z_orders(eng, items.len());
    let mut ids = Vec::with_capacity(items.len());
    let mut nodes = Vec::with_capacity(items.len());
    for (item, z_order) in items.into_iter().zip(z_orders) {
        let bounds = if let Some(rect) = item.explicit_bounds {
            rect
        } else {
            let rect = Rect::new(
                anchor_world.x - item.width * 0.5,
                cursor_y,
                item.width,
                item.height,
            );
            cursor_y += item.height + gap;
            rect
        };
        let id = alloc_ffi_node_id(eng, "media", &ids);
        ids.push(id.clone());
        nodes.push(Node {
            id,
            parent: None,
            bounds,
            rotation_rad: 0.0,
            z_order,
            kind: NodeKind::Media {
                source: item.source,
                is_locked: item.is_locked,
            },
            extra: BTreeMap::new(),
        });
    }
    nodes
}

fn create_media_from_json(eng: &mut CanvasEngine, spec_json: &str) -> String {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(spec_json) else {
        return String::new();
    };
    let mut parsed_items = Vec::new();
    if let Some(arr) = val.get("items").and_then(serde_json::Value::as_array) {
        if arr.is_empty() {
            return String::new();
        }
        for raw_item in arr {
            let Some(parsed) = parse_media_item(raw_item) else {
                return String::new();
            };
            parsed_items.push(parsed);
        }
    } else if let Some(parsed) = parse_media_item(&val) {
        parsed_items.push(parsed);
    } else {
        return String::new();
    }

    let select_created = val
        .get("select_created")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(true);
    let nodes = build_media_nodes(eng, &val, parsed_items);
    if nodes.iter().any(|n| !n.has_valid_geometry()) {
        return String::new();
    }
    let created_ids: Vec<NodeId> = nodes.iter().map(|n| n.id.clone()).collect();
    let created_strings: Vec<String> = created_ids.iter().map(|id| id.0.clone()).collect();
    let cmd = if nodes.len() == 1 {
        let Some(node) = nodes.into_iter().next() else {
            return String::new();
        };
        Command::CreateNode {
            node,
            agent_turn: None,
        }
    } else {
        Command::ReplaceNodes {
            remove: Vec::new(),
            insert: nodes,
            agent_turn: None,
        }
    };
    if eng.dispatch(&cmd).is_err() {
        return String::new();
    }
    eng.end_editing();
    eng.end_widget_interaction();
    if select_created {
        eng.selection.clear();
        for id in created_ids {
            eng.selection.insert(id);
        }
    }
    serde_json::to_string(&created_strings).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ffi_widget_ocr_and_semantic_tree_round_trip() {
        let board = CString::new("ffi-test").unwrap();
        let handle = unsafe { canvas_create(board.as_ptr()) };
        assert!(!handle.is_null());

        let spec = CString::new(
            r#"{"bundle_id":"ai.calc","title":"Calculator","state_json":{"val":7},"bounds":{"x":20,"y":30,"width":240,"height":180}}"#,
        )
        .unwrap();
        let wid_ptr = unsafe { canvas_create_widget_json(handle, spec.as_ptr()) };
        assert!(!wid_ptr.is_null());
        let wid = unsafe { CStr::from_ptr(wid_ptr) }
            .to_str()
            .unwrap()
            .to_owned();
        unsafe { canvas_free_string(wid_ptr) };

        let wid_c = CString::new(wid.as_str()).unwrap();
        let state_c = CString::new(r#"{"val":42}"#).unwrap();
        let summary_c = CString::new("42").unwrap();
        assert!(unsafe {
            canvas_update_widget_state(handle, wid_c.as_ptr(), state_c.as_ptr(), summary_c.as_ptr())
        });

        let snap_c = CString::new("data:image/png;base64,iVBORw0KGgo=").unwrap();
        assert!(unsafe {
            canvas_update_widget_runtime(handle, wid_c.as_ptr(), snap_c.as_ptr(), ptr::null())
        });

        let ses_ptr = canvas_begin_widget_interaction_at(handle, 50.0, 60.0);
        let ses_json = unsafe { CStr::from_ptr(ses_ptr) }
            .to_str()
            .unwrap()
            .to_owned();
        unsafe { canvas_free_string(ses_ptr) };
        assert!(ses_json.contains(&wid));

        let active_ptr = canvas_active_widget_session_json(handle);
        let active_json = unsafe { CStr::from_ptr(active_ptr) }
            .to_str()
            .unwrap()
            .to_owned();
        unsafe { canvas_free_string(active_ptr) };
        assert!(active_json.contains("Calculator"));

        canvas_end_widget_interaction(handle);

        // Draw an ink stroke and write OCR through FFI.
        canvas_set_tool_mode(handle, 1);
        canvas_pointer_down(handle, 10.0, 10.0, 100.0, 0.5);
        let move_pts = [30.0, 15.0, 110.0, 0.6];
        unsafe { canvas_pointer_move_batch(handle, move_pts.as_ptr(), move_pts.len()) };
        canvas_pointer_up(handle, 50.0, 20.0, 120.0, 0.5);

        let pending_ptr = canvas_pending_ocr_strokes_json(handle);
        let pending_json = unsafe { CStr::from_ptr(pending_ptr) }
            .to_str()
            .unwrap()
            .to_owned();
        unsafe { canvas_free_string(pending_ptr) };
        let strokes: Vec<serde_json::Value> = serde_json::from_str(&pending_json).unwrap();
        assert_eq!(strokes.len(), 1);
        let ink_id = strokes[0]["node_id"].as_str().unwrap();

        let ocr_payload = CString::new(format!(
            r#"{{"node_id":"{ink_id}","ocr_text":"Handwritten Note","confidence":0.9,"lang":"en-US","updated_at_ms":200}}"#
        ))
        .unwrap();
        assert!(unsafe { canvas_apply_ink_ocr_json(handle, ocr_payload.as_ptr()) });

        let tree_ptr = canvas_semantic_tree_json(handle);
        let tree_json = unsafe { CStr::from_ptr(tree_ptr) }
            .to_str()
            .unwrap()
            .to_owned();
        unsafe { canvas_free_string(tree_ptr) };
        assert!(tree_json.contains("Calculator: 42"));
        assert!(tree_json.contains("Handwriting: Handwritten Note"));

        // Null handle safety.
        assert!(!unsafe { canvas_apply_ink_ocr_json(ptr::null_mut(), ocr_payload.as_ptr()) });
        unsafe { canvas_destroy(handle) };
    }

    #[test]
    fn ffi_semantic_hash_ignores_raw_ink_and_tracks_ocr() {
        assert_eq!(canvas_semantic_hash(ptr::null_mut()), 0);
        let board = CString::new("ffi-sem-hash").unwrap();
        let handle = unsafe { canvas_create(board.as_ptr()) };
        assert_eq!(canvas_semantic_hash(handle), 0);

        canvas_set_tool_mode(handle, 1);
        canvas_pointer_down(handle, 10.0, 10.0, 100.0, 0.5);
        let move_pts = [30.0, 15.0, 110.0, 0.6];
        unsafe { canvas_pointer_move_batch(handle, move_pts.as_ptr(), move_pts.len()) };
        canvas_pointer_up(handle, 50.0, 20.0, 120.0, 0.5);
        assert_eq!(canvas_semantic_hash(handle), 0);

        let pending_ptr = canvas_pending_ocr_strokes_json(handle);
        let pending_json = unsafe { CStr::from_ptr(pending_ptr) }
            .to_str()
            .unwrap()
            .to_owned();
        unsafe { canvas_free_string(pending_ptr) };
        let strokes: Vec<serde_json::Value> = serde_json::from_str(&pending_json).unwrap();
        let ink_id = strokes[0]["node_id"].as_str().unwrap();

        let ocr_payload = CString::new(format!(
            r#"{{"node_id":"{ink_id}","ocr_text":"Note","confidence":0.9,"lang":"en-US","updated_at_ms":200}}"#
        ))
        .unwrap();
        assert!(unsafe { canvas_apply_ink_ocr_json(handle, ocr_payload.as_ptr()) });
        assert_ne!(canvas_semantic_hash(handle), 0);
        unsafe { canvas_destroy(handle) };
    }

    fn assert_null_handle_guards() {
        unsafe { canvas_destroy(ptr::null_mut()) };
        unsafe { canvas_free_string(ptr::null_mut()) };
        canvas_set_tool_mode(ptr::null_mut(), 1);
        let empty_frame = unsafe { canvas_prepare_frame(ptr::null_mut(), 800.0, 600.0) };
        assert!(empty_frame.rect_ptr.is_null());
        assert_eq!(empty_frame.node_count, 0);

        let null_tree = canvas_semantic_tree_json(ptr::null_mut());
        assert!(!null_tree.is_null());
        unsafe { canvas_free_string(null_tree) };

        assert!(unsafe { canvas_create_widget_json(ptr::null_mut(), ptr::null()) }.is_null());
        assert!(!unsafe {
            canvas_update_widget_state(ptr::null_mut(), ptr::null(), ptr::null(), ptr::null())
        });
        assert!(!unsafe {
            canvas_update_widget_runtime(ptr::null_mut(), ptr::null(), ptr::null(), ptr::null())
        });
        assert!(!unsafe { canvas_apply_ink_ocr_json(ptr::null_mut(), ptr::null()) });
    }

    fn assert_invalid_utf8_guards(handle: *mut CanvasHandle, bad_ptr: *const c_char) {
        assert!(unsafe { canvas_create_widget_json(handle, ptr::null()) }.is_null());
        assert!(unsafe { canvas_create_widget_json(handle, bad_ptr) }.is_null());
        assert!(!unsafe { canvas_update_widget_state(handle, bad_ptr, bad_ptr, bad_ptr) });
        assert!(!unsafe { canvas_update_widget_runtime(handle, bad_ptr, bad_ptr, bad_ptr) });
        assert!(!unsafe { canvas_apply_ink_ocr_json(handle, bad_ptr) });
        assert!(!unsafe { canvas_receive_sync_msg_json(handle, bad_ptr) });
        assert!(!unsafe { canvas_set_section_title(handle, bad_ptr, bad_ptr) });
        assert!(!unsafe { canvas_set_connector_label(handle, bad_ptr, bad_ptr) });
        assert_eq!(
            unsafe { canvas_run_action(handle, bad_ptr, 800.0, 600.0) },
            0
        );
        assert_eq!(
            unsafe { canvas_handle_key_down(handle, bad_ptr, bad_ptr, 0, 0.0, 800.0, 600.0) },
            0
        );
        assert_eq!(unsafe { canvas_handle_key_up(handle, bad_ptr, 0.0) }, 0);
        unsafe { canvas_set_selection_font(handle, ptr::null()) };
        unsafe { canvas_set_selection_font(handle, bad_ptr) };
        unsafe { canvas_set_selection_align(handle, ptr::null()) };
        unsafe { canvas_set_selection_align(handle, bad_ptr) };
        unsafe { canvas_set_selected_text_sizing(handle, ptr::null()) };
        unsafe { canvas_set_selected_text_sizing(handle, bad_ptr) };
        canvas_set_selected_text_size(ptr::null_mut(), 16.0);
        canvas_set_selected_text_size(handle, f64::NAN);
    }

    #[test]
    fn ffi_null_pointer_and_invalid_utf8_guard() {
        assert_null_handle_guards();
        let invalid_utf8: [u8; 3] = [0xff, 0xfe, 0x00];
        let bad_ptr = invalid_utf8.as_ptr().cast::<c_char>();
        let handle = unsafe { canvas_create(bad_ptr) };
        assert!(!handle.is_null());
        assert_invalid_utf8_guards(handle, bad_ptr);

        let actions_ptr = unsafe { canvas_search_actions_json(handle, bad_ptr, false) };
        assert!(!actions_ptr.is_null());
        unsafe { canvas_free_string(actions_ptr) };
        unsafe { canvas_destroy(handle) };
    }

    fn read_and_free_c_string(ptr: *mut c_char) -> String {
        assert!(!ptr.is_null());
        let text = unsafe { CStr::from_ptr(ptr) }.to_str().unwrap().to_owned();
        unsafe { canvas_free_string(ptr) };
        text
    }

    #[test]
    fn ffi_gpu_abi_null_guards_and_empty_epochs() {
        canvas_set_dpr(ptr::null_mut(), 3.0);
        assert_eq!(
            read_and_free_c_string(canvas_image_assets_json(ptr::null_mut())),
            "[]"
        );
        assert_eq!(
            read_and_free_c_string(canvas_inspect_viewport_json(ptr::null_mut())),
            "{}"
        );
    }

    #[test]
    fn ffi_gpu_abi_epochs_and_empty_slices() {
        let board = CString::new("ffi-abi").unwrap();
        let handle = unsafe { canvas_create(board.as_ptr()) };
        let frame = unsafe { canvas_prepare_frame(handle, 1024.0, 768.0) };
        assert!(frame.glyph_ptr.is_null());
        assert_eq!(frame.glyph_float_len, 0);
        assert!(frame.slug_curve_ptr.is_null());
        assert_eq!(frame.slug_curve_float_len, 0);
        assert!(frame.slug_band_ptr.is_null());
        assert_eq!(frame.slug_band_u32_len, 0);
        assert_eq!(frame.slug_epoch, 0);
        assert!(frame.image_quad_ptr.is_null());
        assert_eq!(frame.image_quad_float_len, 0);
        assert_eq!(frame.image_assets_epoch, 0);
        unsafe { canvas_destroy(handle) };
    }

    #[test]
    fn ffi_dpr_image_assets_and_inspect_viewport_json() {
        let board = CString::new("ffi-inspect").unwrap();
        let handle = unsafe { canvas_create(board.as_ptr()) };
        canvas_set_dpr(handle, 2.5);
        let _ = unsafe { canvas_prepare_frame(handle, 1024.0, 768.0) };
        assert_eq!(
            read_and_free_c_string(canvas_image_assets_json(handle)),
            "[]"
        );

        let json = read_and_free_c_string(canvas_inspect_viewport_json(handle));
        let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed["viewport"]["width"], 1024.0);
        assert_eq!(parsed["viewport"]["height"], 768.0);
        assert_eq!(parsed["viewport"]["dpr"], 2.5);
        unsafe { canvas_destroy(handle) };
    }

    fn assert_f32_ptr_finite(ptr: *const f32, len: usize) {
        if len == 0 {
            return;
        }
        assert!(!ptr.is_null());
        let slice = unsafe { core::slice::from_raw_parts(ptr, len) };
        assert!(slice.iter().all(|v| v.is_finite()));
    }

    fn assert_frame_buffers_finite(frame: &CanvasFrameView) {
        assert!(frame.active_color_r.is_finite());
        assert!(frame.active_color_g.is_finite());
        assert!(frame.active_color_b.is_finite());
        assert!(frame.active_color_a.is_finite());
        assert_f32_ptr_finite(frame.draw_op_ptr, frame.draw_op_float_len);
        assert_f32_ptr_finite(frame.ink_ptr, frame.ink_float_len);
        assert_f32_ptr_finite(frame.rect_ptr, frame.rect_float_len);
    }

    #[test]
    fn ffi_regression_extreme_oklch_and_wet_max_viewport() {
        let board = CString::new("ffi-reg-oklch").unwrap();
        let handle = unsafe { canvas_create(board.as_ptr()) };
        assert!(!handle.is_null());

        let idx = canvas_add_color_oklch(handle, -10.0, 1e30, 1e38);
        assert_eq!(idx, 5);
        canvas_set_tool_mode(handle, 1);
        canvas_pointer_down(handle, 40.0, 40.0, 10.0, 0.6);
        let move_pts = [90.0, 70.0, 20.0, 0.7];
        unsafe { canvas_pointer_move_batch(handle, move_pts.as_ptr(), move_pts.len()) };
        canvas_pointer_up(handle, 120.0, 90.0, 30.0, 0.5);
        canvas_set_tool_mode(handle, 0);
        canvas_select_pointer_down(handle, 40.0, 40.0, false);
        canvas_select_pointer_up(handle, 40.0, 40.0);
        canvas_set_selection_ink_color(handle, 0.5, 1e30, 1e38);

        canvas_set_tool_mode(handle, 1);
        canvas_pointer_down(handle, 20.0, 20.0, 40.0, 0.5);
        let frame_max = unsafe { canvas_prepare_frame(handle, f64::MAX, f64::MAX) };
        assert!(frame_max.draw_op_float_len > 0);
        assert!(frame_max.ink_float_len > 0);
        assert_frame_buffers_finite(&frame_max);
        canvas_pointer_up(handle, 60.0, 60.0, 50.0, 0.5);

        unsafe { canvas_destroy(handle) };
    }

    #[test]
    fn ffi_regression_ink_half_zoom_and_extreme_camera_bounds() {
        let board = CString::new("ffi-reg-cam").unwrap();
        let handle = unsafe { canvas_create(board.as_ptr()) };
        assert!(!handle.is_null());

        canvas_zoom(handle, 0.0, 0.0, 0.5);
        canvas_set_tool_mode(handle, 1);
        canvas_pointer_down(handle, 1e308, 1e308, 60.0, 0.5);
        let frame_ink = unsafe { canvas_prepare_frame(handle, 1280.0, 800.0) };
        assert_frame_buffers_finite(&frame_ink);

        canvas_reset_camera(handle);
        assert!(canvas_create_card_centered(handle, 200.0, 120.0));
        canvas_end_editing(handle);
        let zoom_in = CString::new("view.zoom_in").unwrap();
        for _ in 0..5 {
            let _ = unsafe { canvas_run_action(handle, zoom_in.as_ptr(), f64::MAX, f64::MAX) };
        }
        let _ = unsafe { canvas_prepare_frame(handle, 1280.0, 800.0) };
        let insp_json = read_and_free_c_string(canvas_inspect_viewport_json(handle));
        let insp: serde_json::Value = serde_json::from_str(&insp_json).unwrap();
        assert!(insp["camera"]["x"].is_f64());
        assert!(insp["selection"]["box"]["left"].is_f64());
        assert_eq!(insp["selection"]["handles"].as_array().unwrap().len(), 4);

        canvas_pan(handle, 1e307, 0.0);
        let frame_pan = unsafe { canvas_prepare_frame(handle, f64::MAX, f64::MAX) };
        assert!(frame_pan.rect_float_len > 0);
        assert_frame_buffers_finite(&frame_pan);

        unsafe { canvas_destroy(handle) };
    }

    #[test]
    fn ffi_dispatch_json_round_trip() {
        let board = CString::new("ffi-dispatch").unwrap();
        let handle = unsafe { canvas_create(board.as_ptr()) };
        assert!(!handle.is_null());

        let invalid_utf8: [u8; 3] = [0xff, 0xfe, 0x00];
        let bad_ptr = invalid_utf8.as_ptr().cast::<c_char>();
        assert!(!unsafe { canvas_dispatch_json(ptr::null_mut(), ptr::null()) });
        assert!(!unsafe { canvas_dispatch_json(handle, ptr::null()) });
        assert!(!unsafe { canvas_dispatch_json(handle, bad_ptr) });

        let bad_json = CString::new("{not json}").unwrap();
        assert!(!unsafe { canvas_dispatch_json(handle, bad_json.as_ptr()) });

        let dispatch_cmd = CString::new(
            r#"{"cmd":"create_node","node":{"id":"disp-card-1","parent":null,"bounds":{"x":10,"y":20,"width":200,"height":100},"rotation_rad":0,"z_order":"a000001","kind":{"type":"card","text_key":"disp-card-1","fill":{"l":0.2,"c":0,"h":0,"a":1}}},"agent_turn":null}"#,
        )
        .unwrap();
        assert!(unsafe { canvas_dispatch_json(handle, dispatch_cmd.as_ptr()) });

        let _ = unsafe { canvas_prepare_frame(handle, 800.0, 600.0) };
        let insp_json = read_and_free_c_string(canvas_inspect_viewport_json(handle));
        let insp: serde_json::Value = serde_json::from_str(&insp_json).unwrap();
        assert_eq!(insp["cards"].as_array().unwrap().len(), 1);

        unsafe { canvas_destroy(handle) };
    }

    #[test]
    fn ffi_create_media_json_rejects_invalid_inputs() {
        let board = CString::new("ffi-media-bad").unwrap();
        let handle = unsafe { canvas_create(board.as_ptr()) };
        assert!(!handle.is_null());

        let invalid_utf8: [u8; 3] = [0xff, 0xfe, 0x00];
        let bad_ptr = invalid_utf8.as_ptr().cast::<c_char>();
        let bad_json = CString::new("{not json}").unwrap();
        assert!(unsafe { canvas_create_media_json(handle, ptr::null()) }.is_null());
        assert!(unsafe { canvas_create_media_json(handle, bad_ptr) }.is_null());
        assert!(unsafe { canvas_create_media_json(handle, bad_json.as_ptr()) }.is_null());

        let bad_hex = "a".repeat(63);
        let bad_media = CString::new(format!(
            r#"{{"items":[{{"source":{{"kind":"image","blob":"{bad_hex}","mime":"image/png"}},"width":200,"height":150}}]}}"#
        ))
        .unwrap();
        assert!(unsafe { canvas_create_media_json(handle, bad_media.as_ptr()) }.is_null());

        unsafe { canvas_destroy(handle) };
    }

    #[test]
    fn ffi_create_media_json_single_and_pdf_column() {
        let board = CString::new("ffi-media").unwrap();
        let handle = unsafe { canvas_create(board.as_ptr()) };
        assert!(!handle.is_null());

        let good_hex = "b".repeat(64);
        let img_spec = CString::new(format!(
            r#"{{"source":{{"kind":"image","blob":"{good_hex}","mime":"image/png"}},"width":400,"height":300,"screen_x":500,"screen_y":350}}"#
        ))
        .unwrap();
        let img_ids_json =
            read_and_free_c_string(unsafe { canvas_create_media_json(handle, img_spec.as_ptr()) });
        let img_ids: Vec<String> = serde_json::from_str(&img_ids_json).unwrap();
        assert_eq!(img_ids.len(), 1);

        let pdf_hex = "c".repeat(64);
        let pdf_spec = CString::new(format!(
            r#"{{"items":[{{"source":{{"kind":"pdf_page","blob":"{pdf_hex}","page_index":0}},"width":600,"height":800,"is_locked":false}},{{"source":{{"kind":"pdf_page","blob":"{pdf_hex}","page_index":1}},"width":600,"height":800,"is_locked":false}},{{"source":{{"kind":"pdf_page","blob":"{pdf_hex}","page_index":2}},"width":600,"height":800,"is_locked":false}}],"screen_x":600,"screen_y":400,"gap":24}}"#
        ))
        .unwrap();
        let pdf_ids_json =
            read_and_free_c_string(unsafe { canvas_create_media_json(handle, pdf_spec.as_ptr()) });
        let pdf_ids: Vec<String> = serde_json::from_str(&pdf_ids_json).unwrap();
        assert_eq!(pdf_ids.len(), 3);

        let _ = unsafe { canvas_prepare_frame(handle, 1200.0, 4000.0) };
        let insp_json = read_and_free_c_string(canvas_inspect_viewport_json(handle));
        let insp: serde_json::Value = serde_json::from_str(&insp_json).unwrap();
        let pdf_pages: Vec<&serde_json::Value> = insp["media"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|m| m["sha256"] == pdf_hex.as_str())
            .collect();
        assert_eq!(pdf_pages.len(), 3);
        let top0 = pdf_pages[0]["top"].as_f64().unwrap();
        let top1 = pdf_pages[1]["top"].as_f64().unwrap();
        let top2 = pdf_pages[2]["top"].as_f64().unwrap();
        assert!((top1 - (top0 + 824.0)).abs() < 0.01);
        assert!((top2 - (top1 + 824.0)).abs() < 0.01);

        assert!(canvas_undo(handle));
        let _ = unsafe { canvas_prepare_frame(handle, 1200.0, 4000.0) };
        let after_undo_json = read_and_free_c_string(canvas_inspect_viewport_json(handle));
        let after_undo: serde_json::Value = serde_json::from_str(&after_undo_json).unwrap();
        assert_eq!(after_undo["media"].as_array().unwrap().len(), 1);

        unsafe { canvas_destroy(handle) };
    }

    fn create_pdf_pages_for_test(
        handle: *mut CanvasHandle,
        sha_char: char,
        page_count: u32,
    ) -> Vec<String> {
        let hex = sha_char.to_string().repeat(64);
        let items: Vec<String> = (0..page_count)
            .map(|p| {
                format!(
                    r#"{{"source":{{"kind":"pdf_page","blob":"{hex}","page_index":{p}}},"width":600,"height":800,"is_locked":false}}"#
                )
            })
            .collect();
        let spec = CString::new(format!(
            r#"{{"items":[{}],"screen_x":600,"screen_y":400,"gap":24}}"#,
            items.join(",")
        ))
        .unwrap();
        let json =
            read_and_free_c_string(unsafe { canvas_create_media_json(handle, spec.as_ptr()) });
        serde_json::from_str(&json).unwrap()
    }

    fn draw_ink_stroke_for_test(handle: *mut CanvasHandle) {
        canvas_set_tool_mode(handle, 1);
        canvas_pointer_down(handle, 100.0, 100.0, 100.0, 0.5);
        let move_pts = [140.0, 120.0, 110.0, 0.6];
        unsafe { canvas_pointer_move_batch(handle, move_pts.as_ptr(), move_pts.len()) };
        canvas_pointer_up(handle, 180.0, 140.0, 120.0, 0.5);
    }

    #[test]
    fn ffi_pdf_lock_then_ink_and_sequential_imports_keep_monotonic_z_order() {
        let board = CString::new("ffi-pdf-ink-z").unwrap();
        let handle = unsafe { canvas_create(board.as_ptr()) };
        assert!(!handle.is_null());
        canvas_sync_connected(handle);

        let pdf1_ids = create_pdf_pages_for_test(handle, 'a', 5);
        let pdf2_ids = create_pdf_pages_for_test(handle, 'b', 3);
        let toggle_lock = CString::new("arrange.toggle_lock").unwrap();
        assert_ne!(
            unsafe { canvas_run_action(handle, toggle_lock.as_ptr(), 1024.0, 768.0) },
            0
        );
        draw_ink_stroke_for_test(handle);

        let pdf3_ids = create_pdf_pages_for_test(handle, 'c', 2);
        assert!(canvas_create_card_centered(handle, 240.0, 140.0));

        let nodes = &unsafe { &*handle }.engine.doc().nodes;
        let z_of = |id: &String| nodes.get(&NodeId(id.clone())).unwrap().z_order.as_str();
        let pdf1_zs: Vec<&str> = pdf1_ids.iter().map(z_of).collect();
        let pdf2_zs: Vec<&str> = pdf2_ids.iter().map(z_of).collect();
        let pdf3_zs: Vec<&str> = pdf3_ids.iter().map(z_of).collect();
        assert_eq!(
            pdf1_zs,
            vec![
                "a000000z000001",
                "a000000z000002",
                "a000000z000003",
                "a000000z000004",
                "a000000z000005",
            ]
        );
        assert_eq!(
            pdf2_zs,
            vec!["a000000z000006", "a000000z000007", "a000000z000008"]
        );

        let ink_z = nodes
            .values()
            .find(|n| matches!(n.kind, NodeKind::Ink(_)))
            .expect("ink stroke must exist")
            .z_order
            .as_str();
        let card_z = nodes
            .values()
            .find(|n| matches!(n.kind, NodeKind::Card { .. }))
            .expect("card must exist")
            .z_order
            .as_str();

        assert!(pdf1_zs.iter().chain(pdf2_zs.iter()).all(|z| ink_z > *z));
        assert!(pdf3_zs.iter().all(|z| *z > ink_z && card_z > *z));

        unsafe { canvas_destroy(handle) };
    }

    #[test]
    fn ffi_alloc_monotonic_z_orders_edge_cases() {
        let seeds = [
            "a999998",
            "a999999",
            "a000000z999998",
            "a000005z000002",
            "b000001",
            "z",
            "",
            "a10",
            "0a000001",
            "~",
        ];
        for seed in seeds {
            let mut eng = CanvasEngine::new(BoardId("z-edge".to_owned()));
            let _ = eng.dispatch(&Command::CreateNode {
                node: Node {
                    id: NodeId("seed-node".to_owned()),
                    parent: None,
                    bounds: Rect::new(0.0, 0.0, 100.0, 100.0),
                    rotation_rad: 0.0,
                    z_order: seed.to_owned(),
                    kind: NodeKind::Media {
                        source: MediaSource::Image {
                            blob: BlobHash("d".repeat(64)),
                            mime: "image/png".to_owned(),
                        },
                        is_locked: false,
                    },
                    extra: BTreeMap::new(),
                },
                agent_turn: None,
            });
            let batch = alloc_monotonic_z_orders(&eng, 3);
            assert_eq!(batch.len(), 3);
            assert!(
                batch[0].as_str() > seed,
                "first z {:?} must be > seed {:?}",
                batch[0],
                seed
            );
            assert!(batch[1] > batch[0]);
            assert!(batch[2] > batch[1]);
        }
    }

    #[test]
    fn ffi_create_media_json_handles_long_z_suffix_without_overflow() {
        assert!(parse_z_suffix("a000000z99999999999999999999").is_none());

        let board = CString::new("ffi-z-overflow").unwrap();
        let handle = unsafe { canvas_create(board.as_ptr()) };
        assert!(!handle.is_null());

        let seed_cmd = CString::new(
            r#"{"cmd":"create_node","node":{"id":"seed-long-z","parent":null,"bounds":{"x":10,"y":20,"width":200,"height":100},"rotation_rad":0,"z_order":"a000000z99999999999999999999","kind":{"type":"card","text_key":"seed-long-z","fill":{"l":0.2,"c":0,"h":0,"a":1}}},"agent_turn":null}"#,
        )
        .unwrap();
        assert!(unsafe { canvas_dispatch_json(handle, seed_cmd.as_ptr()) });

        let good_hex = "e".repeat(64);
        let img_spec = CString::new(format!(
            r#"{{"source":{{"kind":"image","blob":"{good_hex}","mime":"image/png"}},"width":400,"height":300,"screen_x":500,"screen_y":350}}"#
        ))
        .unwrap();
        let ids_ptr = unsafe { canvas_create_media_json(handle, img_spec.as_ptr()) };
        assert!(!ids_ptr.is_null());
        let ids_json = read_and_free_c_string(ids_ptr);
        let ids: Vec<String> = serde_json::from_str(&ids_json).unwrap();
        assert_eq!(ids.len(), 1);

        let nodes = &unsafe { &*handle }.engine.doc().nodes;
        let created_z = nodes.get(&NodeId(ids[0].clone())).unwrap().z_order.as_str();
        assert_eq!(created_z, "a000000z99999999999999999999z000001");

        unsafe { canvas_destroy(handle) };
    }

    #[test]
    fn ffi_needs_redraw_and_take_preserve_across_prepare_frame() {
        assert!(!unsafe { canvas_needs_redraw(std::ptr::null()) });
        assert!(!unsafe { canvas_take_needs_redraw(std::ptr::null_mut()) });

        let board = CString::new("ffi-redraw").unwrap();
        let handle = unsafe { canvas_create(board.as_ptr()) };
        assert!(!handle.is_null());

        let font_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../assets/fonts/dm-sans-latin-wght-normal.ttf");
        let bytes = std::fs::read(&font_path).expect("bundled dm-sans font must exist");
        let key = CString::new("dm-sans-latin-wght-normal").unwrap();
        assert!(unsafe { canvas_register_font(handle, key.as_ptr(), bytes.as_ptr(), bytes.len()) });
        assert!(unsafe { canvas_needs_redraw(handle) });
        let frame_res = unsafe { canvas_prepare_frame(handle, 1280.0, 720.0) };
        assert!(frame_res.rect_float_len == 0 || !frame_res.rect_ptr.is_null());
        assert!(unsafe { canvas_needs_redraw(handle) });
        assert!(unsafe { canvas_take_needs_redraw(handle) });
        assert!(!unsafe { canvas_needs_redraw(handle) });

        unsafe { canvas_destroy(handle) };
    }

    #[test]
    fn ffi_m4b_editing_redraw_and_media_asset_status_guards() {
        let invalid_utf8: [u8; 3] = [0xff, 0xfe, 0x00];
        let bad_ptr = invalid_utf8.as_ptr().cast::<c_char>();
        unsafe {
            canvas_set_editing_section(ptr::null_mut(), ptr::null());
            canvas_set_editing_connector(ptr::null_mut(), ptr::null());
            canvas_set_media_asset_status(ptr::null_mut(), ptr::null(), false, 0, ptr::null());
        }

        let board = CString::new("ffi-m4b").unwrap();
        let handle = unsafe { canvas_create(board.as_ptr()) };
        assert!(!handle.is_null());

        let sha = "a".repeat(64);
        let cmd = CString::new(format!(
            r#"{{"cmd":"replace_nodes","remove":[],"insert":[{{"id":"sec-1","parent":null,"bounds":{{"x":0,"y":0,"width":400,"height":300}},"rotation_rad":0,"z_order":"0a","kind":{{"type":"section","title":"S","fill":{{"l":0.6,"c":0.1,"h":200,"a":0.15}}}}}},{{"id":"m-1","parent":null,"bounds":{{"x":20,"y":20,"width":200,"height":150}},"rotation_rad":0,"z_order":"a1","kind":{{"type":"media","source":{{"kind":"pdf_page","blob":"{sha}","page_index":1}},"is_locked":false}}}}],"agent_turn":null}}"#
        ))
        .unwrap();
        assert!(unsafe { canvas_dispatch_json(handle, cmd.as_ptr()) });
        let _ = unsafe { canvas_take_needs_redraw(handle) };

        let sec_c = CString::new("sec-1").unwrap();
        let conn_c = CString::new("conn-1").unwrap();
        unsafe {
            canvas_set_editing_section(handle, bad_ptr);
            assert!(!canvas_needs_redraw(handle));
            canvas_set_editing_section(handle, sec_c.as_ptr());
            assert!(canvas_take_needs_redraw(handle));
            canvas_set_editing_section(handle, sec_c.as_ptr());
            assert!(!canvas_needs_redraw(handle));
            canvas_set_editing_connector(handle, conn_c.as_ptr());
            assert!(canvas_take_needs_redraw(handle));
        }

        let sha_c = CString::new(sha).unwrap();
        let loaded_c = CString::new("loaded").unwrap();
        let bogus_c = CString::new("unknown_status").unwrap();
        unsafe {
            canvas_set_media_asset_status(handle, sha_c.as_ptr(), true, 1, bad_ptr);
            canvas_set_media_asset_status(handle, sha_c.as_ptr(), true, 1, bogus_c.as_ptr());
            canvas_set_media_asset_status(handle, sha_c.as_ptr(), true, 1, loaded_c.as_ptr());
            assert!(!canvas_needs_redraw(handle));
        }

        let _ = unsafe { canvas_prepare_frame(handle, 1024.0, 768.0) };
        let insp_json = read_and_free_c_string(canvas_inspect_viewport_json(handle));
        let insp: serde_json::Value = serde_json::from_str(&insp_json).unwrap();
        assert_eq!(insp["sections"][0]["isEditing"], true);
        assert_eq!(insp["media"][0]["status"], "loaded");
        assert_eq!(insp["media"][0]["pageIndex"], 1);

        unsafe { canvas_destroy(handle) };
    }
}
