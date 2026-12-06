//! Structural clipboard (`⌘/Ctrl+C, X, V`) and smart step-and-repeat (`⌘/Ctrl+D`).

use crate::CanvasEngine;
use crate::actions::ActionEffect;
use crate::connector::resolve_endpoint_pair_in_scene;
use crate::geometry::{descendants_of, translate_node};
use crate::scene::EffectiveScene;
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
        NodeKind::LinkUnfurl { .. } => "link",
    }
}

/// Insert `root_id`'s unlocked descendants into `out` when `root_id` is a `Group`
/// (or a `Section` if `include_sections` is true).
pub(crate) fn expand_unlocked_descendants(
    doc: &BoardDoc,
    root_id: &NodeId,
    include_sections: bool,
    out: &mut BTreeSet<NodeId>,
) {
    let Some(node) = doc.nodes.get(root_id) else {
        return;
    };
    let expand = matches!(node.kind, NodeKind::Group)
        || (include_sections && matches!(node.kind, NodeKind::Section { .. }));
    if !expand {
        return;
    }
    for did in descendants_of(doc, root_id) {
        if doc.nodes.get(&did).is_some_and(|n| !n.is_locked()) {
            out.insert(did);
        }
    }
}

pub(crate) fn collect_selected_subtree(
    doc: &BoardDoc,
    selection: &BTreeSet<NodeId>,
    include_sections: bool,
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
        expand_unlocked_descendants(doc, id, include_sections, &mut ids);
    }
    ids.into_iter()
        .filter_map(|id| doc.nodes.get(&id).cloned().map(|n| (id, n)))
        .collect()
}

pub(crate) fn detach_external_connector_endpoints(
    scene: &EffectiveScene<'_>,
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
    let (r_s, r_e) = resolve_endpoint_pair_in_scene(scene, text, (start, end), (fb_s, fb_e));
    if start
        .bound_node_id()
        .is_some_and(|tid| !covered_ids.contains(tid))
    {
        *start = ConnectorEndpoint::Free { pos: r_s.pos };
    }
    if end
        .bound_node_id()
        .is_some_and(|tid| !covered_ids.contains(tid))
    {
        *end = ConnectorEndpoint::Free { pos: r_e.pos };
    }
}

fn remap_endpoint(ep: &mut ConnectorEndpoint, remap: &BTreeMap<NodeId, NodeId>) {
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

pub(crate) enum CloneParent {
    PreserveExternal,
    ReparentRoots(Option<NodeId>),
}

pub(crate) struct CloneSubtreeOpts<'a> {
    pub delta: Vec2,
    pub detach_external: bool,
    pub remap_card_text_key: bool,
    pub parent: CloneParent,
    pub text_snapshots: Option<&'a BTreeMap<NodeId, String>>,
}

pub(crate) struct ClonedSubtree {
    pub nodes: Vec<Node>,
    pub id_remap: BTreeMap<NodeId, NodeId>,
    pub text_copies: Vec<(String, String)>,
    pub root_ids: BTreeSet<NodeId>,
}

fn alloc_z_order_after(engine: &mut CanvasEngine, max_z: Option<&str>) -> String {
    let seq = engine.next_id_seq;
    engine.next_id_seq = engine.next_id_seq.saturating_add(1);
    let cand = format!("a{seq:06}");
    match max_z {
        Some(m) if m >= cand.as_str() => format!("{m}z{seq:06}"),
        _ => cand,
    }
}

pub(crate) fn clone_node_subtree<'a>(
    engine: &mut CanvasEngine,
    sources: impl IntoIterator<Item = &'a Node, IntoIter: Clone>,
    source_roots: &BTreeSet<NodeId>,
    opts: &CloneSubtreeOpts<'_>,
) -> ClonedSubtree {
    let iter = sources.into_iter();
    let id_remap: BTreeMap<NodeId, NodeId> = iter
        .clone()
        .map(|o| (o.id.clone(), engine.alloc_node_id(prefix_for_kind(&o.kind))))
        .collect();
    let covered_ids: BTreeSet<NodeId> = if opts.detach_external {
        id_remap.keys().cloned().collect()
    } else {
        BTreeSet::new()
    };

    let mut nodes = Vec::with_capacity(id_remap.len());
    let mut text_copies = Vec::new();
    let max_z = engine
        .sync
        .view_doc
        .nodes
        .values()
        .map(|n| n.z_order.as_str())
        .max()
        .map(str::to_owned);
    for orig in iter {
        let Some(new_id) = id_remap.get(&orig.id).cloned() else {
            continue;
        };
        let mut copy = orig.clone();
        copy.id = new_id.clone();
        copy.z_order = alloc_z_order_after(engine, max_z.as_deref());
        copy.parent = match &opts.parent {
            CloneParent::PreserveExternal => orig
                .parent
                .as_ref()
                .map(|p| id_remap.get(p).cloned().unwrap_or_else(|| p.clone())),
            CloneParent::ReparentRoots(paste_parent) => orig
                .parent
                .as_ref()
                .and_then(|p| id_remap.get(p).cloned())
                .or_else(|| {
                    (source_roots.contains(&orig.id)
                        && !matches!(copy.kind, NodeKind::Section { .. }))
                    .then(|| paste_parent.clone())
                    .flatten()
                }),
        };
        if opts.detach_external {
            let scene = EffectiveScene::durable_with_layout(
                &engine.sync.view_doc,
                Some(engine.layout_hook()),
            );
            detach_external_connector_endpoints(&scene, &engine.sync.text, &mut copy, &covered_ids);
        }
        if opts.delta != Vec2::ZERO {
            translate_node(&mut copy, opts.delta);
        }
        match &mut copy.kind {
            NodeKind::Card { text_key, .. } => {
                let body = match opts.text_snapshots {
                    Some(snaps) => snaps.get(&orig.id).cloned().unwrap_or_default(),
                    None => engine.sync.text.get_text(text_key),
                };
                if opts.remap_card_text_key {
                    text_key.clone_from(&new_id.0);
                }
                text_copies.push((new_id.0.clone(), body));
            }
            NodeKind::Connector { start, end, .. } => {
                remap_endpoint(start, &id_remap);
                remap_endpoint(end, &id_remap);
            }
            _ => {}
        }
        nodes.push(copy);
    }

    let root_ids = source_roots
        .iter()
        .filter_map(|id| id_remap.get(id).cloned())
        .collect();
    ClonedSubtree {
        nodes,
        id_remap,
        text_copies,
        root_ids,
    }
}

/// Copy current selection (including internal group hierarchy, internal bound connectors, and Card text).
pub fn copy_selection(engine: &mut CanvasEngine) -> ActionEffect {
    let orig_map = collect_selected_subtree(&engine.sync.view_doc, &engine.selection, true);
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
    let scene =
        EffectiveScene::durable_with_layout(&engine.sync.view_doc, Some(engine.layout_hook()));
    for orig in orig_map.values() {
        let mut copy = orig.clone();
        if copy
            .parent
            .as_ref()
            .is_some_and(|p| !copied_ids.contains(p))
        {
            copy.parent = None;
        }
        detach_external_connector_endpoints(&scene, &engine.sync.text, &mut copy, &copied_ids);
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
    let paste_parent = engine
        .entered_group
        .as_ref()
        .filter(|gid| engine.sync.view_doc.nodes.contains_key(*gid))
        .cloned();
    let cloned = clone_node_subtree(
        engine,
        &payload.nodes,
        &payload.root_ids,
        &CloneSubtreeOpts {
            delta: Vec2::new(step, step),
            detach_external: false,
            remap_card_text_key: true,
            parent: CloneParent::ReparentRoots(paste_parent),
            text_snapshots: Some(&payload.text_snapshots),
        },
    );
    engine.clipboard = Some(payload);

    if engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert: cloned.nodes,
            agent_turn: None,
        })
        .is_ok()
    {
        apply_text_copies(engine, cloned.text_copies);
        engine.selection = cloned.root_ids;
        ActionEffect::Handled
    } else {
        ActionEffect::Ignored
    }
}

/// Duplicate all selected nodes with smart step-and-repeat memory (`⌘/Ctrl+D`).
pub fn duplicate_selection(engine: &mut CanvasEngine) {
    let orig_map = collect_selected_subtree(&engine.sync.view_doc, &engine.selection, true);
    if orig_map.is_empty() {
        return;
    }
    let (delta, had_custom) = match &engine.smart_dup {
        Some(sd) if !engine.selection.is_empty() && sd.last_duplicated_ids == engine.selection => {
            (sd.offset, sd.has_custom_step)
        }
        _ => (DEFAULT_DUP_OFFSET, false),
    };
    let selection = engine.selection.clone();
    let cloned = clone_node_subtree(
        engine,
        orig_map.values(),
        &selection,
        &CloneSubtreeOpts {
            delta,
            detach_external: true,
            remap_card_text_key: true,
            parent: CloneParent::PreserveExternal,
            text_snapshots: None,
        },
    );

    if engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert: cloned.nodes,
            agent_turn: None,
        })
        .is_ok()
    {
        apply_text_copies(engine, cloned.text_copies);
        engine.selection.clone_from(&cloned.root_ids);
        set_smart_duplicate(engine, cloned.root_ids, delta, had_custom);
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
