//! Canonical Semantic Tree projection shared across client VoiceOver/ARIA (`CanvasEngine`)
//! and server AI MCP (`apps/canvas-server`).

use crate::layout_cache::{LayoutRuntime, PerFrameTextMemo};
use crate::pack_viewport::cache::Fnv1aHasher;
use crate::scene::EffectiveScene;
use canvas_layout::{RatexMathLayouter, layout_card_styled_with_context};
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{
    MediaSource, Node, NodeId, NodeKind, SemanticNode, SemanticRole, SemanticTree,
};
use canvas_sync::{BoardDoc, TextCrdt};
use core::hash::{Hash, Hasher};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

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

fn collect_semantic_child_counts(doc: &BoardDoc) -> HashMap<&NodeId, usize> {
    let mut counts = HashMap::new();
    for node in doc.nodes.values() {
        if !is_semantic_leaf(node) {
            continue;
        }
        if let Some(parent_id) = &node.parent {
            *counts.entry(parent_id).or_insert(0) += 1;
        }
    }
    counts
}

fn is_projected_with_counts(node: &Node, child_counts: &HashMap<&NodeId, usize>) -> bool {
    if !is_semantic_leaf(node) {
        return false;
    }
    if matches!(node.kind, NodeKind::Group) {
        return child_counts.get(&node.id).copied().unwrap_or(0) > 0;
    }
    true
}

/// Fast deterministic 64-bit FNV-1a fingerprint of the projected semantic tree.
///
/// Unchanged when raw un-OCR'd ink strokes are drawn, moved, or erased, so clients
/// can skip WASM/FFI JSON serialization and ARIA/VoiceOver diffing during ink strokes.
/// When `camera` is `Some` and at least one semantic node exists, quantized camera
/// state is mixed in so iPad `VoiceOver` frames track pan/zoom without churn on empty
/// or raw-ink-only boards.
#[must_use]
pub fn semantic_tree_hash(doc: &BoardDoc, text: &impl TextCrdt, camera: Option<Camera>) -> u64 {
    let child_counts = collect_semantic_child_counts(doc);
    let mut h = Fnv1aHasher::new();
    let mut semantic_count = 0u64;

    for n in doc.nodes.values() {
        if !is_projected_with_counts(n, &child_counts) {
            continue;
        }
        semantic_count += 1;
        n.id.0.hash(&mut h);
        n.parent.as_ref().map(|p| p.0.as_str()).hash(&mut h);
        for v in [n.bounds.x, n.bounds.y, n.bounds.width, n.bounds.height] {
            h.write_f64(v);
        }
        hash_node_kind(&mut h, text, n, &child_counts);
    }

    if semantic_count == 0 {
        return 0;
    }

    if let Some(cam) = camera {
        h.write_f64(cam.origin.x.round());
        h.write_f64(cam.origin.y.round());
        h.write_f64((Camera::clamped_zoom(cam.zoom) * 1000.0).round());
    }
    h.write_u64(semantic_count);
    h.finish()
}

fn hash_node_kind(
    h: &mut Fnv1aHasher,
    text: &impl TextCrdt,
    n: &Node,
    child_counts: &HashMap<&NodeId, usize>,
) {
    match &n.kind {
        NodeKind::Card {
            text_key, style, ..
        } => {
            let body = text.get_text_arc(text_key);
            (1_u8, body.as_ref()).hash(h);
            h.write_f64(style.base_font_size);
        }
        NodeKind::Ink(stroke) => {
            (2_u8, stroke.ocr_text.as_deref().map(str::trim)).hash(h);
        }
        NodeKind::Group => {
            (3_u8, child_counts.get(&n.id).copied().unwrap_or(0)).hash(h);
        }
        NodeKind::Section { title, .. } => {
            (4_u8, title, child_counts.get(&n.id).copied().unwrap_or(0)).hash(h);
        }
        NodeKind::Connector {
            start, end, label, ..
        } => {
            (
                5_u8,
                start.bound_node_id().map(|id| id.0.as_str()),
                end.bound_node_id().map(|id| id.0.as_str()),
                label.as_deref(),
            )
                .hash(h);
        }
        NodeKind::Media { source, is_locked } => {
            (6_u8, is_locked).hash(h);
            match source {
                MediaSource::Image { blob, mime } => (1_u8, &blob.0, mime).hash(h),
                MediaSource::PdfPage { blob, page_index } => (2_u8, &blob.0, page_index).hash(h),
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
            (
                7_u8,
                bundle_id,
                state_json,
                title.as_deref(),
                summary.as_deref(),
                error_message.as_deref(),
            )
                .hash(h);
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
                guard.layout_card(&raw, n.bounds.width, style, font_gen)
            } else {
                Arc::new(layout_card_styled_with_context(
                    &raw,
                    n.bounds.width,
                    style,
                    None,
                    &RatexMathLayouter,
                ))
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
                spoken_math: layout.math_ml.as_ref().map(|_| layout.spoken_text.clone()),
                math_ml: layout.math_ml.clone(),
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

pub(crate) fn concise_state_preview(state_json: &str) -> Option<String> {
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
#[path = "semantic_tests.rs"]
mod tests;
