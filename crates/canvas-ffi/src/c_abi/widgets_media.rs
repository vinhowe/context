use super::{CanvasHandle, optional_cstr, with_handle};
use canvas_engine::{CanvasEngine, InkOcrResult, VisibleWidget, WidgetCreateSpec};
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{NodeId, NodeKind};
use core::ffi::{CStr, c_char};
use core::ptr;
use serde::Serialize;
use std::ffi::CString;

fn without_snapshot(mut w: VisibleWidget) -> VisibleWidget {
    w.snapshot_data_url = None;
    w
}

fn fnv1a_64_nonempty(s: &str) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325_u64;
    for b in s.as_bytes() {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    if h == 0 { 1 } else { h }
}

/// Borrowed metadata-only projection of `VisibleWidget` omitting `snapshot_data_url` and `html`
/// (mirroring `ImageAssetMetaView`), eliminating per-field `serde_json::Value` heap churn.
#[derive(Serialize)]
struct VisibleWidgetMetaView<'a> {
    node_id: &'a str,
    bundle_id: &'a str,
    title: Option<&'a str>,
    html: Option<&'a str>,
    html_hash: Option<u64>,
    state_json: &'a str,
    snapshot_data_url: Option<&'a str>,
    summary: Option<&'a str>,
    error_message: Option<&'a str>,
    screen_x: f64,
    screen_y: f64,
    screen_width: f64,
    screen_height: f64,
    rotation_rad: f64,
    zoom: f64,
    is_selected: bool,
    is_interacting: bool,
}

impl<'a> VisibleWidgetMetaView<'a> {
    fn from_widget(w: &'a VisibleWidget) -> Self {
        let html_hash = w
            .html
            .as_deref()
            .and_then(|raw| (!raw.trim().is_empty()).then(|| fnv1a_64_nonempty(raw)));
        Self {
            node_id: &w.node_id,
            bundle_id: &w.bundle_id,
            title: w.title.as_deref(),
            html: None,
            html_hash,
            state_json: &w.state_json,
            snapshot_data_url: None,
            summary: w.summary.as_deref(),
            error_message: w.error_message.as_deref(),
            screen_x: w.screen_x,
            screen_y: w.screen_y,
            screen_width: w.screen_width,
            screen_height: w.screen_height,
            rotation_rad: w.rotation_rad,
            zoom: w.zoom,
            is_selected: w.is_selected,
            is_interacting: w.is_interacting,
        }
    }
}

/// Return visible AI widgets projected to screen coordinates as lightweight JSON omitting both
/// `snapshot_data_url` and `html` (emitting `html_hash` so callers fetch full HTML lazily via
/// `canvas_widget_html` only when spawning a `WebView`).
#[unsafe(no_mangle)]
pub extern "C" fn canvas_visible_widgets_meta_json(
    handle: *mut CanvasHandle,
    viewport_w: f64,
    viewport_h: f64,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        let widgets = eng.visible_widgets(Vec2::new(viewport_w, viewport_h));
        let views: Vec<VisibleWidgetMetaView<'_>> = widgets
            .iter()
            .map(VisibleWidgetMetaView::from_widget)
            .collect();
        serde_json::to_string(&views).unwrap_or_else(|_| "[]".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Return the raw `html` payload for one widget `node_id` (or `NULL` if missing/empty).
/// Caller frees returned non-null string with `canvas_free_string`.
///
/// # Safety
/// `node_id` must be null or a valid NUL-terminated UTF-8 C string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn canvas_widget_html(
    handle: *mut CanvasHandle,
    node_id: *const c_char,
) -> *mut c_char {
    if node_id.is_null() {
        return ptr::null_mut();
    }
    let id = unsafe { CStr::from_ptr(node_id) }.to_str().unwrap_or("");
    let html = with_handle(handle, |eng| {
        let node = eng.sync.view_doc.nodes.get(&NodeId(id.to_owned()))?;
        let NodeKind::Widget { html, .. } = &node.kind else {
            return None;
        };
        html.clone().filter(|s| !s.trim().is_empty())
    });
    html.and_then(|s| CString::new(s).ok())
        .map_or(ptr::null_mut(), CString::into_raw)
}

/// Return visible AI widgets projected to screen coordinates as JSON (without `snapshot_data_url`,
/// which `MetalImagePass` already resolves via epoch-cached `canvas_image_assets_json`).
#[unsafe(no_mangle)]
pub extern "C" fn canvas_visible_widgets_json(
    handle: *mut CanvasHandle,
    viewport_w: f64,
    viewport_h: f64,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        let widgets: Vec<VisibleWidget> = eng
            .visible_widgets(Vec2::new(viewport_w, viewport_h))
            .into_iter()
            .map(without_snapshot)
            .collect();
        serde_json::to_string(&widgets).unwrap_or_else(|_| "[]".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Return active widget interaction session as JSON (`VisibleWidget | null`) without `snapshot_data_url`.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_active_widget_session_json(handle: *mut CanvasHandle) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        let session = eng.active_widget_session().map(without_snapshot);
        serde_json::to_string(&session).unwrap_or_else(|_| "null".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Enter `InteractingWidget` mode for `node_id`; returns JSON `VisibleWidget | null`.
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
        let session = eng
            .begin_widget_interaction(&NodeId(id.to_owned()))
            .map(without_snapshot);
        serde_json::to_string(&session).unwrap_or_else(|_| "null".to_owned())
    });
    CString::new(json).map_or(ptr::null_mut(), CString::into_raw)
}

/// Hit-test a widget at world coordinates `(world_x, world_y)` and activate it.
#[unsafe(no_mangle)]
pub extern "C" fn canvas_begin_widget_interaction_at(
    handle: *mut CanvasHandle,
    world_x: f64,
    world_y: f64,
) -> *mut c_char {
    let json = with_handle(handle, |eng| {
        let session = eng
            .begin_widget_interaction_at(Vec2::new(world_x, world_y))
            .map(without_snapshot);
        serde_json::to_string(&session).unwrap_or_else(|_| "null".to_owned())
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
#[expect(clippy::cast_possible_truncation, reason = "OCR f64 to f32/i64")]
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
#[expect(clippy::cast_possible_truncation, reason = "OCR f64 to f32/i64")]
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
