use super::{CanvasHandle, with_handle};
use canvas_engine::CanvasEngine;
use canvas_math::{Rect, Vec2};
use canvas_schema::{BlobHash, Command, MediaSource, Node, NodeId, NodeKind};
use core::ffi::{CStr, c_char};
use core::ptr;
use std::collections::BTreeMap;
use std::ffi::CString;
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT_MEDIA_SEQ: AtomicU64 = AtomicU64::new(1);

struct ParsedMediaItem {
    source: MediaSource,
    explicit_bounds: Option<Rect>,
    width: f64,
    height: f64,
    is_locked: bool,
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
    } else if let Some(single) = parse_media_item(&val) {
        parsed_items.push(single);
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
