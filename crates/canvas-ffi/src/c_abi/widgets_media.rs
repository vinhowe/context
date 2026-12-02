use super::{CanvasHandle, optional_cstr, with_handle};
use canvas_engine::{CanvasEngine, InkOcrResult, WidgetCreateSpec};
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{BlobHash, Command, MediaSource, Node, NodeId, NodeKind};
use core::ffi::{CStr, c_char};
use core::ptr;
use std::collections::BTreeMap;
use std::ffi::CString;
use std::sync::atomic::{AtomicU64, Ordering};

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

pub(super) fn parse_z_suffix(z: &str) -> Option<(&str, u64)> {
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

pub(super) fn alloc_monotonic_z_orders(eng: &CanvasEngine, count: usize) -> Vec<String> {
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
