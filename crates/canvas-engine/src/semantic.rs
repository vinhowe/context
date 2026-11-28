//! Canonical Semantic Tree projection shared across client VoiceOver/ARIA (`CanvasEngine`)
//! and server AI MCP (`apps/canvas-server`).

use crate::geometry::effective_node_bounds;
use canvas_layout::layout_card_styled;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{Node, NodeId, NodeKind, SemanticNode, SemanticRole, SemanticTree};
use canvas_sync::{BoardDoc, TextCrdt};
use std::collections::BTreeMap;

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

/// Project the canonical Semantic Tree in spatial reading order, populating nested `children`
/// for Groups/Sections and graph `source_id`/`target_id` edges for Elbow Connectors.
#[must_use]
pub fn project_semantic_tree(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    camera: Option<Camera>,
) -> SemanticTree {
    let mut children_map: BTreeMap<NodeId, Vec<(f64, f64, NodeId)>> = BTreeMap::new();
    for node in doc.nodes.values() {
        if let Some(parent_id) = &node.parent {
            let eff = effective_node_bounds(doc, text, node);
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

    let mut nodes: Vec<SemanticNode> = doc
        .nodes
        .values()
        .map(|n| {
            let kids = children_map
                .get(&n.id)
                .map(|list| list.iter().map(|(_, _, id)| id.clone()).collect())
                .unwrap_or_default();
            project_one_node(doc, text, n, camera, kids)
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
    }
}

fn project_one_node(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    n: &Node,
    camera: Option<Camera>,
    children: Vec<NodeId>,
) -> SemanticNode {
    let eff = effective_node_bounds(doc, text, n);
    let screen_rect = if let Some(cam) = camera {
        let top_left = cam.world_to_screen(Vec2::new(eff.x, eff.y));
        let z = Camera::clamped_zoom(cam.zoom);
        Rect::new(top_left.x, top_left.y, eff.width * z, eff.height * z)
    } else {
        eff
    };
    let meta = describe_node(text, n, children.len());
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

fn describe_node(text: &impl TextCrdt, n: &Node, child_count: usize) -> NodeMeta {
    match &n.kind {
        NodeKind::Card {
            text_key, style, ..
        } => {
            let raw = text.get_text(text_key);
            let layout = layout_card_styled(&raw, n.bounds.width, style);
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
        NodeKind::Ink(_) => simple_meta(SemanticRole::InkStroke, "Ink stroke".to_owned(), None),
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
        } => {
            let src = start.bound_node_id().cloned();
            let dst = end.bound_node_id().cloned();
            let base = match (&src, &dst) {
                (Some(a), Some(b)) => format!("Connector from {} to {}", a.0, b.0),
                (Some(a), None) => format!("Connector from {}", a.0),
                (None, Some(b)) => format!("Connector to {}", b.0),
                (None, None) => "Connector".to_owned(),
            };
            let text_label = label
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map_or(base.clone(), |t| format!("{t} ({base})"));
            NodeMeta {
                source_id: src,
                target_id: dst,
                ..simple_meta(SemanticRole::Connector, text_label, None)
            }
        }
        NodeKind::Media { .. } => simple_meta(SemanticRole::Media, "Media".to_owned(), None),
        NodeKind::Widget { bundle_id, .. } => {
            simple_meta(SemanticRole::Widget, format!("Widget {bundle_id}"), None)
        }
    }
}
