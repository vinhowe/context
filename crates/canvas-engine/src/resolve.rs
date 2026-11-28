use canvas_schema::{
    AtomicPatch, Command, Node, NodeId, NodeKind, NodeOp, NodeTransform, Rejection,
};
use canvas_sync::BoardDoc;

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
    if !node.bounds.is_valid() || !node.rotation_rad.is_finite() {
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
    Ok(())
}

fn resolve_delete(
    doc: &BoardDoc,
    ids: &[NodeId],
    agent_turn: Option<canvas_schema::AgentTurnId>,
) -> Result<AtomicPatch, Rejection> {
    let mut ops = Vec::with_capacity(ids.len());
    let mut inverse = Vec::with_capacity(ids.len());
    for id in ids {
        let Some(existing) = doc.nodes.get(id) else {
            return Err(Rejection::MissingNode(id.clone()));
        };
        ops.push(NodeOp::Remove(id.clone()));
        inverse.push(NodeOp::Upsert(existing.clone()));
    }
    Ok(AtomicPatch {
        ops,
        inverse,
        agent_turn,
    })
}

fn resolve_translate(
    doc: &BoardDoc,
    ids: &[NodeId],
    delta: canvas_math::Vec2,
    agent_turn: Option<canvas_schema::AgentTurnId>,
) -> Result<AtomicPatch, Rejection> {
    let mut ops = Vec::with_capacity(ids.len());
    let mut inverse = Vec::with_capacity(ids.len());
    for id in ids {
        let Some(existing) = doc.nodes.get(id) else {
            return Err(Rejection::MissingNode(id.clone()));
        };
        let mut moved = existing.clone();
        crate::geometry::translate_node(&mut moved, delta);
        if !moved.bounds.is_valid() {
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
        if !node.bounds.is_valid() || !node.rotation_rad.is_finite() {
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

    for id in remove {
        let Some(existing) = doc.nodes.get(id) else {
            return Err(Rejection::MissingNode(id.clone()));
        };
        ops.push(NodeOp::Remove(id.clone()));
        inverse.push(NodeOp::Upsert(existing.clone()));
    }
    for node in insert {
        if !node.bounds.is_valid() || !node.rotation_rad.is_finite() {
            return Err(Rejection::NonFiniteGeometry);
        }
        ops.push(NodeOp::Upsert(node.clone()));
        inverse.push(NodeOp::Remove(node.id.clone()));
    }
    Ok(AtomicPatch {
        ops,
        inverse,
        agent_turn,
    })
}
