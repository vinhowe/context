use crate::CanvasEngine;
use crate::select;
use crate::state::{self, ToolState};
use canvas_math::Vec2;
use canvas_schema::{Node, NodeId, NodeKind};
use canvas_sync::BoardDoc;
use std::collections::{BTreeMap, BTreeSet};

impl CanvasEngine {
    fn reconcile_originals_map(
        originals: &mut BTreeMap<NodeId, Node>,
        nodes: &BTreeMap<NodeId, Node>,
    ) -> bool {
        originals.retain(|id, _| nodes.contains_key(id));
        for orig in originals.values_mut() {
            select::sync_snapshot_links(orig, nodes);
        }
        originals.is_empty()
    }

    fn reconcile_alt_clones(
        ac: &mut state::AltDragClones,
        originals: &BTreeMap<NodeId, Node>,
        nodes: &BTreeMap<NodeId, Node>,
        stale_clones: &mut Vec<NodeId>,
        view_rebuilt: bool,
    ) -> bool {
        for (old_id, clone_id) in &ac.id_remap {
            let keep =
                originals.contains_key(old_id) && (view_rebuilt || nodes.contains_key(clone_id));
            if !keep {
                stale_clones.push(clone_id.clone());
            }
        }
        ac.id_remap.retain(|old_id, clone_id| {
            originals.contains_key(old_id) && (view_rebuilt || nodes.contains_key(clone_id))
        });
        let live_clones: BTreeSet<NodeId> = ac.id_remap.values().cloned().collect();
        ac.clones.retain(|id, _| live_clones.contains(id));
        ac.root_ids.retain(|id| live_clones.contains(id));
        ac.text_copies
            .retain(|(key, _)| live_clones.iter().any(|id| id.0 == *key));
        for (old_id, clone_id) in &ac.id_remap {
            if let Some(clone) = ac.clones.get_mut(clone_id) {
                if let Some(orig) = originals.get(old_id) {
                    clone.parent = orig
                        .parent
                        .as_ref()
                        .map(|pid| ac.id_remap.get(pid).cloned().unwrap_or_else(|| pid.clone()));
                }
                sanitize_alt_clone_links(clone, nodes, &live_clones);
            }
        }
        ac.clones.is_empty()
    }

    fn reconcile_dragging_state(
        drag: &mut state::DraggingState,
        nodes: &BTreeMap<NodeId, Node>,
        stale_clones: &mut Vec<NodeId>,
        view_rebuilt: bool,
    ) -> bool {
        let empty = Self::reconcile_originals_map(&mut drag.originals, nodes);
        drag.pre_detached_bases
            .retain(|id, _| drag.originals.contains_key(id) && nodes.contains_key(id));
        for base in drag.pre_detached_bases.values_mut() {
            select::sync_snapshot_links(base, nodes);
        }
        drag.original_selection.retain(|id| nodes.contains_key(id));
        if let Some(ac) = &mut drag.alt_clones
            && Self::reconcile_alt_clones(ac, &drag.originals, nodes, stale_clones, view_rebuilt)
        {
            drag.alt_clones = None;
        }
        empty
    }

    fn reconcile_dragging_connector_end(
        st: &mut state::DraggingConnectorEndState,
        nodes: &BTreeMap<NodeId, Node>,
    ) -> bool {
        let hover_pos = st.hover_target.as_ref().map(|(_, wp)| *wp);
        if let Some((canvas_schema::ConnectorEndpoint::Bound { node_id, .. }, _)) = &st.hover_target
            && !nodes.contains_key(node_id)
        {
            st.hover_target = None;
        }
        if let Some(canvas_schema::ConnectorEndpoint::Bound { node_id, .. }) = &st.current_endpoint
            && !nodes.contains_key(node_id)
        {
            let fallback =
                hover_pos.unwrap_or_else(|| Vec2::new(st.original.bounds.x, st.original.bounds.y));
            st.current_endpoint = Some(canvas_schema::ConnectorEndpoint::Free { pos: fallback });
        }
        select::sync_snapshot_links(&mut st.original, nodes);
        !nodes
            .get(&st.node_id)
            .is_some_and(|n| matches!(n.kind, NodeKind::Connector { .. }))
    }

    fn reconcile_creating_connector(
        cc: &mut state::CreatingConnectorState,
        nodes: &BTreeMap<NodeId, Node>,
    ) {
        if let canvas_schema::ConnectorEndpoint::Bound { node_id, .. } = &cc.start
            && !nodes.contains_key(node_id)
        {
            cc.start = canvas_schema::ConnectorEndpoint::Free {
                pos: cc.current_world,
            };
        }
        if let Some((canvas_schema::ConnectorEndpoint::Bound { node_id, .. }, _)) = &cc.hover_target
            && !nodes.contains_key(node_id)
        {
            cc.hover_target = None;
        }
    }

    pub(crate) fn apply_reconciled_patch(&mut self, patch: canvas_schema::AtomicPatch) {
        let ops = patch.ops.clone();
        let _ = self.sync.queue_local_patch(patch);
        self.reconcile_after_patch(&ops);
    }

    pub(crate) fn reconcile_after_patch(&mut self, ops: &[canvas_schema::NodeOp]) {
        if let ToolState::Erasing(erase) = &mut self.tool {
            reconcile_erasing_after_patch(erase, ops, &mut self.sync.view_doc);
        }
        self.reconcile_tool_after_sync(false);
    }

    pub(crate) fn reconcile_after_committed(&mut self, ops: Option<&[canvas_schema::NodeOp]>) {
        if self.sync.last_view_rebuilt() {
            self.reconcile_tool_after_sync(true);
        } else if let Some(applied) = ops {
            self.reconcile_after_patch(applied);
        } else {
            self.reconcile_tool_after_sync(false);
        }
    }

    pub(crate) fn reconcile_tool_after_sync(&mut self, view_rebuilt: bool) {
        if view_rebuilt && let ToolState::Erasing(erase) = &mut self.tool {
            reconcile_erasing_after_sync(erase, &mut self.sync.view_doc);
        }
        let mut stale_clones = Vec::new();
        let reset_tool = {
            let nodes = &self.sync.view_doc.nodes;
            match &mut self.tool {
                ToolState::InteractingWidget { node_id } => !nodes
                    .get(node_id)
                    .is_some_and(|n| matches!(n.kind, NodeKind::Widget { .. })),
                ToolState::EditingText { node_id, .. } => !nodes
                    .get(node_id)
                    .is_some_and(|n| matches!(n.kind, NodeKind::Card { .. })),
                ToolState::Dragging(drag) => {
                    Self::reconcile_dragging_state(drag, nodes, &mut stale_clones, view_rebuilt)
                }
                ToolState::Resizing(res) => {
                    Self::reconcile_originals_map(&mut res.originals, nodes)
                }
                ToolState::Rotating(rot) => {
                    Self::reconcile_originals_map(&mut rot.originals, nodes)
                }
                ToolState::DraggingConnectorEnd(st) => {
                    Self::reconcile_dragging_connector_end(st, nodes)
                }
                ToolState::Marquee {
                    initial_selection, ..
                }
                | ToolState::Lasso {
                    initial_selection, ..
                } => {
                    initial_selection.retain(|id| nodes.contains_key(id));
                    false
                }
                ToolState::CreatingConnector(cc) => {
                    Self::reconcile_creating_connector(cc, nodes);
                    false
                }
                _ => false,
            }
        };
        for clone_id in stale_clones {
            self.sync.view_doc.nodes.remove(&clone_id);
        }
        if reset_tool {
            self.tool = ToolState::Idle;
        }
        self.refresh_drag_and_selection_after_sync();
    }

    fn reapply_active_gesture_preview(&mut self) {
        match &self.tool {
            ToolState::Dragging(drag) => {
                if let Some(ac) = &drag.alt_clones {
                    select::apply_drag_preview(
                        &mut self.sync.view_doc,
                        &ac.clones,
                        &BTreeMap::new(),
                        drag.current_delta,
                    );
                } else if drag.current_delta.length_sq() > 1e-6 {
                    select::apply_drag_preview(
                        &mut self.sync.view_doc,
                        &drag.originals,
                        &drag.pre_detached_bases,
                        drag.current_delta,
                    );
                }
            }
            ToolState::Resizing(res) => {
                if let Some((world, aspect_lock, from_center)) = res.last_preview {
                    let hook = (&self.layout_runtime, self.fonts.generation());
                    select::apply_resize_preview(
                        &mut self.sync.view_doc,
                        (&self.sync.text, Some(hook)),
                        res,
                        world,
                        select::ResizeFlags {
                            aspect_lock,
                            from_center,
                        },
                    );
                }
            }
            ToolState::Rotating(rot) => {
                if rot.delta_rad.abs() > 1e-6 {
                    let hook = (&self.layout_runtime, self.fonts.generation());
                    select::apply_rotate_preview(
                        &mut self.sync.view_doc,
                        (&self.sync.text, Some(hook)),
                        &rot.originals,
                        rot.pivot_world,
                        rot.delta_rad,
                    );
                }
            }
            ToolState::DraggingConnectorEnd(st) => {
                reapply_connector_end_preview(&mut self.sync.view_doc, st);
            }
            _ => {}
        }
    }

    pub(crate) fn refresh_drag_and_selection_after_sync(&mut self) {
        self.reapply_active_gesture_preview();
        let nodes = &self.sync.view_doc.nodes;
        self.selection.retain(|id| nodes.contains_key(id));
        if self
            .entered_group
            .as_ref()
            .is_some_and(|gid| !nodes.contains_key(gid))
        {
            self.entered_group = None;
        }
        if self
            .hovered_node
            .as_ref()
            .is_some_and(|hid| !nodes.contains_key(hid))
        {
            self.hovered_node = None;
        }
    }
}

fn reapply_connector_end_preview(doc: &mut BoardDoc, st: &state::DraggingConnectorEndState) {
    let Some(ep) = &st.current_endpoint else {
        return;
    };
    let safe_ep = match ep {
        canvas_schema::ConnectorEndpoint::Bound { node_id, .. }
            if !doc.nodes.contains_key(node_id) =>
        {
            let pos = st.hover_target.as_ref().map_or_else(
                || Vec2::new(st.original.bounds.x, st.original.bounds.y),
                |(_, wp)| *wp,
            );
            canvas_schema::ConnectorEndpoint::Free { pos }
        }
        other => other.clone(),
    };
    if let Some(node) = doc.nodes.get_mut(&st.node_id)
        && let NodeKind::Connector { start, end, .. } = &mut node.kind
    {
        if st.is_start {
            *start = safe_ep;
        } else {
            *end = safe_ep;
        }
    }
}

fn sanitize_alt_clone_links(
    clone: &mut Node,
    nodes: &BTreeMap<NodeId, Node>,
    live_clones: &BTreeSet<NodeId>,
) {
    if let Some(pid) = &clone.parent
        && !nodes.contains_key(pid)
        && !live_clones.contains(pid)
    {
        clone.parent = None;
    }
    let fallback_s = Vec2::new(clone.bounds.x, clone.bounds.y);
    let fallback_e = Vec2::new(
        clone.bounds.x + clone.bounds.width,
        clone.bounds.y + clone.bounds.height,
    );
    if let NodeKind::Connector { start, end, .. } = &mut clone.kind {
        detach_missing_clone_endpoint(start, nodes, live_clones, fallback_s);
        detach_missing_clone_endpoint(end, nodes, live_clones, fallback_e);
    }
}

fn detach_missing_clone_endpoint(
    ep: &mut canvas_schema::ConnectorEndpoint,
    nodes: &BTreeMap<NodeId, Node>,
    live_clones: &BTreeSet<NodeId>,
    fallback: Vec2,
) {
    if let canvas_schema::ConnectorEndpoint::Bound { node_id, .. } = ep
        && !nodes.contains_key(node_id)
        && !live_clones.contains(node_id)
    {
        *ep = canvas_schema::ConnectorEndpoint::Free { pos: fallback };
    }
}

fn reconcile_erasing_after_sync(erase: &mut state::ActiveErase, doc: &mut BoardDoc) {
    erase
        .pending_removals
        .retain(|id| doc.nodes.contains_key(id));
    erase.originals.retain(|id, _| doc.nodes.contains_key(id));
    for orig in erase.originals.values_mut() {
        select::sync_snapshot_links(orig, &doc.nodes);
    }
    erase.created.retain(|fid| {
        erase
            .fragment_sources
            .get(fid)
            .is_some_and(|src| erase.originals.contains_key(src))
    });
    erase
        .fragment_sources
        .retain(|fid, _| erase.created.contains(fid));
    erase
        .fragment_nodes
        .retain(|fid, _| erase.created.contains(fid));
    for orig_id in erase.originals.keys() {
        doc.nodes.remove(orig_id);
    }
    for (fid, frag) in &mut erase.fragment_nodes {
        frag.parent = erase
            .fragment_sources
            .get(fid)
            .and_then(|src| erase.originals.get(src))
            .and_then(|orig| orig.parent.clone());
        doc.nodes.insert(fid.clone(), frag.clone());
    }
}

fn prune_erase_fragments_for(erase: &mut state::ActiveErase, orig_id: &NodeId, doc: &mut BoardDoc) {
    let stale_frags: Vec<NodeId> = erase
        .fragment_sources
        .iter()
        .filter(|(_, src)| *src == orig_id)
        .map(|(fid, _)| fid.clone())
        .collect();
    for fid in stale_frags {
        erase.created.remove(&fid);
        erase.fragment_sources.remove(&fid);
        erase.fragment_nodes.remove(&fid);
        doc.nodes.remove(&fid);
    }
}

fn reconcile_erasing_after_patch(
    erase: &mut state::ActiveErase,
    ops: &[canvas_schema::NodeOp],
    doc: &mut BoardDoc,
) {
    for op in ops {
        match op {
            canvas_schema::NodeOp::Remove(id) => {
                erase.pending_removals.remove(id);
                if erase.originals.remove(id).is_some() {
                    prune_erase_fragments_for(erase, id, doc);
                }
                if erase.created.remove(id) {
                    erase.fragment_sources.remove(id);
                    erase.fragment_nodes.remove(id);
                }
            }
            canvas_schema::NodeOp::Upsert(node) => {
                if erase.originals.remove(&node.id).is_some() {
                    prune_erase_fragments_for(erase, &node.id, doc);
                }
            }
        }
    }
    for orig in erase.originals.values_mut() {
        if let Some(pid) = &orig.parent
            && !doc.nodes.contains_key(pid)
        {
            orig.parent = None;
        }
    }
    for (fid, frag) in &mut erase.fragment_nodes {
        if let Some(pid) = &frag.parent
            && !doc.nodes.contains_key(pid)
        {
            frag.parent = None;
            if let Some(live) = doc.nodes.get_mut(fid) {
                live.parent = None;
            }
        }
    }
}
