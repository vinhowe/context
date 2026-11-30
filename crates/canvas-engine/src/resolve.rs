use crate::connector::resolve_endpoint_static;
use crate::geometry::descendants_of;
use canvas_math::Vec2;
use canvas_schema::{
    AtomicPatch, Command, ConnectorEndpoint, Node, NodeId, NodeKind, NodeOp, NodeTransform,
    Rejection,
};
use canvas_sync::BoardDoc;
use std::collections::BTreeSet;

/// Pure command resolver: computes validated forward + inverse ops with zero re-entrant callbacks.
///
/// # Errors
/// Returns [`Rejection`] if geometry is non-finite, IDs are missing/duplicated, or a cycle would form.
pub fn resolve_command(doc: &BoardDoc, cmd: &Command) -> Result<AtomicPatch, Rejection> {
    match cmd {
        Command::CreateNode { node, agent_turn } => {
            validate_node(doc, node)?;
            Ok(AtomicPatch {
                ops: vec![NodeOp::Upsert(node.clone())],
                inverse: vec![NodeOp::Remove(node.id.clone())],
                agent_turn: agent_turn.clone(),
            })
        }
        Command::DeleteNodes { ids, agent_turn } => resolve_delete(doc, ids, agent_turn.clone()),
        Command::TranslateNodes {
            ids,
            delta,
            agent_turn,
        } => {
            if !delta.is_finite() {
                return Err(Rejection::NonFiniteGeometry);
            }
            resolve_translate(doc, ids, *delta, agent_turn.clone())
        }
        Command::TransformNodes {
            updates,
            agent_turn,
        } => resolve_transform(doc, updates, agent_turn.clone()),
        Command::UpdateNodes { nodes, agent_turn } => {
            resolve_update_nodes(doc, nodes, agent_turn.clone())
        }
        Command::ReparentNode {
            id,
            new_parent,
            agent_turn,
        } => resolve_reparent(doc, id, new_parent.as_ref(), agent_turn.clone()),
        Command::ReplaceNodes {
            remove,
            insert,
            agent_turn,
        } => resolve_replace(doc, remove, insert, agent_turn.clone()),
    }
}

fn validate_node(doc: &BoardDoc, node: &Node) -> Result<(), Rejection> {
    if !node.has_valid_geometry() {
        return Err(Rejection::NonFiniteGeometry);
    }
    if doc.nodes.contains_key(&node.id) {
        return Err(Rejection::DuplicateNodeId(node.id.clone()));
    }
    if let Some(parent) = &node.parent
        && !doc.nodes.contains_key(parent)
    {
        return Err(Rejection::MissingNode(parent.clone()));
    }
    if let NodeKind::Connector { start, end, .. } = &node.kind {
        for ep in [start, end] {
            if let ConnectorEndpoint::Bound { node_id, .. } = ep
                && (node_id == &node.id || !doc.nodes.contains_key(node_id))
            {
                return Err(Rejection::MissingNode(node_id.clone()));
            }
        }
    }
    Ok(())
}

fn surviving_ancestor(
    doc: &BoardDoc,
    start: &NodeId,
    to_delete: &BTreeSet<NodeId>,
) -> Option<NodeId> {
    let mut cur = doc.nodes.get(start).and_then(|n| n.parent.as_ref());
    for _ in 0..32 {
        let pid = cur?;
        if !to_delete.contains(pid) {
            return doc.nodes.contains_key(pid).then(|| pid.clone());
        }
        cur = doc.nodes.get(pid).and_then(|n| n.parent.as_ref());
    }
    None
}

fn reparent_surviving_children(doc: &BoardDoc, to_delete: &BTreeSet<NodeId>) -> Vec<(Node, Node)> {
    let mut out = Vec::new();
    for (id, node) in &doc.nodes {
        if to_delete.contains(id) {
            continue;
        }
        if let Some(parent_id) = &node.parent
            && to_delete.contains(parent_id)
        {
            let mut updated = node.clone();
            updated.parent = surviving_ancestor(doc, parent_id, to_delete);
            out.push((updated, node.clone()));
        }
    }
    out
}

fn collect_delete_targets(doc: &BoardDoc, ids: &[NodeId]) -> Result<BTreeSet<NodeId>, Rejection> {
    let mut to_delete = BTreeSet::new();
    for id in ids {
        let Some(existing) = doc.nodes.get(id) else {
            return Err(Rejection::MissingNode(id.clone()));
        };
        to_delete.insert(id.clone());
        if matches!(existing.kind, NodeKind::Group | NodeKind::Section { .. }) {
            for desc_id in descendants_of(doc, id) {
                if doc.nodes.get(&desc_id).is_some_and(|n| !n.is_locked()) {
                    to_delete.insert(desc_id);
                }
            }
        }
    }
    prune_empty_group_ancestors(doc, &mut to_delete);
    Ok(to_delete)
}

fn resolve_delete(
    doc: &BoardDoc,
    ids: &[NodeId],
    agent_turn: Option<canvas_schema::AgentTurnId>,
) -> Result<AtomicPatch, Rejection> {
    let to_delete = collect_delete_targets(doc, ids)?;

    let mut ops = Vec::with_capacity(to_delete.len());
    let mut inverse = Vec::with_capacity(to_delete.len());
    let reparented = reparent_surviving_children(doc, &to_delete);

    // Detach surviving connectors bound to any deleted target atomically so undo restores bindings.
    let mut detached_connectors = Vec::new();
    for (cid, node) in &doc.nodes {
        if to_delete.contains(cid) {
            continue;
        }
        let base_node = reparented
            .iter()
            .find(|(updated, _)| &updated.id == cid)
            .map_or(node, |(updated, _)| updated);
        if let Some(detached) = detach_connector_from_deleted(doc, base_node, &to_delete) {
            detached_connectors.push((detached, node.clone()));
        }
    }

    for id in &to_delete {
        if let Some(existing) = doc.nodes.get(id) {
            ops.push(NodeOp::Remove(id.clone()));
            inverse.push(NodeOp::Upsert(existing.clone()));
        }
    }
    let detached_ids: BTreeSet<NodeId> = detached_connectors
        .iter()
        .map(|(n, _)| n.id.clone())
        .collect();
    for (updated, original) in reparented {
        if !detached_ids.contains(&updated.id) {
            ops.push(NodeOp::Upsert(updated));
            inverse.push(NodeOp::Upsert(original));
        }
    }
    for (detached, original) in detached_connectors {
        ops.push(NodeOp::Upsert(detached));
        inverse.push(NodeOp::Upsert(original));
    }

    Ok(AtomicPatch {
        ops,
        inverse,
        agent_turn,
    })
}

fn prune_empty_group_ancestors(doc: &BoardDoc, to_delete: &mut BTreeSet<NodeId>) {
    let mut frontier: Vec<NodeId> = to_delete
        .iter()
        .filter_map(|id| doc.nodes.get(id).and_then(|n| n.parent.clone()))
        .collect();
    while let Some(cand_id) = frontier.pop() {
        if to_delete.contains(&cand_id) {
            continue;
        }
        let Some(cand) = doc.nodes.get(&cand_id) else {
            continue;
        };
        if !matches!(cand.kind, NodeKind::Group) {
            continue;
        }
        let has_surviving_child = doc
            .nodes
            .values()
            .any(|n| n.parent.as_ref() == Some(&cand_id) && !to_delete.contains(&n.id));
        if !has_surviving_child {
            to_delete.insert(cand_id);
            if let Some(parent) = &cand.parent {
                frontier.push(parent.clone());
            }
        }
    }
}

fn detach_connector_from_deleted(
    doc: &BoardDoc,
    node: &Node,
    deleted: &BTreeSet<NodeId>,
) -> Option<Node> {
    let NodeKind::Connector { start, end, .. } = &node.kind else {
        return None;
    };
    let s_hit = start
        .bound_node_id()
        .is_some_and(|tid| deleted.contains(tid));
    let e_hit = end.bound_node_id().is_some_and(|tid| deleted.contains(tid));
    if !s_hit && !e_hit {
        return None;
    }
    let fb_s = Vec2::new(node.bounds.x, node.bounds.y);
    let fb_e = Vec2::new(
        node.bounds.x + node.bounds.width,
        node.bounds.y + node.bounds.height,
    );
    let mut updated = node.clone();
    if let NodeKind::Connector {
        start: ref mut s,
        end: ref mut e,
        ..
    } = updated.kind
    {
        if s_hit {
            let pos = resolve_endpoint_static(doc, s, fb_s);
            *s = ConnectorEndpoint::Free { pos };
        }
        if e_hit {
            let pos = resolve_endpoint_static(doc, e, fb_e);
            *e = ConnectorEndpoint::Free { pos };
        }
    }
    Some(updated)
}

fn resolve_translate(
    doc: &BoardDoc,
    ids: &[NodeId],
    delta: Vec2,
    agent_turn: Option<canvas_schema::AgentTurnId>,
) -> Result<AtomicPatch, Rejection> {
    let mut moving = BTreeSet::new();
    for id in ids {
        let Some(existing) = doc.nodes.get(id) else {
            return Err(Rejection::MissingNode(id.clone()));
        };
        moving.insert(id.clone());
        if matches!(existing.kind, NodeKind::Group | NodeKind::Section { .. }) {
            for desc_id in descendants_of(doc, id) {
                if doc.nodes.get(&desc_id).is_some_and(|n| !n.is_locked()) {
                    moving.insert(desc_id);
                }
            }
        }
    }
    let mut ops = Vec::with_capacity(moving.len());
    let mut inverse = Vec::with_capacity(moving.len());
    for id in &moving {
        let Some(existing) = doc.nodes.get(id) else {
            continue;
        };
        let mut moved = existing.clone();
        crate::geometry::translate_node(&mut moved, delta);
        if !moved.has_valid_geometry() {
            return Err(Rejection::NonFiniteGeometry);
        }
        ops.push(NodeOp::Upsert(moved));
        inverse.push(NodeOp::Upsert(existing.clone()));
    }
    Ok(AtomicPatch {
        ops,
        inverse,
        agent_turn,
    })
}

fn resolve_transform(
    doc: &BoardDoc,
    updates: &[NodeTransform],
    agent_turn: Option<canvas_schema::AgentTurnId>,
) -> Result<AtomicPatch, Rejection> {
    let mut ops = Vec::with_capacity(updates.len());
    let mut inverse = Vec::with_capacity(updates.len());
    for u in updates {
        if !u.bounds.is_valid() || !u.rotation_rad.is_finite() {
            return Err(Rejection::NonFiniteGeometry);
        }
        let Some(existing) = doc.nodes.get(&u.id) else {
            return Err(Rejection::MissingNode(u.id.clone()));
        };
        let mut next = existing.clone();
        if let NodeKind::Ink(stroke) = &mut next.kind {
            crate::geometry::scale_ink_in_bounds(stroke, existing.bounds, u.bounds);
        }
        next.bounds = u.bounds;
        next.rotation_rad = u.rotation_rad;
        if !next.has_valid_geometry() {
            return Err(Rejection::NonFiniteGeometry);
        }
        ops.push(NodeOp::Upsert(next));
        inverse.push(NodeOp::Upsert(existing.clone()));
    }
    Ok(AtomicPatch {
        ops,
        inverse,
        agent_turn,
    })
}

fn resolve_update_nodes(
    doc: &BoardDoc,
    nodes: &[Node],
    agent_turn: Option<canvas_schema::AgentTurnId>,
) -> Result<AtomicPatch, Rejection> {
    let mut ops = Vec::with_capacity(nodes.len());
    let mut inverse = Vec::with_capacity(nodes.len());
    for node in nodes {
        if !node.has_valid_geometry() {
            return Err(Rejection::NonFiniteGeometry);
        }
        let Some(existing) = doc.nodes.get(&node.id) else {
            return Err(Rejection::MissingNode(node.id.clone()));
        };
        ops.push(NodeOp::Upsert(node.clone()));
        inverse.push(NodeOp::Upsert(existing.clone()));
    }
    Ok(AtomicPatch {
        ops,
        inverse,
        agent_turn,
    })
}

fn resolve_reparent(
    doc: &BoardDoc,
    id: &NodeId,
    new_parent: Option<&NodeId>,
    agent_turn: Option<canvas_schema::AgentTurnId>,
) -> Result<AtomicPatch, Rejection> {
    let Some(existing) = doc.nodes.get(id) else {
        return Err(Rejection::MissingNode(id.clone()));
    };
    if let Some(parent) = new_parent {
        if !doc.nodes.contains_key(parent) {
            return Err(Rejection::MissingNode(parent.clone()));
        }
        let mut cursor = Some(parent);
        while let Some(cur) = cursor {
            if cur == id {
                return Err(Rejection::CycleDetected {
                    id: id.clone(),
                    parent: parent.clone(),
                });
            }
            cursor = doc.nodes.get(cur).and_then(|n| n.parent.as_ref());
        }
    }
    let mut updated = existing.clone();
    updated.parent = new_parent.cloned();
    Ok(AtomicPatch {
        ops: vec![NodeOp::Upsert(updated)],
        inverse: vec![NodeOp::Upsert(existing.clone())],
        agent_turn,
    })
}

fn resolve_replace(
    doc: &BoardDoc,
    remove: &[NodeId],
    insert: &[Node],
    agent_turn: Option<canvas_schema::AgentTurnId>,
) -> Result<AtomicPatch, Rejection> {
    let mut ops = Vec::with_capacity(remove.len() + insert.len());
    let mut inverse = Vec::with_capacity(remove.len() + insert.len());
    let remove_set: BTreeSet<NodeId> = remove.iter().cloned().collect();
    let insert_ids: BTreeSet<NodeId> = insert.iter().map(|n| n.id.clone()).collect();

    for id in remove {
        let Some(existing) = doc.nodes.get(id) else {
            return Err(Rejection::MissingNode(id.clone()));
        };
        ops.push(NodeOp::Remove(id.clone()));
        inverse.push(NodeOp::Upsert(existing.clone()));
    }
    for node in insert {
        if !node.has_valid_geometry() {
            return Err(Rejection::NonFiniteGeometry);
        }
        if let Some(existing) = doc.nodes.get(&node.id) {
            ops.push(NodeOp::Upsert(node.clone()));
            inverse.push(NodeOp::Upsert(existing.clone()));
        } else {
            ops.push(NodeOp::Upsert(node.clone()));
            inverse.push(NodeOp::Remove(node.id.clone()));
        }
    }
    // Detach surviving connectors bound to any removed node not re-inserted.
    let truly_removed: BTreeSet<NodeId> = remove_set.difference(&insert_ids).cloned().collect();
    if !truly_removed.is_empty() {
        for (cid, node) in &doc.nodes {
            if remove_set.contains(cid) || insert_ids.contains(cid) {
                continue;
            }
            if let Some(detached) = detach_connector_from_deleted(doc, node, &truly_removed) {
                ops.push(NodeOp::Upsert(detached));
                inverse.push(NodeOp::Upsert(node.clone()));
            }
        }
    }

    Ok(AtomicPatch {
        ops,
        inverse,
        agent_turn,
    })
}
