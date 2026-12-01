use super::{CanvasHandle, with_handle};
use canvas_engine::CanvasEngine;
use canvas_math::Vec2;
use canvas_schema::{ClientId, ClientKind, SyncServerMsg};
use core::ffi::{CStr, c_char};
use core::ptr;
use std::ffi::CString;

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

/// Current authoritative server sequence number hydrated on this engine.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_last_seen_seq(handle: *mut CanvasHandle) -> u64 {
    with_handle(handle, |eng| eng.last_seen_seq())
}
