//! Structural clipboard (`⌘/Ctrl+C, X, V`) and smart step-and-repeat (`⌘/Ctrl+D`).

use crate::CanvasEngine;
use crate::actions::ActionEffect;
use crate::connector::resolve_endpoint;
use crate::geometry::{descendants_of, translate_node};
use canvas_math::Vec2;
use canvas_schema::{Command, ConnectorEndpoint, Node, NodeId, NodeKind};
use canvas_sync::{BoardDoc, TextCrdt, Utf16Splice};
use std::collections::{BTreeMap, BTreeSet};

const DEFAULT_DUP_OFFSET: Vec2 = Vec2::new(24.0, 24.0);

/// In-engine structural clipboard preserving internal groups and internal bound connectors.
#[derive(Debug, Clone)]
pub struct ClipboardPayload {
    pub nodes: Vec<Node>,
    pub root_ids: BTreeSet<NodeId>,
    pub text_snapshots: BTreeMap<NodeId, String>,
    pub paste_count: u32,
}

/// Smart duplicate tracking (`⌘D` -> drag/nudge -> `⌘D` repeats custom step).
#[derive(Debug, Clone)]
pub struct SmartDuplicateState {
    pub last_duplicated_ids: BTreeSet<NodeId>,
    pub offset: Vec2,
    pub has_custom_step: bool,
}

pub(crate) fn prefix_for_kind(kind: &NodeKind) -> &'static str {
    match kind {
        NodeKind::Ink(_) => "ink",
        NodeKind::Card { .. } => "card",
        NodeKind::Group => "group",
        NodeKind::Section { .. } => "section",
        NodeKind::Connector { .. } => "conn",
        NodeKind::Media { .. } => "media",
        NodeKind::Widget { .. } => "widget",
    }
}

pub(crate) fn collect_selected_subtree(
    doc: &BoardDoc,
    selection: &BTreeSet<NodeId>,
) -> BTreeMap<NodeId, Node> {
    let mut ids = BTreeSet::new();
    for id in selection {
        let Some(node) = doc.nodes.get(id) else {
            continue;
        };
        if node.is_locked() {
            continue;
        }
        ids.insert(id.clone());
        if matches!(node.kind, NodeKind::Group | NodeKind::Section { .. }) {
            for did in descendants_of(doc, id) {
                if doc.nodes.get(&did).is_some_and(|n| !n.is_locked()) {
                    ids.insert(did);
                }
            }
        }
    }
    let mut map = BTreeMap::new();
    for id in ids {
        if let Some(node) = doc.nodes.get(&id) {
            map.insert(id, node.clone());
        }
    }
    map
}

pub(crate) fn detach_external_connector_endpoints(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    node: &mut Node,
    covered_ids: &BTreeSet<NodeId>,
) {
    let fb_s = Vec2::new(node.bounds.x, node.bounds.y);
    let fb_e = Vec2::new(
        node.bounds.x + node.bounds.width,
        node.bounds.y + node.bounds.height,
    );
    let NodeKind::Connector { start, end, .. } = &mut node.kind else {
        return;
    };
    if start
        .bound_node_id()
        .is_some_and(|tid| !covered_ids.contains(tid))
    {
        let pos = resolve_endpoint(doc, text, start, fb_s).pos;
        *start = ConnectorEndpoint::Free { pos };
    }
    if end
        .bound_node_id()
        .is_some_and(|tid| !covered_ids.contains(tid))
    {
        let pos = resolve_endpoint(doc, text, end, fb_e).pos;
        *end = ConnectorEndpoint::Free { pos };
    }
}

pub(crate) fn remap_endpoint(ep: &mut ConnectorEndpoint, remap: &BTreeMap<NodeId, NodeId>) {
    if let ConnectorEndpoint::Bound { node_id, .. } = ep
        && let Some(cloned_target) = remap.get(node_id)
    {
        *node_id = cloned_target.clone();
    }
}

pub(crate) fn apply_text_copies(engine: &mut CanvasEngine, copies: Vec<(String, String)>) {
    for (key, text) in copies {
        if !text.is_empty() {
            let _ = engine.sync.apply_local_text_splice(
                &key,
                &Utf16Splice {
                    utf16_start: 0,
                    utf16_delete_len: 0,
                    insert_text: text,
                },
            );
        }
    }
}

/// Copy current selection (including internal group hierarchy, internal bound connectors, and Card text).
pub fn copy_selection(engine: &mut CanvasEngine) -> ActionEffect {
    let orig_map = collect_selected_subtree(&engine.sync.view_doc, &engine.selection);
    if orig_map.is_empty() {
        return ActionEffect::Ignored;
    }
    let copied_ids: BTreeSet<NodeId> = orig_map.keys().cloned().collect();
    let root_ids: BTreeSet<NodeId> = engine
        .selection
        .iter()
        .filter(|id| {
            orig_map
                .get(*id)
                .is_some_and(|n| n.parent.as_ref().is_none_or(|p| !copied_ids.contains(p)))
        })
        .cloned()
        .collect();

    let mut nodes = Vec::with_capacity(orig_map.len());
    let mut text_snapshots = BTreeMap::new();
    for orig in orig_map.values() {
        let mut copy = orig.clone();
        if copy
            .parent
            .as_ref()
            .is_some_and(|p| !copied_ids.contains(p))
        {
            copy.parent = None;
        }
        detach_external_connector_endpoints(
            &engine.sync.view_doc,
            &engine.sync.text,
            &mut copy,
            &copied_ids,
        );
        if let NodeKind::Card { text_key, .. } = &copy.kind {
            text_snapshots.insert(copy.id.clone(), engine.sync.text.get_text(text_key));
        }
        nodes.push(copy);
    }

    engine.clipboard = Some(ClipboardPayload {
        nodes,
        root_ids,
        text_snapshots,
        paste_count: 0,
    });
    ActionEffect::Handled
}

/// Cut current selection into the structural clipboard (`⌘/Ctrl+X`).
pub fn cut_selection(engine: &mut CanvasEngine) -> ActionEffect {
    if copy_selection(engine) == ActionEffect::Ignored {
        return ActionEffect::Ignored;
    }
    crate::select::delete_selection(engine);
    ActionEffect::Handled
}

/// Paste nodes from the structural clipboard (`⌘/Ctrl+V`), staggering repeated pastes by `+24px`.
pub fn paste_clipboard(engine: &mut CanvasEngine) -> ActionEffect {
    let Some(mut payload) = engine.clipboard.take() else {
        return ActionEffect::Ignored;
    };
    payload.paste_count = payload.paste_count.saturating_add(1);
    let step = f64::from(payload.paste_count) * 24.0;
    let delta = Vec2::new(step, step);

    let mut id_remap: BTreeMap<NodeId, NodeId> = BTreeMap::new();
    for orig in &payload.nodes {
        id_remap.insert(
            orig.id.clone(),
            engine.alloc_node_id(prefix_for_kind(&orig.kind)),
        );
    }

    let paste_parent = engine
        .entered_group
        .as_ref()
        .filter(|gid| engine.sync.view_doc.nodes.contains_key(*gid))
        .cloned();

    let mut new_nodes = Vec::with_capacity(payload.nodes.len());
    let mut text_copies = Vec::new();
    for orig in &payload.nodes {
        let Some(new_id) = id_remap.get(&orig.id).cloned() else {
            continue;
        };
        let mut copy = orig.clone();
        copy.id = new_id.clone();
        copy.z_order = format!("a{:06}", engine.next_id_seq);
        engine.next_id_seq = engine.next_id_seq.saturating_add(1);
        copy.parent = orig
            .parent
            .as_ref()
            .and_then(|p| id_remap.get(p).cloned())
            .or_else(|| {
                if payload.root_ids.contains(&orig.id)
                    && !matches!(copy.kind, NodeKind::Section { .. })
                {
                    paste_parent.clone()
                } else {
                    None
                }
            });
        translate_node(&mut copy, delta);
        match &mut copy.kind {
            NodeKind::Card { text_key, .. } => {
                text_key.clone_from(&new_id.0);
                let body = payload
                    .text_snapshots
                    .get(&orig.id)
                    .cloned()
                    .unwrap_or_default();
                text_copies.push((new_id.0.clone(), body));
            }
            NodeKind::Connector { start, end, .. } => {
                remap_endpoint(start, &id_remap);
                remap_endpoint(end, &id_remap);
            }
            _ => {}
        }
        new_nodes.push(copy);
    }

    let new_selection: BTreeSet<NodeId> = payload
        .root_ids
        .iter()
        .filter_map(|id| id_remap.get(id).cloned())
        .collect();
    engine.clipboard = Some(payload);

    if engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert: new_nodes,
            agent_turn: None,
        })
        .is_ok()
    {
        apply_text_copies(engine, text_copies);
        engine.selection = new_selection;
        ActionEffect::Handled
    } else {
        ActionEffect::Ignored
    }
}

/// Duplicate all selected nodes with smart step-and-repeat memory (`⌘/Ctrl+D`).
pub fn duplicate_selection(engine: &mut CanvasEngine) {
    let orig_map = collect_selected_subtree(&engine.sync.view_doc, &engine.selection);
    if orig_map.is_empty() {
        return;
    }
    let (delta, had_custom) = match &engine.smart_dup {
        Some(sd) if !engine.selection.is_empty() && sd.last_duplicated_ids == engine.selection => {
            (sd.offset, sd.has_custom_step)
        }
        _ => (DEFAULT_DUP_OFFSET, false),
    };

    let covered_ids: BTreeSet<NodeId> = orig_map.keys().cloned().collect();
    let mut id_remap: BTreeMap<NodeId, NodeId> = BTreeMap::new();
    for (old_id, orig) in &orig_map {
        id_remap.insert(
            old_id.clone(),
            engine.alloc_node_id(prefix_for_kind(&orig.kind)),
        );
    }

    let mut new_nodes = Vec::with_capacity(orig_map.len());
    let mut text_copies: Vec<(String, String)> = Vec::new();
    for (old_id, orig) in &orig_map {
        let Some(new_id) = id_remap.get(old_id).cloned() else {
            continue;
        };
        let mut copy = orig.clone();
        copy.id = new_id.clone();
        copy.z_order = format!("a{:06}", engine.next_id_seq);
        engine.next_id_seq = engine.next_id_seq.saturating_add(1);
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
        translate_node(&mut copy, delta);
        match &mut copy.kind {
            NodeKind::Card { text_key, .. } => {
                let text = engine.sync.text.get_text(text_key);
                text_key.clone_from(&new_id.0);
                text_copies.push((new_id.0.clone(), text));
            }
            NodeKind::Connector { start, end, .. } => {
                remap_endpoint(start, &id_remap);
                remap_endpoint(end, &id_remap);
            }
            _ => {}
        }
        new_nodes.push(copy);
    }

    let new_selection: BTreeSet<NodeId> = engine
        .selection
        .iter()
        .filter_map(|id| id_remap.get(id).cloned())
        .collect();

    if engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert: new_nodes,
            agent_turn: None,
        })
        .is_ok()
    {
        apply_text_copies(engine, text_copies);
        engine.selection.clone_from(&new_selection);
        engine.smart_dup = Some(SmartDuplicateState {
            last_duplicated_ids: new_selection,
            offset: delta,
            has_custom_step: had_custom,
        });
    }
}

pub(crate) fn set_smart_duplicate(
    engine: &mut CanvasEngine,
    ids: BTreeSet<NodeId>,
    offset: Vec2,
    has_custom_step: bool,
) {
    engine.smart_dup = Some(SmartDuplicateState {
        last_duplicated_ids: ids,
        offset,
        has_custom_step,
    });
}

pub(crate) fn record_smart_step(engine: &mut CanvasEngine, delta: Vec2) {
    if delta.length_sq() <= 1e-8 {
        return;
    }
    if let Some(sd) = &mut engine.smart_dup
        && !engine.selection.is_empty()
        && sd.last_duplicated_ids == engine.selection
    {
        if sd.has_custom_step {
            sd.offset = sd.offset + delta;
        } else {
            sd.offset = delta;
            sd.has_custom_step = true;
        }
    }
}
