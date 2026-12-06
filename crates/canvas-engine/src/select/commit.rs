use super::drag::sync_snapshot_links;
use super::resize_math::{is_height_handle, is_width_handle};
use crate::CanvasEngine;
use crate::clipboard::record_smart_step;
use crate::geometry::{LayoutHook, effective_node_bounds_with_layout, layout_card_cached};
use crate::hierarchy::apply_section_drop_reparenting;
use crate::state::ResizeHandle;
use canvas_math::Vec2;
use canvas_schema::{CardChrome, Command, Node, NodeId, NodeKind, NodeTransform, TextSizing};
use canvas_sync::BoardDoc;
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn restore_originals(doc: &mut BoardDoc, originals: &BTreeMap<NodeId, Node>) {
    let mut restored_nodes = Vec::new();
    for (id, orig) in originals {
        if doc.nodes.contains_key(id) {
            let mut copy = orig.clone();
            sync_snapshot_links(&mut copy, &doc.nodes);
            restored_nodes.push((id.clone(), copy));
        }
    }
    for (id, node) in restored_nodes {
        doc.nodes.insert(id, node);
    }
}

fn apply_resize_card_sizing(
    text_and_layout: (&impl canvas_sync::TextCrdt, Option<LayoutHook<'_>>),
    next: &mut Node,
    width_dragged: bool,
    height_dragged: bool,
) {
    let (text, layout) = text_and_layout;
    let NodeKind::Card {
        text_key, style, ..
    } = &mut next.kind
    else {
        return;
    };
    if width_dragged && style.sizing == TextSizing::AutoWidth {
        style.sizing = TextSizing::AutoHeight;
    }
    if height_dragged && style.chrome == CardChrome::Loose && style.sizing != TextSizing::Fixed {
        let body = text.get_text(text_key);
        let laid = layout_card_cached(&body, next.bounds.width, style, layout);
        if next.bounds.height > laid.size_height + 1.0 {
            style.sizing = TextSizing::Fixed;
        }
    }
}

fn node_bounds_or_rotation_moved(next: &Node, orig: &Node) -> bool {
    (next.bounds.x - orig.bounds.x).abs() > 1e-4
        || (next.bounds.y - orig.bounds.y).abs() > 1e-4
        || (next.bounds.width - orig.bounds.width).abs() > 1e-4
        || (next.bounds.height - orig.bounds.height).abs() > 1e-4
        || (next.rotation_rad - orig.rotation_rad).abs() > 1e-5
}

pub(super) fn commit_transform_from_originals(
    engine: &mut CanvasEngine,
    originals: &BTreeMap<NodeId, Node>,
    resize_handle: Option<ResizeHandle>,
    check_section_reparent: bool,
) {
    let mut updated_nodes = Vec::new();
    let mut transforms = Vec::new();
    let mut needs_full_update = false;
    let width_dragged = resize_handle.is_some_and(is_width_handle);
    let height_dragged = resize_handle.is_some_and(is_height_handle);
    let hook = Some(engine.layout_hook());

    for (id, orig) in originals {
        let Some(mut next) = engine.sync.view_doc.nodes.get(id).cloned() else {
            continue;
        };
        apply_resize_card_sizing(
            (&engine.sync.text, hook),
            &mut next,
            width_dragged,
            height_dragged,
        );
        let kind_changed = next.kind != orig.kind;
        if !(kind_changed || node_bounds_or_rotation_moved(&next, orig)) {
            continue;
        }
        needs_full_update |= kind_changed;
        transforms.push(NodeTransform {
            id: id.clone(),
            bounds: next.bounds,
            rotation_rad: next.rotation_rad,
        });
        updated_nodes.push(next);
    }

    if check_section_reparent && !updated_nodes.is_empty() {
        let roots = engine.selection.clone();
        if apply_section_drop_reparenting(engine, originals, &roots, &mut updated_nodes) {
            needs_full_update = true;
        }
    }

    let changed = !updated_nodes.is_empty();
    if changed {
        append_ancestor_group_updates(engine, originals, &mut transforms, &mut updated_nodes);
    }

    restore_originals(&mut engine.sync.view_doc, originals);
    if !changed {
        return;
    }

    let drag_delta = check_section_reparent.then(|| {
        updated_nodes.first().and_then(|next| {
            originals
                .get(&next.id)
                .map(|orig| Vec2::new(next.bounds.x - orig.bounds.x, next.bounds.y - orig.bounds.y))
        })
    });
    let cmd = if needs_full_update {
        Command::UpdateNodes {
            nodes: updated_nodes,
            agent_turn: None,
        }
    } else {
        Command::TransformNodes {
            updates: transforms,
            agent_turn: None,
        }
    };
    if engine.dispatch(&cmd).is_ok()
        && let Some(Some(delta)) = drag_delta
    {
        record_smart_step(engine, delta);
    }
}

pub(super) fn append_ancestor_group_updates(
    engine: &CanvasEngine,
    originals: &BTreeMap<NodeId, Node>,
    transforms: &mut Vec<NodeTransform>,
    updated_nodes: &mut Vec<Node>,
) {
    let mut visited = BTreeSet::new();
    for id in originals.keys() {
        let mut cursor = engine
            .sync
            .view_doc
            .nodes
            .get(id)
            .and_then(|n| n.parent.as_ref());
        while let Some(pid) = cursor {
            if !visited.insert(pid) {
                break;
            }
            let Some(parent) = engine.sync.view_doc.nodes.get(pid) else {
                break;
            };
            if matches!(parent.kind, NodeKind::Group) && !originals.contains_key(pid) {
                let next_bounds = effective_node_bounds_with_layout(
                    &engine.sync.view_doc,
                    &engine.sync.text,
                    parent,
                    Some(engine.layout_hook()),
                );
                let bounds_changed = (next_bounds.x - parent.bounds.x).abs() > 1e-4
                    || (next_bounds.y - parent.bounds.y).abs() > 1e-4
                    || (next_bounds.width - parent.bounds.width).abs() > 1e-4
                    || (next_bounds.height - parent.bounds.height).abs() > 1e-4;
                if bounds_changed {
                    let mut updated = parent.clone();
                    updated.bounds = next_bounds;
                    transforms.push(NodeTransform {
                        id: updated.id.clone(),
                        bounds: updated.bounds,
                        rotation_rad: updated.rotation_rad,
                    });
                    updated_nodes.push(updated);
                }
            }
            cursor = parent.parent.as_ref();
        }
    }
}

/// Delete all selected unlocked nodes atomically and clear selection.
pub fn delete_selection(engine: &mut CanvasEngine) {
    let ids: Vec<NodeId> = engine
        .selection
        .iter()
        .filter(|id| {
            engine
                .sync
                .view_doc
                .nodes
                .get(*id)
                .is_some_and(|n| !n.is_locked())
        })
        .cloned()
        .collect();
    if ids.is_empty() {
        return;
    }
    let _ = engine.dispatch(&Command::DeleteNodes {
        ids,
        agent_turn: None,
    });
    engine.selection.clear();
    if engine
        .entered_group
        .as_ref()
        .is_some_and(|gid| !engine.sync.view_doc.nodes.contains_key(gid))
    {
        engine.entered_group = None;
    }
}

/// Nudge selected unlocked nodes by `(dx, dy)` in world pixels.
pub fn nudge_selection(engine: &mut CanvasEngine, dx: f64, dy: f64) {
    let ids: Vec<NodeId> = engine
        .selection
        .iter()
        .filter(|id| {
            engine
                .sync
                .view_doc
                .nodes
                .get(*id)
                .is_some_and(|n| !n.is_locked())
        })
        .cloned()
        .collect();
    if ids.is_empty() {
        return;
    }
    if engine
        .dispatch(&Command::TranslateNodes {
            ids,
            delta: Vec2::new(dx, dy),
            agent_turn: None,
        })
        .is_ok()
    {
        record_smart_step(engine, Vec2::new(dx, dy));
    }
}

fn background_z_prefix(min_z: &str) -> String {
    let zeros = min_z.bytes().take_while(|&b| b == b'0').count();
    if min_z.as_bytes().get(zeros).is_some_and(|&b| b > b'0') {
        return "0".repeat(zeros + 1);
    }
    let min_byte = min_z.bytes().next().unwrap_or(b'a');
    let lo = min_byte.saturating_sub(1).max(b'!');
    if lo < min_byte {
        String::from(char::from(lo))
    } else {
        format!("!{min_z}")
    }
}

/// Move selected nodes to the front (`forward = true`) or back (`forward = false`) of `z_order`.
pub fn reorder_selection(engine: &mut CanvasEngine, forward: bool) {
    let (min_z, max_z) = engine.sync.view_doc.nodes.values().fold(
        (None::<String>, None::<String>),
        |(lo, hi), n| {
            let next_lo = match lo {
                Some(cur) if cur <= n.z_order => Some(cur),
                _ => Some(n.z_order.clone()),
            };
            let next_hi = match hi {
                Some(cur) if cur >= n.z_order => Some(cur),
                _ => Some(n.z_order.clone()),
            };
            (next_lo, next_hi)
        },
    );
    let mut selected: Vec<Node> = engine
        .selection
        .iter()
        .filter_map(|id| engine.sync.view_doc.nodes.get(id))
        .filter(|n| !n.is_locked())
        .cloned()
        .collect();
    if selected.is_empty() {
        return;
    }
    selected.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));
    let back_prefix = (!forward).then(|| background_z_prefix(min_z.as_deref().unwrap_or("a")));
    let hi_base = max_z.as_deref().unwrap_or("a");
    for next in &mut selected {
        let seq = engine.next_id_seq;
        engine.next_id_seq = engine.next_id_seq.saturating_add(1);
        next.z_order = if let Some(prefix) = back_prefix.as_deref() {
            format!("{prefix}{seq:06}a")
        } else {
            format!("{hi_base}z{seq:06}")
        };
    }
    let _ = engine.dispatch(&Command::UpdateNodes {
        nodes: selected,
        agent_turn: None,
    });
}
