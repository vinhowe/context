//! Canonical Semantic Tree projection shared across client VoiceOver/ARIA (`CanvasEngine`)
//! and server AI MCP (`apps/canvas-server`).

use crate::layout_cache::{LayoutRuntime, PerFrameTextMemo};
use crate::scene::EffectiveScene;
use canvas_layout::{RatexMathLayouter, layout_card_styled_with_context};
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{
    MediaSource, Node, NodeId, NodeKind, SemanticNode, SemanticRole, SemanticTree,
};
use canvas_sync::{BoardDoc, TextCrdt};
use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;

struct NodeMeta {
    role: SemanticRole,
    label: String,
    source_id: Option<NodeId>,
    target_id: Option<NodeId>,
    heading_level: Option<u8>,
    spoken_math: Option<String>,
    math_ml: Option<String>,
    markdown_source: Option<String>,
}

/// Whether a scene-graph node carries semantic document content worth projecting
/// to ARIA/VoiceOver and AI MCP inspection.
///
/// Raw un-OCR'd ink strokes are low-level drawing primitives, not semantic document
/// units; only strokes with recognized handwriting (`ocr_text`) enter the semantic tree.
#[must_use]
pub fn is_semantic_leaf(node: &Node) -> bool {
    match &node.kind {
        NodeKind::Ink(stroke) => stroke
            .ocr_text
            .as_deref()
            .is_some_and(|t| !t.trim().is_empty()),
        _ => true,
    }
}

type SemanticChildrenMap = BTreeMap<NodeId, Vec<(f64, f64, NodeId)>>;

struct FnvHasher(u64);

impl FnvHasher {
    const OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
    const PRIME: u64 = 0x0100_0000_01b3;

    const fn new() -> Self {
        Self(Self::OFFSET_BASIS)
    }

    fn bytes(&mut self, data: &[u8]) {
        for &b in data {
            self.0 ^= u64::from(b);
            self.0 = self.0.wrapping_mul(Self::PRIME);
        }
        self.0 ^= 0xff;
        self.0 = self.0.wrapping_mul(Self::PRIME);
    }

    fn int(&mut self, value: u64) {
        self.bytes(&value.to_le_bytes());
    }

    fn float(&mut self, value: f64) {
        self.int(if value == 0.0 { 0 } else { value.to_bits() });
    }
}

fn collect_semantic_children(
    scene: &EffectiveScene<'_>,
    text: &impl TextCrdt,
) -> (SemanticChildrenMap, usize) {
    let mut children_map: SemanticChildrenMap = BTreeMap::new();
    let mut raw_ink_stroke_count = 0usize;
    for node in scene.doc.nodes.values() {
        if !is_semantic_leaf(node) {
            raw_ink_stroke_count += 1;
            continue;
        }
        if let Some(parent_id) = &node.parent {
            let eff = scene.effective_node_bounds(text, node);
            children_map.entry(parent_id.clone()).or_default().push((
                eff.y,
                eff.x,
                node.id.clone(),
            ));
        }
    }
    for kids in children_map.values_mut() {
        kids.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.total_cmp(&b.1)));
    }
    (children_map, raw_ink_stroke_count)
}

fn is_projected_node(node: &Node, children_map: &SemanticChildrenMap) -> bool {
    if !is_semantic_leaf(node) {
        return false;
    }
    if matches!(node.kind, NodeKind::Group) {
        return children_map
            .get(&node.id)
            .is_some_and(|kids| !kids.is_empty());
    }
    true
}

/// Project the canonical Semantic Tree in spatial reading order, populating nested `children`
/// for Groups/Sections and graph `source_id`/`target_id` edges for Elbow Connectors.
///
/// Raw un-OCR'd ink strokes (and ink-only groups) are omitted from `reading_order` and
/// summarized via `raw_ink_stroke_count`.
#[must_use]
pub fn project_semantic_tree(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    camera: Option<Camera>,
) -> SemanticTree {
    project_semantic_tree_with_runtime(doc, text, camera, None)
}

/// Project the canonical Semantic Tree reusing an optional engine [`LayoutRuntime`] & `CardLayoutCache`.
#[must_use]
pub fn project_semantic_tree_with_runtime(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    camera: Option<Camera>,
    runtime: Option<(&Mutex<LayoutRuntime>, u64)>,
) -> SemanticTree {
    let memo_text = PerFrameTextMemo::with_backing(text, HashMap::new());
    let scene = EffectiveScene {
        doc,
        tool: None,
        peers: None,
        layout: runtime,
    };
    let (children_map, raw_ink_stroke_count) = collect_semantic_children(&scene, &memo_text);

    let mut nodes: Vec<SemanticNode> = doc
        .nodes
        .values()
        .filter(|n| is_projected_node(n, &children_map))
        .map(|n| {
            let kids = children_map
                .get(&n.id)
                .map(|list| list.iter().map(|(_, _, id)| id.clone()).collect())
                .unwrap_or_default();
            project_one_node(&scene, &memo_text, n, camera, kids)
        })
        .collect();

    nodes.sort_by(|a, b| {
        a.screen_rect
            .y
            .total_cmp(&b.screen_rect.y)
            .then_with(|| a.screen_rect.x.total_cmp(&b.screen_rect.x))
    });

    SemanticTree {
        reading_order: nodes,
        raw_ink_stroke_count,
    }
}

/// Fast deterministic 64-bit FNV-1a fingerprint of the projected semantic tree.
///
/// Unchanged when raw un-OCR'd ink strokes are drawn, moved, or erased, so clients
/// can skip WASM/FFI JSON serialization and ARIA/VoiceOver diffing during ink strokes.
/// When `camera` is `Some` and at least one semantic node exists, quantized camera
/// state is mixed in so iPad `VoiceOver` frames track pan/zoom without churn on empty
/// or raw-ink-only boards.
#[must_use]
pub fn semantic_tree_hash(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    camera: Option<Camera>,
) -> u64 {
    let scene = EffectiveScene {
        doc,
        tool: None,
        peers: None,
        layout: None,
    };
    let (children_map, _) = collect_semantic_children(&scene, text);
    let mut hasher = FnvHasher::new();
    let mut semantic_count = 0u64;

    for n in doc.nodes.values() {
        if !is_projected_node(n, &children_map) {
            continue;
        }
        semantic_count += 1;
        hasher.bytes(n.id.0.as_bytes());
        if let Some(p) = &n.parent {
            hasher.bytes(p.0.as_bytes());
        } else {
            hasher.int(0);
        }
        hasher.float(n.bounds.x);
        hasher.float(n.bounds.y);
        hasher.float(n.bounds.width);
        hasher.float(n.bounds.height);
        hash_node_kind(&mut hasher, text, n, &children_map);
    }

    if semantic_count == 0 {
        return 0;
    }

    if let Some(cam) = camera {
        hasher.float(cam.origin.x.round());
        hasher.float(cam.origin.y.round());
        hasher.float((Camera::clamped_zoom(cam.zoom) * 1000.0).round());
    }
    hasher.int(semantic_count);
    hasher.0
}

fn hash_node_kind(
    hasher: &mut FnvHasher,
    text: &impl TextCrdt,
    n: &Node,
    children_map: &SemanticChildrenMap,
) {
    match &n.kind {
        NodeKind::Card {
            text_key, style, ..
        } => {
            hasher.int(1);
            hasher.bytes(text.get_text(text_key).as_bytes());
            hasher.float(style.base_font_size);
        }
        NodeKind::Ink(stroke) => {
            hasher.int(2);
            if let Some(t) = stroke.ocr_text.as_deref() {
                hasher.bytes(t.trim().as_bytes());
            }
        }
        NodeKind::Group => {
            hasher.int(3);
            let count = children_map.get(&n.id).map_or(0, Vec::len);
            hasher.int(count as u64);
        }
        NodeKind::Section { title, .. } => {
            hasher.int(4);
            hasher.bytes(title.as_bytes());
            let count = children_map.get(&n.id).map_or(0, Vec::len);
            hasher.int(count as u64);
        }
        NodeKind::Connector {
            start, end, label, ..
        } => {
            hasher.int(5);
            if let Some(id) = start.bound_node_id() {
                hasher.bytes(id.0.as_bytes());
            }
            if let Some(id) = end.bound_node_id() {
                hasher.bytes(id.0.as_bytes());
            }
            if let Some(l) = label.as_deref() {
                hasher.bytes(l.as_bytes());
            }
        }
        NodeKind::Media { source, is_locked } => {
            hasher.int(6);
            hasher.int(u64::from(*is_locked));
            match source {
                MediaSource::Image { blob, mime } => {
                    hasher.int(1);
                    hasher.bytes(blob.0.as_bytes());
                    hasher.bytes(mime.as_bytes());
                }
                MediaSource::PdfPage { blob, page_index } => {
                    hasher.int(2);
                    hasher.bytes(blob.0.as_bytes());
                    hasher.int(u64::from(*page_index));
                }
            }
        }
        NodeKind::Widget {
            bundle_id,
            state_json,
            title,
            summary,
            error_message,
            ..
        } => {
            hasher.int(7);
            hasher.bytes(bundle_id.as_bytes());
            hasher.bytes(state_json.as_bytes());
            if let Some(t) = title.as_deref() {
                hasher.bytes(t.as_bytes());
            }
            if let Some(s) = summary.as_deref() {
                hasher.bytes(s.as_bytes());
            }
            if let Some(e) = error_message.as_deref() {
                hasher.bytes(e.as_bytes());
            }
        }
    }
}

fn project_one_node(
    scene: &EffectiveScene<'_>,
    text: &impl TextCrdt,
    n: &Node,
    camera: Option<Camera>,
    children: Vec<NodeId>,
) -> SemanticNode {
    let eff = scene.effective_node_bounds(text, n);
    let screen_rect = if let Some(cam) = camera {
        let top_left = cam.world_to_screen(Vec2::new(eff.x, eff.y));
        let z = Camera::clamped_zoom(cam.zoom);
        Rect::new(top_left.x, top_left.y, eff.width * z, eff.height * z)
    } else {
        eff
    };
    let meta = describe_node(scene, text, n, children.len());
    SemanticNode {
        id: n.id.clone(),
        role: meta.role,
        label: meta.label,
        screen_rect,
        children,
        source_id: meta.source_id,
        target_id: meta.target_id,
        heading_level: meta.heading_level,
        spoken_math: meta.spoken_math,
        math_ml: meta.math_ml,
        markdown_source: meta.markdown_source,
    }
}

fn simple_meta(role: SemanticRole, label: String, heading_level: Option<u8>) -> NodeMeta {
    NodeMeta {
        role,
        label,
        source_id: None,
        target_id: None,
        heading_level,
        spoken_math: None,
        math_ml: None,
        markdown_source: None,
    }
}

fn describe_node(
    scene: &EffectiveScene<'_>,
    text: &impl TextCrdt,
    n: &Node,
    child_count: usize,
) -> NodeMeta {
    match &n.kind {
        NodeKind::Card {
            text_key, style, ..
        } => {
            let raw = text.get_text(text_key);
            let layout = if let Some((rt, font_gen)) = scene.layout
                && let Ok(mut guard) = rt.lock()
            {
                (*guard.layout_card(&raw, n.bounds.width, style, font_gen)).clone()
            } else {
                layout_card_styled_with_context(
                    &raw,
                    n.bounds.width,
                    style,
                    None,
                    &RatexMathLayouter,
                )
            };
            let label = if layout.spoken_text.is_empty() {
                "Empty card".to_owned()
            } else {
                layout.spoken_text.clone()
            };
            NodeMeta {
                role: SemanticRole::Card,
                label,
                source_id: None,
                target_id: None,
                heading_level: layout.heading_level,
                spoken_math: layout.math_ml.as_ref().map(|_| layout.spoken_text),
                math_ml: layout.math_ml,
                markdown_source: Some(raw),
            }
        }
        NodeKind::Ink(stroke) => {
            let label = stroke
                .ocr_text
                .as_deref()
                .map(str::trim)
                .filter(|t| !t.is_empty())
                .map_or_else(|| "Ink stroke".to_owned(), |t| format!("Handwriting: {t}"));
            simple_meta(SemanticRole::InkStroke, label, None)
        }
        NodeKind::Group => simple_meta(
            SemanticRole::Group,
            format!("Group ({child_count} items)"),
            None,
        ),
        NodeKind::Section { title, .. } => {
            let label = if title.trim().is_empty() {
                "Untitled section".to_owned()
            } else {
                format!("Section: {title}")
            };
            simple_meta(SemanticRole::Section, label, Some(2))
        }
        NodeKind::Connector {
            start, end, label, ..
        } => describe_connector_meta(start, end, label.as_deref()),
        NodeKind::Media { source, is_locked } => simple_meta(
            SemanticRole::Media,
            describe_media_label(source, *is_locked),
            None,
        ),
        NodeKind::Widget {
            bundle_id,
            state_json,
            title,
            summary,
            error_message,
            ..
        } => {
            let label = describe_widget_label(
                bundle_id,
                state_json,
                title.as_deref(),
                summary.as_deref(),
                error_message.as_deref(),
            );
            simple_meta(SemanticRole::Widget, label, None)
        }
    }
}

fn describe_connector_meta(
    start: &canvas_schema::ConnectorEndpoint,
    end: &canvas_schema::ConnectorEndpoint,
    label: Option<&str>,
) -> NodeMeta {
    let src = start.bound_node_id().cloned();
    let dst = end.bound_node_id().cloned();
    let base = match (&src, &dst) {
        (Some(a), Some(b)) => format!("Connector from {} to {}", a.0, b.0),
        (Some(a), None) => format!("Connector from {}", a.0),
        (None, Some(b)) => format!("Connector to {}", b.0),
        (None, None) => "Connector".to_owned(),
    };
    let text_label = label
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map_or(base.clone(), |t| format!("{t} ({base})"));
    NodeMeta {
        source_id: src,
        target_id: dst,
        ..simple_meta(SemanticRole::Connector, text_label, None)
    }
}

fn describe_media_label(source: &MediaSource, is_locked: bool) -> String {
    let base = match source {
        MediaSource::Image { mime, .. } => {
            let subtype = mime
                .split_once('/')
                .map(|(_, sub)| sub.trim())
                .filter(|s| !s.is_empty());
            match subtype {
                Some(sub) => format!("Image ({})", sub.to_ascii_uppercase()),
                None => "Image".to_owned(),
            }
        }
        MediaSource::PdfPage { page_index, .. } => {
            format!("PDF page {}", page_index.saturating_add(1))
        }
    };
    if is_locked {
        format!("{base} (Locked)")
    } else {
        base
    }
}

fn describe_widget_label(
    bundle_id: &str,
    state_json: &str,
    title: Option<&str>,
    summary: Option<&str>,
    error_message: Option<&str>,
) -> String {
    let base = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map_or_else(|| format!("Widget {bundle_id}"), str::to_owned);
    if let Some(err) = error_message.map(str::trim).filter(|s| !s.is_empty()) {
        return format!("{base} (Error: {err})");
    }
    if let Some(sum) = summary.map(str::trim).filter(|s| !s.is_empty()) {
        return format!("{base}: {sum}");
    }
    if let Some(preview) = concise_state_preview(state_json) {
        return format!("{base}: {preview}");
    }
    base
}

fn concise_state_preview(state_json: &str) -> Option<String> {
    let parsed: serde_json::Value = serde_json::from_str(state_json).ok()?;
    let preview = match parsed {
        serde_json::Value::Object(map) if !map.is_empty() => map
            .iter()
            .take(3)
            .map(|(k, v)| match v {
                serde_json::Value::String(s) => format!("{k}={s}"),
                serde_json::Value::Number(n) => format!("{k}={n}"),
                serde_json::Value::Bool(b) => format!("{k}={b}"),
                _ => k.clone(),
            })
            .collect::<Vec<_>>()
            .join(", "),
        serde_json::Value::String(s) if !s.trim().is_empty() => s.trim().to_owned(),
        _ => return None,
    };
    let clipped: String = preview.chars().take(80).collect();
    if clipped.is_empty() {
        None
    } else {
        Some(clipped)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use canvas_math::Oklch;
    use canvas_schema::{BoardId, InkPointDelta, InkStroke};
    use canvas_sync::PlainTextCrdt;

    fn node_with_kind(id: &str, kind: NodeKind) -> Node {
        Node {
            id: NodeId(id.to_owned()),
            parent: None,
            bounds: Rect::new(0.0, 0.0, 200.0, 120.0),
            rotation_rad: 0.0,
            z_order: "a00001".to_owned(),
            kind,
            extra: BTreeMap::new(),
        }
    }

    fn ink_node(id: &str, ocr_text: Option<&str>) -> Node {
        node_with_kind(
            id,
            NodeKind::Ink(InkStroke {
                origin: Vec2::ZERO,
                created_at_ms: 1,
                color: Oklch::new(0.2, 0.0, 0.0, 1.0),
                base_width: 2.0,
                points: vec![InkPointDelta {
                    dx: 0.0,
                    dy: 0.0,
                    dt_ms: 0,
                    pressure: 0.5,
                    tilt_x: 0.0,
                    tilt_y: 0.0,
                }],
                ocr_text: ocr_text.map(str::to_owned),
                ocr_confidence: ocr_text.map(|_| 0.91),
                ocr_lang: ocr_text.map(|_| "en".to_owned()),
                ocr_updated_at_ms: ocr_text.map(|_| 10),
            }),
        )
    }

    #[test]
    fn projects_ink_ocr_into_semantic_tree() {
        let mut doc = BoardDoc::new(BoardId("sem-ink".to_owned()));
        let text = PlainTextCrdt::default();
        doc.nodes
            .insert(NodeId("ink-raw".to_owned()), ink_node("ink-raw", None));
        doc.nodes.insert(
            NodeId("ink-blank".to_owned()),
            ink_node("ink-blank", Some("   ")),
        );
        doc.nodes.insert(
            NodeId("ink-ocr".to_owned()),
            ink_node("ink-ocr", Some("  Q4 roadmap  ")),
        );

        let tree = project_semantic_tree(&doc, &text, None);
        assert_eq!(tree.raw_ink_stroke_count, 2);
        let labels: BTreeMap<String, String> = tree
            .reading_order
            .into_iter()
            .map(|n| (n.id.0, n.label))
            .collect();
        assert!(!labels.contains_key("ink-raw"));
        assert!(!labels.contains_key("ink-blank"));
        assert_eq!(
            labels.get("ink-ocr").map(String::as_str),
            Some("Handwriting: Q4 roadmap")
        );
    }

    #[test]
    fn omits_raw_ink_only_groups_and_keeps_semantic_hash_stable_across_raw_ink() {
        let mut doc = BoardDoc::new(BoardId("sem-hash".to_owned()));
        let text = PlainTextCrdt::default();
        let cam = Camera::default();

        assert_eq!(semantic_tree_hash(&doc, &text, None), 0);
        assert_eq!(semantic_tree_hash(&doc, &text, Some(cam)), 0);

        // Adding raw ink strokes and a raw-ink-only group must NOT enter reading_order or change hash.
        let mut grp = node_with_kind("grp-ink", NodeKind::Group);
        grp.bounds = Rect::new(0.0, 0.0, 100.0, 100.0);
        doc.nodes.insert(NodeId("grp-ink".to_owned()), grp);
        let mut raw_child = ink_node("ink-1", None);
        raw_child.parent = Some(NodeId("grp-ink".to_owned()));
        doc.nodes.insert(NodeId("ink-1".to_owned()), raw_child);

        let tree = project_semantic_tree(&doc, &text, None);
        assert!(tree.reading_order.is_empty());
        assert_eq!(tree.raw_ink_stroke_count, 1);
        assert_eq!(semantic_tree_hash(&doc, &text, None), 0);

        // Adding a semantic Section changes the hash; adding more raw ink does NOT.
        doc.nodes.insert(
            NodeId("sec-1".to_owned()),
            node_with_kind(
                "sec-1",
                NodeKind::Section {
                    title: "Architecture".to_owned(),
                    fill: Oklch::new(0.2, 0.0, 0.0, 0.1),
                },
            ),
        );
        let h_before = semantic_tree_hash(&doc, &text, None);
        assert_ne!(h_before, 0);

        doc.nodes
            .insert(NodeId("ink-2".to_owned()), ink_node("ink-2", None));
        assert_eq!(semantic_tree_hash(&doc, &text, None), h_before);

        // Writing OCR text onto ink-2 DOES change the semantic hash and adds it to reading_order.
        doc.nodes.insert(
            NodeId("ink-2".to_owned()),
            ink_node("ink-2", Some("Recognized note")),
        );
        let h_after = semantic_tree_hash(&doc, &text, None);
        assert_ne!(h_after, h_before);
        let tree_after = project_semantic_tree(&doc, &text, None);
        assert_eq!(tree_after.reading_order.len(), 2);
        assert_eq!(tree_after.raw_ink_stroke_count, 1);
    }

    #[test]
    fn projects_widget_metadata_and_errors_into_semantic_tree() {
        let mut doc = BoardDoc::new(BoardId("sem-w".to_owned()));
        let text = PlainTextCrdt::default();
        doc.nodes.insert(
            NodeId("w-ok".to_owned()),
            node_with_kind(
                "w-ok",
                NodeKind::Widget {
                    bundle_id: "ai.poll".to_owned(),
                    state_json: r#"{"votes":4}"#.to_owned(),
                    title: Some("Team Poll".to_owned()),
                    html: None,
                    snapshot_data_url: None,
                    summary: Some("4 votes cast".to_owned()),
                    error_message: None,
                },
            ),
        );
        doc.nodes.insert(
            NodeId("w-err".to_owned()),
            node_with_kind(
                "w-err",
                NodeKind::Widget {
                    bundle_id: "ai.chart".to_owned(),
                    state_json: "{}".to_owned(),
                    title: Some("Chart".to_owned()),
                    html: None,
                    snapshot_data_url: None,
                    summary: Some("stale".to_owned()),
                    error_message: Some("Timed out".to_owned()),
                },
            ),
        );
        doc.nodes.insert(
            NodeId("w-state".to_owned()),
            node_with_kind(
                "w-state",
                NodeKind::Widget {
                    bundle_id: "ai.timer".to_owned(),
                    state_json: r#"{"minutes":25}"#.to_owned(),
                    title: None,
                    html: None,
                    snapshot_data_url: None,
                    summary: None,
                    error_message: None,
                },
            ),
        );

        let tree = project_semantic_tree(&doc, &text, None);
        let labels: BTreeMap<String, String> = tree
            .reading_order
            .into_iter()
            .map(|n| (n.id.0, n.label))
            .collect();
        assert_eq!(
            labels.get("w-ok").map(String::as_str),
            Some("Team Poll: 4 votes cast")
        );
        assert_eq!(
            labels.get("w-err").map(String::as_str),
            Some("Chart (Error: Timed out)")
        );
        assert_eq!(
            labels.get("w-state").map(String::as_str),
            Some("Widget ai.timer: minutes=25")
        );
    }
}
