//! Group (`⌘G` / `⇧⌘G`), `FigJam` Section (`⇧S`), and Connector mutation commands.

use crate::CanvasEngine;
use crate::actions::ActionEffect;
use crate::geometry::{
    descendants_of, effective_node_bounds, is_descendant_or_self, rect_center, section_at_point,
    union_node_aabbs,
};
use crate::state::{ToolMode, ToolState};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{Command, ConnectorCap, Node, NodeId, NodeKind};
use std::collections::{BTreeMap, BTreeSet};

const DEFAULT_SECTION_W: f64 = 420.0;
const DEFAULT_SECTION_H: f64 = 280.0;
const MIN_SECTION_W: f64 = 160.0;
const MIN_SECTION_H: f64 = 120.0;

fn connector_binds_outside(node: &Node, covered_ids: &BTreeSet<NodeId>) -> bool {
    let NodeKind::Connector { start, end, .. } = &node.kind else {
        return false;
    };
    let start_out = start
        .bound_node_id()
        .is_some_and(|id| !covered_ids.contains(id));
    let end_out = end
        .bound_node_id()
        .is_some_and(|id| !covered_ids.contains(id));
    start_out || end_out
}

/// Collect selected nodes eligible to join a new `Group` (`FigJam` rule: connectors bound to
/// a target outside the group stay outside so they route cleanly without stretching the group).
fn groupable_selected_nodes(engine: &CanvasEngine) -> Vec<Node> {
    let mut covered: BTreeSet<NodeId> = engine.selection.clone();
    for id in &engine.selection {
        covered.extend(descendants_of(&engine.sync.view_doc, id));
    }
    engine
        .selection
        .iter()
        .filter_map(|id| engine.sync.view_doc.nodes.get(id))
        .filter(|node| !node.is_locked() && !connector_binds_outside(node, &covered))
        .cloned()
        .collect()
}

/// True if current selection can be wrapped in a `NodeKind::Group` (>= 2 groupable items).
#[must_use]
pub fn can_group_selection(engine: &CanvasEngine) -> bool {
    groupable_selected_nodes(engine).len() >= 2
}

/// True if current selection contains at least one `NodeKind::Group` or `NodeKind::Section`.
#[must_use]
pub fn can_ungroup_selection(engine: &CanvasEngine) -> bool {
    engine.selection.iter().any(|id| {
        engine
            .sync
            .view_doc
            .nodes
            .get(id)
            .is_some_and(|n| matches!(n.kind, NodeKind::Group | NodeKind::Section { .. }))
    })
}

/// Group all eligible selected nodes under a new `NodeKind::Group` atomically (`⌘G`).
pub fn group_selection(engine: &mut CanvasEngine) {
    let selected_nodes = groupable_selected_nodes(engine);
    if selected_nodes.len() < 2 {
        return;
    }
    let Some(group_bounds) = union_node_aabbs(
        &engine.sync.view_doc,
        selected_nodes.iter(),
        &engine.sync.text,
    ) else {
        return;
    };

    // Preserve common parent (e.g. if every selected node lives in the same Section).
    let first_parent = selected_nodes.first().and_then(|n| n.parent.clone());
    let common_parent = if selected_nodes.iter().all(|n| n.parent == first_parent) {
        first_parent
    } else {
        None
    };

    let group_id = engine.alloc_node_id("group");
    let z_order = format!("a{:06}", engine.next_id_seq);
    let group_node = Node {
        id: group_id.clone(),
        parent: common_parent,
        bounds: group_bounds,
        rotation_rad: 0.0,
        z_order,
        kind: NodeKind::Group,
        extra: BTreeMap::new(),
    };

    let mut insert = Vec::with_capacity(selected_nodes.len() + 1);
    insert.push(group_node);
    for mut child in selected_nodes {
        child.parent = Some(group_id.clone());
        insert.push(child);
    }

    if engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert,
            agent_turn: None,
        })
        .is_ok()
    {
        engine.selection.clear();
        engine.selection.insert(group_id);
        engine.entered_group = None;
    }
}

/// Dissolve every selected `NodeKind::Group` or `NodeKind::Section`, promoting its direct children (`⇧⌘G`).
pub fn ungroup_selection(engine: &mut CanvasEngine) {
    let containers: Vec<Node> = engine
        .selection
        .iter()
        .filter_map(|id| engine.sync.view_doc.nodes.get(id).cloned())
        .filter(|n| matches!(n.kind, NodeKind::Group | NodeKind::Section { .. }))
        .collect();
    if containers.is_empty() {
        return;
    }

    let container_map: BTreeMap<NodeId, Option<NodeId>> = containers
        .iter()
        .map(|c| (c.id.clone(), c.parent.clone()))
        .collect();
    let remove: Vec<NodeId> = container_map.keys().cloned().collect();
    let mut insert = Vec::new();
    let mut next_sel = BTreeSet::new();

    for node in engine.sync.view_doc.nodes.values() {
        if container_map.contains_key(&node.id) {
            continue;
        }
        if let Some(pid) = &node.parent
            && let Some(grandparent) = container_map.get(pid)
        {
            let mut promoted = node.clone();
            promoted.parent.clone_from(grandparent);
            next_sel.insert(promoted.id.clone());
            insert.push(promoted);
        } else if engine.selection.contains(&node.id) {
            next_sel.insert(node.id.clone());
        }
    }

    if engine
        .dispatch(&Command::ReplaceNodes {
            remove,
            insert,
            agent_turn: None,
        })
        .is_ok()
    {
        engine.selection = next_sel;
        engine.entered_group = None;
    }
}

/// Finish placing a `FigJam` Section (`⇧S`), auto-adopting any top-level nodes whose centers fall inside it.
pub fn finish_create_section(engine: &mut CanvasEngine, start_world: Vec2, end_world: Vec2) {
    let z = Camera::clamped_zoom(engine.camera.zoom);
    let drag_px = (end_world.x - start_world.x).hypot(end_world.y - start_world.y) * z;
    let bounds = if drag_px >= 24.0 {
        let min_x = start_world.x.min(end_world.x);
        let min_y = start_world.y.min(end_world.y);
        let w = (end_world.x - start_world.x).abs().max(MIN_SECTION_W);
        let h = (end_world.y - start_world.y).abs().max(MIN_SECTION_H);
        Rect::new(min_x, min_y, w, h)
    } else {
        Rect::new(
            start_world.x - DEFAULT_SECTION_W * 0.5,
            start_world.y - DEFAULT_SECTION_H * 0.5,
            DEFAULT_SECTION_W,
            DEFAULT_SECTION_H,
        )
    };

    let section_count = engine
        .sync
        .view_doc
        .nodes
        .values()
        .filter(|n| matches!(n.kind, NodeKind::Section { .. }))
        .count();
    let id = engine.alloc_node_id("section");
    let min_z = engine
        .sync
        .view_doc
        .nodes
        .values()
        .map(|n| n.z_order.as_str())
        .min()
        .unwrap_or("a");
    let z_order = format!("0{min_z}");
    let fill = Oklch::new(0.62, 0.0, 0.0, 0.14);
    let section = Node {
        id: id.clone(),
        parent: None,
        bounds,
        rotation_rad: 0.0,
        z_order,
        kind: NodeKind::Section {
            title: format!("Section {}", section_count + 1),
            fill,
        },
        extra: BTreeMap::new(),
    };

    let mut insert = vec![section];
    for existing in engine.sync.view_doc.nodes.values() {
        if existing.is_locked()
            || existing.parent.is_some()
            || matches!(
                existing.kind,
                NodeKind::Section { .. } | NodeKind::Connector { .. }
            )
        {
            continue;
        }
        let center = rect_center(effective_node_bounds(
            &engine.sync.view_doc,
            &engine.sync.text,
            existing,
        ));
        if bounds.contains_point(center) {
            let mut adopted = existing.clone();
            adopted.parent = Some(id.clone());
            insert.push(adopted);
        }
    }

    engine.set_tool_mode(ToolMode::Select);
    if engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert,
            agent_turn: None,
        })
        .is_ok()
    {
        engine.selection.clear();
        engine.selection.insert(id);
    }
}

/// Rename a Section node atomically.
pub fn set_section_title(engine: &mut CanvasEngine, node_id: &NodeId, title: &str) -> bool {
    let Some(existing) = engine.sync.view_doc.nodes.get(node_id).cloned() else {
        return false;
    };
    let mut updated = existing;
    let NodeKind::Section {
        title: ref mut t, ..
    } = updated.kind
    else {
        return false;
    };
    let clean = title.trim().to_owned();
    let next_title = if clean.is_empty() {
        "Section".to_owned()
    } else {
        clean
    };
    if *t == next_title {
        return false;
    }
    *t = next_title;
    engine
        .dispatch(&Command::UpdateNodes {
            nodes: vec![updated],
            agent_turn: None,
        })
        .is_ok()
}

/// Recolor selected Sections atomically (preserving gentle `FigJam` translucent tint alpha).
pub fn set_selection_section_fill(engine: &mut CanvasEngine, color: Oklch) {
    let fill = Oklch::new(color.l, color.c, color.h, 0.16);
    let mut updated = Vec::new();
    for id in &engine.selection {
        if let Some(existing) = engine.sync.view_doc.nodes.get(id)
            && matches!(existing.kind, NodeKind::Section { .. })
        {
            let mut next = existing.clone();
            if let NodeKind::Section {
                fill: ref mut f, ..
            } = next.kind
            {
                *f = fill;
            }
            updated.push(next);
        }
    }
    if !updated.is_empty() {
        let _ = engine.dispatch(&Command::UpdateNodes {
            nodes: updated,
            agent_turn: None,
        });
    }
}

/// Recolor selected Connectors atomically.
pub fn set_selection_connector_color(engine: &mut CanvasEngine, color: Oklch) {
    mutate_selected_connectors(engine, |c, _, _, _| *c = color);
}

/// Adjust stroke width across selected Connectors (`1..=12`).
pub fn adjust_selection_connector_width(engine: &mut CanvasEngine, delta: f32) {
    mutate_selected_connectors(engine, |_, w, _, _| *w = (*w + delta).clamp(1.0, 12.0));
}

/// Cycle arrowheads on selected Connectors: `EndArrow -> BothArrows -> None -> EndArrow`.
pub fn cycle_selection_connector_caps(engine: &mut CanvasEngine) {
    mutate_selected_connectors(engine, |_, _, s_cap, e_cap| {
        let (ns, ne) = match (*s_cap, *e_cap) {
            (ConnectorCap::None, ConnectorCap::Arrow) => (ConnectorCap::Arrow, ConnectorCap::Arrow),
            (ConnectorCap::Arrow, ConnectorCap::Arrow) => (ConnectorCap::None, ConnectorCap::None),
            _ => (ConnectorCap::None, ConnectorCap::Arrow),
        };
        *s_cap = ns;
        *e_cap = ne;
    });
}

fn mutate_selected_connectors(
    engine: &mut CanvasEngine,
    mut f: impl FnMut(&mut Oklch, &mut f32, &mut ConnectorCap, &mut ConnectorCap),
) {
    let mut updated = Vec::new();
    for id in &engine.selection {
        let Some(existing) = engine.sync.view_doc.nodes.get(id) else {
            continue;
        };
        if matches!(existing.kind, NodeKind::Connector { .. }) {
            let mut next = existing.clone();
            if let NodeKind::Connector {
                color,
                width,
                start_cap,
                end_cap,
                ..
            } = &mut next.kind
            {
                f(color, width, start_cap, end_cap);
            }
            updated.push(next);
        }
    }
    if !updated.is_empty() {
        let _ = engine.dispatch(&Command::UpdateNodes {
            nodes: updated,
            agent_turn: None,
        });
    }
}

/// Set or clear a Connector's mid-line label atomically.
pub fn set_connector_label(engine: &mut CanvasEngine, node_id: &NodeId, label: &str) -> bool {
    let Some(existing) = engine.sync.view_doc.nodes.get(node_id).cloned() else {
        return false;
    };
    let mut updated = existing;
    let NodeKind::Connector {
        label: ref mut cur, ..
    } = updated.kind
    else {
        return false;
    };
    let clean = label.trim();
    let next_label = (!clean.is_empty()).then(|| clean.to_owned());
    if *cur == next_label {
        return false;
    }
    *cur = next_label;
    engine
        .dispatch(&Command::UpdateNodes {
            nodes: vec![updated],
            agent_turn: None,
        })
        .is_ok()
}

/// `Enter` on single selection: drill into Group (selecting first child), edit Card, or request Connector label edit.
pub fn enter_selection(engine: &mut CanvasEngine) -> ActionEffect {
    if engine.selection.len() != 1 {
        return ActionEffect::Ignored;
    }
    let Some(id) = engine.selection.iter().next().cloned() else {
        return ActionEffect::Ignored;
    };
    let Some(kind) = engine.sync.view_doc.nodes.get(&id).map(|n| &n.kind) else {
        return ActionEffect::Ignored;
    };
    match kind {
        NodeKind::Group => {
            let mut kids: Vec<&Node> = engine
                .sync
                .view_doc
                .nodes
                .values()
                .filter(|n| n.parent.as_ref() == Some(&id) && !n.is_locked())
                .collect();
            kids.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));
            engine.entered_group = Some(id);
            engine.selection.clear();
            if let Some(first) = kids.first() {
                engine.selection.insert(first.id.clone());
            }
            ActionEffect::Handled
        }
        NodeKind::Card { .. } => {
            if engine.begin_editing_node(&id).is_some() {
                ActionEffect::Handled
            } else {
                ActionEffect::Ignored
            }
        }
        NodeKind::Connector { .. } => ActionEffect::EditConnectorLabel,
        _ => ActionEffect::Ignored,
    }
}

/// `Escape` cascade: exit `EditingText`/active tool -> exit `entered_group` (selecting exited Group) -> clear selection.
pub fn escape_context(engine: &mut CanvasEngine) -> ActionEffect {
    if matches!(engine.tool, ToolState::EditingText { .. }) {
        engine.end_editing();
        return ActionEffect::Handled;
    }
    if !matches!(engine.tool, ToolState::Idle) {
        engine.cancel_active_tool();
        return ActionEffect::Handled;
    }
    if let Some(gid) = engine.entered_group.take() {
        let parent_group = engine
            .sync
            .view_doc
            .nodes
            .get(&gid)
            .and_then(|n| n.parent.as_ref())
            .filter(|pid| {
                engine
                    .sync
                    .view_doc
                    .nodes
                    .get(*pid)
                    .is_some_and(|p| matches!(p.kind, NodeKind::Group))
            })
            .cloned();
        engine.entered_group = parent_group;
        engine.selection.clear();
        if engine.sync.view_doc.nodes.contains_key(&gid) {
            engine.selection.insert(gid);
        }
        return ActionEffect::Handled;
    }
    if !engine.selection.is_empty() {
        engine.selection.clear();
        return ActionEffect::Handled;
    }
    ActionEffect::Ignored
}

/// `Tab` / `Shift+Tab` sibling cycling sorted deterministically by `(z_order, id.0)`.
pub fn cycle_sibling(engine: &mut CanvasEngine, reverse: bool) -> ActionEffect {
    let parent_scope = if engine.entered_group.is_some() {
        engine.entered_group.clone()
    } else if let Some(first) = engine.selection.iter().next() {
        engine
            .sync
            .view_doc
            .nodes
            .get(first)
            .and_then(|n| n.parent.clone())
    } else {
        None
    };
    let mut siblings: Vec<&Node> = engine
        .sync
        .view_doc
        .nodes
        .values()
        .filter(|n| n.parent == parent_scope && !n.is_locked())
        .collect();
    if siblings.is_empty() {
        return ActionEffect::Ignored;
    }
    siblings.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));
    let len = siblings.len();
    let cur_idx = engine
        .selection
        .iter()
        .next()
        .and_then(|sel| siblings.iter().position(|n| &n.id == sel));
    let next_idx = match cur_idx {
        Some(i) if reverse => (i + len - 1) % len,
        Some(i) => (i + 1) % len,
        None if reverse => len - 1,
        None => 0,
    };
    if let Some(target) = siblings.get(next_idx) {
        let next_id = target.id.clone();
        engine.selection.clear();
        engine.selection.insert(next_id);
        ActionEffect::Handled
    } else {
        ActionEffect::Ignored
    }
}

/// Evaluate `FigJam` drag-in / drag-out Section auto-reparenting for dragged top-level nodes.
/// Mutates `node.parent` in-place on `nodes` for any dragged root whose center entered or left a Section.
pub fn apply_section_drop_reparenting(
    engine: &CanvasEngine,
    originals: &BTreeMap<NodeId, Node>,
    dragged_roots: &BTreeSet<NodeId>,
    nodes: &mut [Node],
) -> bool {
    let mut exclude: BTreeSet<NodeId> = originals.keys().cloned().collect();
    for id in dragged_roots {
        exclude.extend(descendants_of(&engine.sync.view_doc, id));
    }

    let mut any_reparented = false;
    for node in nodes.iter_mut() {
        if !dragged_roots.contains(&node.id) || matches!(node.kind, NodeKind::Connector { .. }) {
            continue;
        }
        // Only auto-reparent root nodes or nodes currently parented to a Section (never break a Group member out on drag).
        let parent_is_group = node.parent.as_ref().is_some_and(|pid| {
            engine
                .sync
                .view_doc
                .nodes
                .get(pid)
                .is_some_and(|p| matches!(p.kind, NodeKind::Group))
        });
        if parent_is_group {
            continue;
        }

        let center = rect_center(effective_node_bounds(
            &engine.sync.view_doc,
            &engine.sync.text,
            node,
        ));
        let mut target_section = section_at_point(&engine.sync.view_doc, center, &exclude);
        if let Some(sec_id) = &target_section
            && is_descendant_or_self(&engine.sync.view_doc, sec_id, &node.id)
        {
            target_section = None;
        }
        if node.parent != target_section {
            node.parent = target_section;
            any_reparented = true;
        }
    }
    any_reparented
}
