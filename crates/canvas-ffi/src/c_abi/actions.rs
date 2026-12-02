use super::{CanvasHandle, with_handle};
use canvas_engine::{ActionId, InvocationSource, KeyPress, SelectionHandleHit};
use canvas_math::Vec2;
use canvas_schema::Command;
use core::ffi::{CStr, c_char};
use core::ptr;
use std::ffi::CString;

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

/// Return canonical JSON-encoded style metadata (text size presets + font size bounds); caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_style_schema_json() -> *mut c_char {
    CString::new(canvas_engine::style_schema_json()).map_or(ptr::null_mut(), CString::into_raw)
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
    let fallback = r#"{"effect":"ignored","handled":false,"prefs_changed":false,"toast":null}"#;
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
#[expect(
    clippy::cast_possible_truncation,
    reason = "finite ms timestamp fits i64"
)]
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
    let fallback = r#"{"handled":false,"effect":"ignored","action_id":null,"space_pan":null,"prefs_changed":false,"toast":null}"#;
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
#[expect(
    clippy::cast_possible_truncation,
    reason = "finite ms timestamp fits i64"
)]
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
            "toggle_ui" => 7,
            _ => 0,
        }
    })
}

/// Handle hardware key-up for spring-loaded tool/pan holds (`0=ignored, 1=handled, 5=space_pan_off`).
///
/// # Safety
/// `code` must be null or a valid NUL-terminated UTF-8 C string.
#[expect(
    clippy::cast_possible_truncation,
    reason = "finite ms timestamp fits i64"
)]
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

/// Enable or disable read-only (`view`) action enforcement on this engine.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_set_read_only(handle: *mut CanvasHandle, read_only: bool) {
    with_handle(handle, |eng| eng.set_read_only(read_only));
}

/// Hit-test active selection transform handles at `(screen_x, screen_y)`.
/// Returns `0=none, 1=connector_start, 2=connector_end, 3=rotate_handle, 4=resize, 5=corner_rotate`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_hit_test_selection_handle(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
) -> u8 {
    with_handle(handle, |eng| {
        eng.hit_test_selection_handle(Vec2::new(screen_x, screen_y))
            .map_or(0, SelectionHandleHit::to_u8)
    })
}

/// Resolve double-click / double-tap target at `(screen_x, screen_y)` using canonical Rust priority.
/// Returns JSON `DoubleClickOutcome`; caller frees with `canvas_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_resolve_double_click_at_json(
    handle: *mut CanvasHandle,
    screen_x: f64,
    screen_y: f64,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        serde_json::to_string(&eng.resolve_double_click_at(Vec2::new(screen_x, screen_y)))
            .unwrap_or_else(|_| r#"{"kind":"none"}"#.to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}
