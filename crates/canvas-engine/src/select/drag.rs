use super::commit::restore_originals;
use super::snap::compute_snap;
use crate::CanvasEngine;
use crate::clipboard::{
    apply_text_copies, detach_external_connector_endpoints, prefix_for_kind, remap_endpoint,
    set_smart_duplicate,
};
use crate::geometry::{descendants_of, translate_node};
use crate::hierarchy::apply_section_drop_reparenting;
use crate::keymap::{MOD_ALT, MOD_PRIMARY, MOD_SHIFT};
use crate::state::{AltDragClones, DraggingState, ToolState};
use canvas_math::Vec2;
use canvas_schema::{Command, ConnectorEndpoint, Node, NodeId, NodeKind};
use canvas_sync::{BoardDoc, TextCrdt};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum AxisLock {
    Horizontal,
    Vertical,
}

fn spawn_alt_drag_clones(
    engine: &mut CanvasEngine,
    originals: &BTreeMap<NodeId, Node>,
    original_selection: &BTreeSet<NodeId>,
) -> AltDragClones {
    let covered_ids: BTreeSet<NodeId> = originals.keys().cloned().collect();
    let mut id_remap: BTreeMap<NodeId, NodeId> = BTreeMap::new();
    for (old_id, orig) in originals {
        id_remap.insert(
            old_id.clone(),
            engine.alloc_node_id(prefix_for_kind(&orig.kind)),
        );
    }
    let mut clones = BTreeMap::new();
    let mut text_copies = Vec::new();
    for (old_id, orig) in originals {
        let Some(new_id) = id_remap.get(old_id).cloned() else {
            continue;
        };
        let mut copy = orig.clone();
        copy.id = new_id.clone();
        copy.z_order = engine.alloc_foreground_z_order();
        copy.parent = orig
            .parent
            .as_ref()
            .and_then(|p| id_remap.get(p).cloned().or_else(|| Some(p.clone())));
        detach_external_connector_endpoints(
            &engine.sync.view_doc,
            &engine.sync.text,
            &mut copy,
            &covered_ids,
        );
        match &mut copy.kind {
            NodeKind::Card { text_key, .. } => {
                // Keep original text_key during live preview; remap + splice Loro only on commit.
                text_copies.push((new_id.0.clone(), engine.sync.text.get_text(text_key)));
            }
            NodeKind::Connector { start, end, .. } => {
                remap_endpoint(start, &id_remap);
                remap_endpoint(end, &id_remap);
            }
            _ => {}
        }
        engine
            .sync
            .view_doc
            .nodes
            .insert(new_id.clone(), copy.clone());
        clones.insert(new_id, copy);
    }
    let root_ids: BTreeSet<NodeId> = original_selection
        .iter()
        .filter_map(|id| id_remap.get(id).cloned())
        .collect();
    engine.selection.clone_from(&root_ids);
    AltDragClones {
        clones,
        root_ids,
        id_remap,
        text_copies,
    }
}

pub(super) fn remove_alt_preview_clones(doc: &mut BoardDoc, clones: &BTreeMap<NodeId, Node>) {
    for id in clones.keys() {
        doc.nodes.remove(id);
    }
}

pub(super) fn pointer_move_drag(engine: &mut CanvasEngine, world: Vec2, mods: u8) {
    let ToolState::Dragging(mut drag) = core::mem::take(&mut engine.tool) else {
        return;
    };
    let shift = (mods & MOD_SHIFT) != 0;
    let primary = (mods & MOD_PRIMARY) != 0;
    let alt = (mods & MOD_ALT) != 0;

    let raw_delta = world - drag.anchor_world;
    let axis_lock = if shift {
        Some(if raw_delta.x.abs() >= raw_delta.y.abs() {
            AxisLock::Horizontal
        } else {
            AxisLock::Vertical
        })
    } else {
        None
    };
    let base_delta = match axis_lock {
        Some(AxisLock::Horizontal) => Vec2::new(raw_delta.x, 0.0),
        Some(AxisLock::Vertical) => Vec2::new(0.0, raw_delta.y),
        None => raw_delta,
    };

    if alt && drag.alt_clones.is_none() {
        restore_originals(&mut engine.sync.view_doc, &drag.originals);
        drag.alt_clones = Some(spawn_alt_drag_clones(
            engine,
            &drag.originals,
            &drag.original_selection,
        ));
    } else if !alt && let Some(ac) = drag.alt_clones.take() {
        remove_alt_preview_clones(&mut engine.sync.view_doc, &ac.clones);
        engine.selection.clone_from(&drag.original_selection);
    }

    let (snapped_delta, guides) = if let Some(ac) = &drag.alt_clones {
        let res = if primary {
            (base_delta, Vec::new())
        } else {
            compute_snap(engine, &ac.clones, base_delta, axis_lock)
        };
        apply_drag_preview(
            &mut engine.sync.view_doc,
            &ac.clones,
            &BTreeMap::new(),
            res.0,
        );
        res
    } else {
        let res = if primary {
            (base_delta, Vec::new())
        } else {
            compute_snap(engine, &drag.originals, base_delta, axis_lock)
        };
        apply_drag_preview(
            &mut engine.sync.view_doc,
            &drag.originals,
            &drag.pre_detached_bases,
            res.0,
        );
        res
    };

    drag.current_delta = snapped_delta;
    drag.snap_guides = guides;
    engine.tool = ToolState::Dragging(drag);
}

pub(super) fn commit_alt_drag(engine: &mut CanvasEngine, drag: DraggingState, ac: AltDragClones) {
    remove_alt_preview_clones(&mut engine.sync.view_doc, &ac.clones);
    restore_originals(&mut engine.sync.view_doc, &drag.originals);
    if drag.current_delta.length_sq() <= 1e-6 {
        engine.selection = drag.original_selection;
        return;
    }

    let mut insert_nodes: Vec<Node> = ac
        .clones
        .values()
        .map(|orig| {
            let mut node = orig.clone();
            translate_node(&mut node, drag.current_delta);
            if let NodeKind::Card { text_key, .. } = &mut node.kind {
                text_key.clone_from(&node.id.0);
            }
            node
        })
        .collect();
    let _ = apply_section_drop_reparenting(engine, &ac.clones, &ac.root_ids, &mut insert_nodes);

    if engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert: insert_nodes,
            agent_turn: None,
        })
        .is_ok()
    {
        apply_text_copies(engine, ac.text_copies);
        engine.selection.clone_from(&ac.root_ids);
        set_smart_duplicate(engine, ac.root_ids, drag.current_delta, true);
    } else {
        engine.selection = drag.original_selection;
    }
}

fn build_pre_detached_bases(
    engine: &CanvasEngine,
    originals: &BTreeMap<NodeId, Node>,
) -> BTreeMap<NodeId, Node> {
    let covered_ids: BTreeSet<NodeId> = originals.keys().cloned().collect();
    let mut detached = BTreeMap::new();
    for (id, orig) in originals {
        if matches!(orig.kind, NodeKind::Connector { .. }) {
            let mut copy = orig.clone();
            detach_external_connector_endpoints(
                &engine.sync.view_doc,
                &engine.sync.text,
                &mut copy,
                &covered_ids,
            );
            if copy.kind != orig.kind {
                detached.insert(id.clone(), copy);
            }
        }
    }
    detached
}

pub(super) fn begin_drag(engine: &mut CanvasEngine, anchor_world: Vec2) {
    let originals = collect_selected_originals(engine, true);
    if originals.is_empty() {
        return;
    }
    let pre_detached_bases = build_pre_detached_bases(engine, &originals);
    engine.tool = ToolState::Dragging(DraggingState {
        anchor_world,
        current_delta: Vec2::ZERO,
        originals,
        pre_detached_bases,
        original_selection: engine.selection.clone(),
        alt_clones: None,
        snap_guides: Vec::new(),
    });
}

pub(super) fn collect_selected_originals(
    engine: &CanvasEngine,
    include_section_children: bool,
) -> BTreeMap<NodeId, Node> {
    let mut ids = BTreeSet::new();
    for id in &engine.selection {
        let Some(node) = engine.sync.view_doc.nodes.get(id) else {
            continue;
        };
        if node.is_locked() {
            continue;
        }
        ids.insert(id.clone());
        let expand = matches!(node.kind, NodeKind::Group)
            || (include_section_children && matches!(node.kind, NodeKind::Section { .. }));
        if expand {
            for did in descendants_of(&engine.sync.view_doc, id) {
                if engine
                    .sync
                    .view_doc
                    .nodes
                    .get(&did)
                    .is_some_and(|n| !n.is_locked())
                {
                    ids.insert(did);
                }
            }
        }
    }
    let mut map = BTreeMap::new();
    for id in ids {
        if let Some(node) = engine.sync.view_doc.nodes.get(&id) {
            map.insert(id, node.clone());
        }
    }
    map
}

pub(crate) fn sync_snapshot_links(orig: &mut Node, nodes: &BTreeMap<NodeId, Node>) {
    let cur = nodes.get(&orig.id);
    orig.parent = cur
        .and_then(|node| node.parent.as_ref())
        .filter(|pid| nodes.contains_key(*pid))
        .cloned();
    let cur_endpoints = cur.and_then(|node| match &node.kind {
        NodeKind::Connector { start, end, .. } => Some((start, end)),
        _ => None,
    });
    let fallback_s = Vec2::new(orig.bounds.x, orig.bounds.y);
    let fallback_e = Vec2::new(
        orig.bounds.x + orig.bounds.width,
        orig.bounds.y + orig.bounds.height,
    );
    if let NodeKind::Connector { start, end, .. } = &mut orig.kind {
        sync_snapshot_endpoint(start, cur_endpoints.map(|(s, _)| s), nodes, fallback_s);
        sync_snapshot_endpoint(end, cur_endpoints.map(|(_, e)| e), nodes, fallback_e);
    }
}

fn sync_snapshot_endpoint(
    ep: &mut ConnectorEndpoint,
    cur_ep: Option<&ConnectorEndpoint>,
    nodes: &BTreeMap<NodeId, Node>,
    fallback_pos: Vec2,
) {
    let ConnectorEndpoint::Bound { node_id, .. } = ep else {
        return;
    };
    if nodes.contains_key(node_id) {
        return;
    }
    if let Some(cur) = cur_ep
        && cur
            .bound_node_id()
            .is_none_or(|tid| nodes.contains_key(tid))
    {
        *ep = cur.clone();
    } else {
        *ep = ConnectorEndpoint::Free { pos: fallback_pos };
    }
}

pub(crate) fn apply_drag_preview(
    doc: &mut BoardDoc,
    originals: &BTreeMap<NodeId, Node>,
    detached: &BTreeMap<NodeId, Node>,
    delta: Vec2,
) {
    let moved = delta.length_sq() > 1e-6;
    for (id, orig) in originals {
        let mut next = if moved {
            detached.get(id).unwrap_or(orig).clone()
        } else {
            orig.clone()
        };
        if moved {
            translate_node(&mut next, delta);
        }
        doc.nodes.insert(id.clone(), next);
    }
}
