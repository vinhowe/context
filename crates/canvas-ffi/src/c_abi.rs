use canvas_engine::{
    ActionId, CanvasEngine, InkOcrResult, InputModality, InvocationSource, KeyPress, ToolMode,
    WidgetCreateSpec,
};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{
    BoardId, ClientId, ClientKind, ConnectorCap, EraserMode, InputEvent, NodeId, StylusSample,
    SyncServerMsg, TextAlign, TextFont,
};
use canvas_sync::Utf16Splice;
use core::ffi::{CStr, c_char};
use core::ptr;
use std::ffi::CString;
use std::panic::{AssertUnwindSafe, catch_unwind};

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
        }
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

#[unsafe(no_mangle)]
pub extern "C" fn canvas_add_color_oklch(
    handle: *mut CanvasHandle,
    l: f32,
    c: f32,
    h: f32,
) -> usize {
    with_handle(handle, |eng| {
        eng.prefs
            .add_color(Oklch::new(l.clamp(0.0, 1.0), c.max(0.0), h, 1.0))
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
    with_handle(handle, |eng| {
        eng.set_selection_ink_color(Oklch::new(l.clamp(0.0, 1.0), c.max(0.0), h, 1.0));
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

#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_selection_section_fill(
    handle: *mut CanvasHandle,
    l: f32,
    c: f32,
    h: f32,
) {
    with_handle(handle, |eng| {
        eng.set_selection_section_fill(Oklch::new(l.clamp(0.0, 1.0), c.max(0.0), h, 0.16));
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_selection_connector_color(
    handle: *mut CanvasHandle,
    l: f32,
    c: f32,
    h: f32,
) {
    with_handle(handle, |eng| {
        eng.set_selection_connector_color(Oklch::new(l.clamp(0.0, 1.0), c.max(0.0), h, 1.0));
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
        let (rect_ptr, rect_float_len, ink_ptr, ink_float_len, draw_op_ptr, draw_op_float_len) = {
            let frame = h.engine.prepare_frame(Vec2::new(viewport_w, viewport_h));
            let r_ptr = if frame.rect_floats.is_empty() {
                ptr::null()
            } else {
                frame.rect_floats.as_ptr()
            };
            let i_ptr = if frame.ink_floats.is_empty() {
                ptr::null()
            } else {
                frame.ink_floats.as_ptr()
            };
            let op_ptr = if frame.draw_ops.is_empty() {
                ptr::null()
            } else {
                frame.draw_ops.as_ptr()
            };
            (
                r_ptr,
                frame.rect_floats.len(),
                i_ptr,
                frame.ink_floats.len(),
                op_ptr,
                frame.draw_ops.len(),
            )
        };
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
        }
    }))
    .unwrap_or_else(|_| CanvasFrameView::empty())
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
}
