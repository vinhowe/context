//! Unified JSON media creation helper shared by FFI (iPad) and WASM (Web).

use canvas_engine::CanvasEngine;
use canvas_math::{Rect, Vec2};
use canvas_schema::{BlobHash, Command, MediaSource, Node, NodeId, NodeKind};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT_MEDIA_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Deserialize)]
struct RawMediaItem {
    source: Option<MediaSource>,
    kind: Option<String>,
    #[serde(alias = "sha256")]
    blob: Option<String>,
    mime: Option<String>,
    page_index: Option<u32>,
    bounds: Option<Rect>,
    width: Option<f64>,
    height: Option<f64>,
    x: Option<f64>,
    y: Option<f64>,
    is_locked: Option<bool>,
}

#[derive(Deserialize)]
struct RawMediaSpec {
    items: Option<Vec<RawMediaItem>>,
    #[serde(flatten)]
    single: RawMediaItem,
    screen_x: Option<f64>,
    screen_y: Option<f64>,
    gap: Option<f64>,
    select_created: Option<bool>,
}

struct ParsedMediaItem {
    source: MediaSource,
    explicit_bounds: Option<Rect>,
    width: f64,
    height: f64,
    is_locked: bool,
}

impl RawMediaItem {
    fn parse(self) -> Option<ParsedMediaItem> {
        let source = if let Some(src) = self.source {
            src
        } else {
            let blob = BlobHash(self.blob?);
            match self.kind.as_deref()? {
                "image" => MediaSource::Image {
                    blob,
                    mime: self.mime?,
                },
                "pdf_page" => MediaSource::PdfPage {
                    blob,
                    page_index: self.page_index?,
                },
                _ => return None,
            }
        };
        if !source.is_valid() {
            return None;
        }
        let is_locked = self.is_locked.unwrap_or(false);
        if let Some(rect) = self.bounds {
            return (rect.is_valid() && rect.width > 0.0 && rect.height > 0.0).then_some(
                ParsedMediaItem {
                    source,
                    explicit_bounds: Some(rect),
                    width: rect.width,
                    height: rect.height,
                    is_locked,
                },
            );
        }
        let width = self.width.filter(|v| v.is_finite() && *v > 0.0)?;
        let height = self.height.filter(|v| v.is_finite() && *v > 0.0)?;
        let explicit_bounds = match (
            self.x.filter(|v| v.is_finite()),
            self.y.filter(|v| v.is_finite()),
        ) {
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
}

fn alloc_media_node_id(eng: &CanvasEngine, prefix: &str, batch_ids: &[NodeId]) -> NodeId {
    loop {
        let seq = NEXT_MEDIA_SEQ.fetch_add(1, Ordering::Relaxed);
        let cand = NodeId(format!("{prefix}-{}-{seq}", eng.sync.client_id.0));
        if !eng.doc().nodes.contains_key(&cand) && !batch_ids.contains(&cand) {
            return cand;
        }
    }
}

/// Parse a `...z000123` monotonic z-order suffix into `(prefix, numeric_suffix)`.
#[must_use]
pub fn parse_z_suffix(z: &str) -> Option<(&str, u64)> {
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

/// Allocate `count` strictly increasing z-order keys above all existing nodes in `eng`.
#[must_use]
pub fn alloc_monotonic_z_orders(eng: &CanvasEngine, count: usize) -> Vec<String> {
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

fn resolve_media_anchor(
    eng: &CanvasEngine,
    screen_x: Option<f64>,
    screen_y: Option<f64>,
) -> (Vec2, bool) {
    if let (Some(x), Some(y)) = (
        screen_x.filter(|v| v.is_finite()),
        screen_y.filter(|v| v.is_finite()),
    ) {
        return (eng.camera.screen_to_world(Vec2::new(x, y)), true);
    }
    let vp = eng.viewport();
    let center = Vec2::new(vp.x * 0.5, vp.y * 0.5);
    (eng.camera.screen_to_world(center), false)
}

fn build_media_nodes(
    eng: &CanvasEngine,
    screen_anchor: (Option<f64>, Option<f64>),
    gap_opt: Option<f64>,
    items: Vec<ParsedMediaItem>,
) -> Vec<Node> {
    let gap = gap_opt
        .filter(|g| g.is_finite() && *g >= 0.0)
        .unwrap_or(24.0);
    let (anchor_world, has_screen_anchor) =
        resolve_media_anchor(eng, screen_anchor.0, screen_anchor.1);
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
        let id = alloc_media_node_id(eng, "media", &ids);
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

/// Create one or more `NodeKind::Media` nodes atomically from JSON; returns JSON array of created IDs or empty string.
#[must_use]
pub fn create_media_from_json(eng: &mut CanvasEngine, spec_json: &str) -> String {
    let Ok(spec) = serde_json::from_str::<RawMediaSpec>(spec_json) else {
        return String::new();
    };
    let raw_items = match spec.items {
        Some(arr) if !arr.is_empty() => arr,
        Some(_) => return String::new(),
        None => vec![spec.single],
    };
    let Some(parsed_items) = raw_items
        .into_iter()
        .map(RawMediaItem::parse)
        .collect::<Option<Vec<_>>>()
    else {
        return String::new();
    };

    let select_created = spec.select_created.unwrap_or(true);
    let nodes = build_media_nodes(eng, (spec.screen_x, spec.screen_y), spec.gap, parsed_items);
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
