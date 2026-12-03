//! Multi-select Align and Distribute commands using atomic `Command::UpdateNodes`.

use crate::CanvasEngine;
use crate::clipboard::detach_external_connector_endpoints;
use crate::geometry::{descendants_of, is_descendant_or_self, node_world_aabb, translate_node};
use canvas_math::{Rect, Vec2};
use canvas_schema::{Command, Node, NodeId, NodeKind};
use std::collections::BTreeSet;

/// Alignment mode for multi-select (`>= 2` items).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AlignAxis {
    Left,
    Center,
    Right,
    Top,
    Middle,
    Bottom,
}

/// Equal-spacing distribution axis (`>= 3` items).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DistributeAxis {
    Horizontal,
    Vertical,
}

struct RootBox {
    id: NodeId,
    aabb: Rect,
}

fn collect_selected_roots(engine: &CanvasEngine) -> Vec<RootBox> {
    let selected = &engine.selection;
    let mut roots = Vec::with_capacity(selected.len());
    for id in selected {
        let Some(node) = engine.sync.view_doc.nodes.get(id) else {
            continue;
        };
        if node.is_locked() {
            continue;
        }
        let has_selected_ancestor = selected
            .iter()
            .any(|other| other != id && is_descendant_or_self(&engine.sync.view_doc, id, other));
        if has_selected_ancestor {
            continue;
        }
        let aabb = node_world_aabb(&engine.sync.view_doc, node, &engine.sync.text);
        roots.push(RootBox {
            id: id.clone(),
            aabb,
        });
    }
    roots
}

fn commit_root_deltas(engine: &mut CanvasEngine, deltas: Vec<(NodeId, Vec2)>) {
    let mut moving_ids = BTreeSet::new();
    let mut per_node_delta: Vec<(NodeId, Vec2)> = Vec::new();
    for (root_id, delta) in deltas {
        if delta.length_sq() <= 1e-8 {
            continue;
        }
        if moving_ids.insert(root_id.clone()) {
            per_node_delta.push((root_id.clone(), delta));
        }
        if let Some(node) = engine.sync.view_doc.nodes.get(&root_id)
            && matches!(node.kind, NodeKind::Group | NodeKind::Section { .. })
        {
            for desc in descendants_of(&engine.sync.view_doc, &root_id) {
                if engine
                    .sync
                    .view_doc
                    .nodes
                    .get(&desc)
                    .is_some_and(|n| !n.is_locked())
                    && moving_ids.insert(desc.clone())
                {
                    per_node_delta.push((desc, delta));
                }
            }
        }
    }

    let mut updated_nodes: Vec<Node> = Vec::with_capacity(per_node_delta.len());
    for (id, delta) in per_node_delta {
        let Some(orig) = engine.sync.view_doc.nodes.get(&id) else {
            continue;
        };
        if orig.is_locked() {
            continue;
        }
        let mut next = orig.clone();
        detach_external_connector_endpoints(
            &engine.sync.view_doc,
            &engine.sync.text,
            &mut next,
            &moving_ids,
        );
        translate_node(&mut next, delta);
        updated_nodes.push(next);
    }

    if !updated_nodes.is_empty() {
        let _ = engine.dispatch(&Command::UpdateNodes {
            nodes: updated_nodes,
            agent_turn: None,
        });
    }
}

/// Align `>= 2` selected nodes along `axis` atomically via `Command::UpdateNodes`.
pub fn align_selection(engine: &mut CanvasEngine, axis: AlignAxis) {
    let roots = collect_selected_roots(engine);
    if roots.len() < 2 {
        return;
    }
    let min_x = roots.iter().map(|r| r.aabb.x).fold(f64::INFINITY, f64::min);
    let max_x = roots
        .iter()
        .map(|r| r.aabb.x + r.aabb.width)
        .fold(f64::NEG_INFINITY, f64::max);
    let min_y = roots.iter().map(|r| r.aabb.y).fold(f64::INFINITY, f64::min);
    let max_y = roots
        .iter()
        .map(|r| r.aabb.y + r.aabb.height)
        .fold(f64::NEG_INFINITY, f64::max);
    let center_x = (min_x + max_x) * 0.5;
    let center_y = (min_y + max_y) * 0.5;

    let deltas = roots
        .into_iter()
        .map(|r| {
            let delta = match axis {
                AlignAxis::Left => Vec2::new(min_x - r.aabb.x, 0.0),
                AlignAxis::Center => Vec2::new(center_x - (r.aabb.x + r.aabb.width * 0.5), 0.0),
                AlignAxis::Right => Vec2::new(max_x - (r.aabb.x + r.aabb.width), 0.0),
                AlignAxis::Top => Vec2::new(0.0, min_y - r.aabb.y),
                AlignAxis::Middle => Vec2::new(0.0, center_y - (r.aabb.y + r.aabb.height * 0.5)),
                AlignAxis::Bottom => Vec2::new(0.0, max_y - (r.aabb.y + r.aabb.height)),
            };
            (r.id, delta)
        })
        .collect();
    commit_root_deltas(engine, deltas);
}

/// Distribute `>= 3` selected nodes with equal edge-to-edge spacing along `axis`.
pub fn distribute_selection(engine: &mut CanvasEngine, axis: DistributeAxis) {
    let mut roots = collect_selected_roots(engine);
    if roots.len() < 3 {
        return;
    }
    let start_pos = |r: &RootBox| match axis {
        DistributeAxis::Horizontal => r.aabb.x,
        DistributeAxis::Vertical => r.aabb.y,
    };
    let span = |r: &RootBox| match axis {
        DistributeAxis::Horizontal => r.aabb.width,
        DistributeAxis::Vertical => r.aabb.height,
    };
    roots.sort_by(|a, b| {
        (start_pos(a) + span(a) * 0.5)
            .total_cmp(&(start_pos(b) + span(b) * 0.5))
            .then_with(|| a.id.0.cmp(&b.id.0))
    });

    let Some(first) = roots.first() else {
        return;
    };
    let Some(last) = roots.last() else {
        return;
    };
    let total_span = (start_pos(last) + span(last)) - start_pos(first);
    let occupied: f64 = roots.iter().map(&span).sum();
    #[expect(clippy::cast_precision_loss, reason = "selection count to f64 divisor")]
    let gap = (total_span - occupied) / ((roots.len() - 1) as f64);

    let mut cursor = start_pos(first) + span(first) + gap;
    let mut deltas = Vec::with_capacity(roots.len().saturating_sub(2));
    for r in roots.iter().skip(1).take(roots.len().saturating_sub(2)) {
        let diff = cursor - start_pos(r);
        let delta = match axis {
            DistributeAxis::Horizontal => Vec2::new(diff, 0.0),
            DistributeAxis::Vertical => Vec2::new(0.0, diff),
        };
        deltas.push((r.id.clone(), delta));
        cursor += span(r) + gap;
    }
    commit_root_deltas(engine, deltas);
}

impl CanvasEngine {
    /// Resize a single unlocked node's world bounds (keeping top-left origin) via undoable `Command::UpdateNodes`.
    pub fn resize_node(&mut self, node_id: &NodeId, width: f64, height: f64) -> bool {
        if !width.is_finite() || !height.is_finite() || width < 32.0 || height < 32.0 {
            return false;
        }
        let Some(mut next) = self.sync.view_doc.nodes.get(node_id).cloned() else {
            return false;
        };
        if next.is_locked() {
            return false;
        }
        if (next.bounds.width - width).abs() < 1e-6 && (next.bounds.height - height).abs() < 1e-6 {
            return false;
        }
        next.bounds.width = width;
        next.bounds.height = height;
        self.dispatch(&Command::UpdateNodes {
            nodes: vec![next],
            agent_turn: None,
        })
        .is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::WidgetCreateSpec;
    use canvas_schema::BoardId;

    #[test]
    fn resize_node_updates_bounds_and_supports_undo() {
        let mut engine = CanvasEngine::new(BoardId("board-resize".to_owned()));
        let id = engine
            .create_widget(
                Rect::new(10.0, 20.0, 390.0, 700.0),
                WidgetCreateSpec {
                    bundle_id: "app.frame".to_owned(),
                    title: Some("HN".to_owned()),
                    html: None,
                    state_json: r#"{"url":"https://news.ycombinator.com"}"#.to_owned(),
                    summary: None,
                },
            )
            .expect("create widget");
        assert!(engine.resize_node(&id, 1280.0, 800.0));
        let bounds = engine.doc().nodes.get(&id).expect("node").bounds;
        assert_eq!(bounds, Rect::new(10.0, 20.0, 1280.0, 800.0));
        assert!(!engine.resize_node(&id, 1280.0, 800.0));
        assert!(!engine.resize_node(&id, 10.0, 800.0));
        assert!(!engine.resize_node(&id, f64::NAN, 800.0));
        assert!(engine.undo());
        let restored = engine.doc().nodes.get(&id).expect("node").bounds;
        assert_eq!(restored, Rect::new(10.0, 20.0, 390.0, 700.0));
    }
}
