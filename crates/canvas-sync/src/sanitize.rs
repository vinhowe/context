use crate::{BoardDelta, BoardDoc, MAX_DELTA_LOG};
use canvas_math::{Rect, Vec2};
use canvas_schema::{
    CommentAnchor, CommentThread, ConnectorEndpoint, Node, NodeId, NodeKind, NodeOp,
};
use std::collections::BTreeMap;

#[derive(Default)]
struct TouchedOps {
    upserted: Vec<NodeId>,
    parents: Vec<NodeId>,
    connectors: Vec<NodeId>,
    widgets: Vec<NodeId>,
    comments: Vec<NodeId>,
    comment_merges: Vec<NodeOp>,
    removed_bounds: BTreeMap<NodeId, Rect>,
}

impl BoardDoc {
    /// Apply raw node operations and deterministically repair dangling/cyclic parents, connector bindings,
    /// and comment anchors. Returns any extra `NodeOp::Upsert` repairs applied to keep the graph invariant-clean.
    pub fn apply_ops_sanitized(&mut self, ops: &[NodeOp]) -> Vec<NodeOp> {
        if ops.is_empty() {
            let empty = BTreeMap::new();
            let mut repairs = self.repair_all_parent_links();
            repairs.extend(self.repair_all_connector_links(&empty));
            repairs.extend(self.repair_all_comment_anchors(&empty));
            repairs.extend(self.repair_all_widget_snapshots());
            self.revision = self.revision.saturating_add(1);
            self.delta_log.clear();
            return repairs;
        }
        let mut touched = self.apply_raw_ops(ops);
        let mut repairs = std::mem::take(&mut touched.comment_merges);
        repairs.extend(self.repair_touched_parent_links(&touched));
        repairs.extend(self.repair_touched_connector_links(&touched));
        repairs.extend(self.repair_touched_comment_anchors(&touched));
        repairs.extend(self.repair_widget_snapshots_for(&touched.widgets));
        self.revision = self.revision.saturating_add(1);
        self.record_delta(touched, &repairs);
        repairs
    }

    fn apply_raw_ops(&mut self, ops: &[NodeOp]) -> TouchedOps {
        let mut touched = TouchedOps::default();
        for op in ops {
            match op {
                NodeOp::Upsert(node) => {
                    if !node.has_valid_geometry() {
                        continue;
                    }
                    let mut next = node.clone();
                    if let NodeKind::Comment(incoming_thread) = &next.kind {
                        next.parent = None;
                        if let Some(existing) = self.nodes.get(&next.id)
                            && let NodeKind::Comment(existing_thread) = &existing.kind
                        {
                            let merged = CommentThread::merge(existing_thread, incoming_thread);
                            if merged != *incoming_thread || node.parent.is_some() {
                                next.kind = NodeKind::Comment(merged);
                                touched.comment_merges.push(NodeOp::Upsert(next.clone()));
                            }
                        } else if node.parent.is_some() {
                            touched.comment_merges.push(NodeOp::Upsert(next.clone()));
                        }
                        touched.comments.push(next.id.clone());
                    } else {
                        if next.parent.is_some() {
                            touched.parents.push(next.id.clone());
                        }
                        match &next.kind {
                            NodeKind::Connector { .. } => touched.connectors.push(next.id.clone()),
                            NodeKind::Widget { .. } => touched.widgets.push(next.id.clone()),
                            _ => {}
                        }
                    }
                    touched.upserted.push(next.id.clone());
                    self.nodes.insert(next.id.clone(), next);
                }
                NodeOp::Remove(id) => {
                    if let Some(prev) = self.nodes.remove(id) {
                        touched.removed_bounds.insert(id.clone(), prev.bounds);
                    }
                }
            }
        }
        touched
    }

    fn record_delta(&mut self, mut touched: TouchedOps, repairs: &[NodeOp]) {
        for op in repairs {
            if let NodeOp::Upsert(node) = op {
                touched.upserted.push(node.id.clone());
            }
        }
        let removed: Vec<NodeId> = touched.removed_bounds.into_keys().collect();
        if self.delta_log.len() >= MAX_DELTA_LOG {
            self.delta_log.remove(0);
        }
        self.delta_log.push(BoardDelta {
            rev: self.revision,
            upserted: touched.upserted,
            removed,
        });
    }

    fn repair_all_parent_links(&mut self) -> Vec<NodeOp> {
        let to_detach: Vec<NodeId> = self
            .nodes
            .iter()
            .filter_map(|(id, node)| {
                let parent = node.parent.as_ref()?;
                (parent == id || !self.nodes.contains_key(parent)).then(|| id.clone())
            })
            .collect();
        let mut repairs = self.detach_parents(to_detach);
        let cyclic: Vec<NodeId> = self
            .nodes
            .iter()
            .filter(|(_, node)| node.parent.is_some())
            .map(|(id, _)| id.clone())
            .collect();
        for id in cyclic {
            if self.check_parent_chain(&id).is_err()
                && let Some(node) = self.nodes.get_mut(&id)
            {
                node.parent = None;
                repairs.push(NodeOp::Upsert(node.clone()));
            }
        }
        repairs
    }

    fn repair_touched_parent_links(&mut self, touched: &TouchedOps) -> Vec<NodeOp> {
        let to_detach: Vec<NodeId> = if touched.removed_bounds.is_empty() {
            touched
                .parents
                .iter()
                .filter(|id| {
                    self.nodes.get(*id).is_some_and(|node| {
                        node.parent
                            .as_ref()
                            .is_some_and(|p| p == *id || !self.nodes.contains_key(p))
                    })
                })
                .cloned()
                .collect()
        } else {
            self.nodes
                .iter()
                .filter_map(|(id, node)| {
                    let parent = node.parent.as_ref()?;
                    (parent == id
                        || touched.removed_bounds.contains_key(parent)
                        || !self.nodes.contains_key(parent))
                    .then(|| id.clone())
                })
                .collect()
        };
        let mut repairs = self.detach_parents(to_detach);
        for start in &touched.parents {
            if let Some(min_cycle_id) = self.find_min_cycle_member(start)
                && let Some(node) = self.nodes.get_mut(&min_cycle_id)
            {
                node.parent = None;
                repairs.push(NodeOp::Upsert(node.clone()));
            }
        }
        repairs
    }

    fn detach_parents(&mut self, ids: Vec<NodeId>) -> Vec<NodeOp> {
        let mut repairs = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(node) = self.nodes.get_mut(&id)
                && node.parent.is_some()
            {
                node.parent = None;
                repairs.push(NodeOp::Upsert(node.clone()));
            }
        }
        repairs
    }

    fn find_min_cycle_member(&self, start: &NodeId) -> Option<NodeId> {
        let mut chain: Vec<&NodeId> = Vec::new();
        let mut cur = start;
        while let Some(parent) = self.nodes.get(cur).and_then(|n| n.parent.as_ref()) {
            if let Some(pos) = chain.iter().position(|seen| *seen == cur) {
                return chain.get(pos..)?.iter().copied().min().cloned();
            }
            chain.push(cur);
            cur = parent;
        }
        None
    }

    fn repair_all_connector_links(
        &mut self,
        removed_bounds: &BTreeMap<NodeId, Rect>,
    ) -> Vec<NodeOp> {
        let targets: Vec<NodeId> = self
            .nodes
            .iter()
            .filter_map(|(id, node)| {
                let NodeKind::Connector { start, end, .. } = &node.kind else {
                    return None;
                };
                (endpoint_needs_detach(id, start, &self.nodes)
                    || endpoint_needs_detach(id, end, &self.nodes))
                .then(|| id.clone())
            })
            .collect();
        self.detach_connectors(targets, removed_bounds)
    }

    fn repair_touched_connector_links(&mut self, touched: &TouchedOps) -> Vec<NodeOp> {
        if !touched.removed_bounds.is_empty() {
            return self.repair_all_connector_links(&touched.removed_bounds);
        }
        let targets: Vec<NodeId> = touched
            .connectors
            .iter()
            .filter(|id| {
                self.nodes.get(*id).is_some_and(|node| {
                    matches!(
                        &node.kind,
                        NodeKind::Connector { start, end, .. }
                            if endpoint_needs_detach(id, start, &self.nodes)
                                || endpoint_needs_detach(id, end, &self.nodes)
                    )
                })
            })
            .cloned()
            .collect();
        self.detach_connectors(targets, &touched.removed_bounds)
    }

    fn detach_connectors(
        &mut self,
        targets: Vec<NodeId>,
        removed_bounds: &BTreeMap<NodeId, Rect>,
    ) -> Vec<NodeOp> {
        let mut repairs = Vec::with_capacity(targets.len());
        for id in targets {
            let needs_s = self.nodes.get(&id).is_some_and(|n| {
                matches!(&n.kind, NodeKind::Connector { start, .. } if endpoint_needs_detach(&id, start, &self.nodes))
            });
            let needs_e = self.nodes.get(&id).is_some_and(|n| {
                matches!(&n.kind, NodeKind::Connector { end, .. } if endpoint_needs_detach(&id, end, &self.nodes))
            });
            if let Some(node) = self.nodes.get_mut(&id) {
                let fallback = node.bounds;
                if let NodeKind::Connector { start, end, .. } = &mut node.kind {
                    if needs_s {
                        detach_endpoint(start, removed_bounds, fallback);
                    }
                    if needs_e {
                        detach_endpoint(end, removed_bounds, fallback);
                    }
                    if needs_s || needs_e {
                        repairs.push(NodeOp::Upsert(node.clone()));
                    }
                }
            }
        }
        repairs
    }

    fn repair_all_comment_anchors(
        &mut self,
        removed_bounds: &BTreeMap<NodeId, Rect>,
    ) -> Vec<NodeOp> {
        let targets: Vec<NodeId> = self
            .nodes
            .iter()
            .filter_map(|(id, node)| {
                let NodeKind::Comment(thread) = &node.kind else {
                    return None;
                };
                comment_anchor_needs_detach(id, &thread.anchor, &self.nodes).then(|| id.clone())
            })
            .collect();
        self.detach_comment_anchors(targets, removed_bounds)
    }

    fn repair_touched_comment_anchors(&mut self, touched: &TouchedOps) -> Vec<NodeOp> {
        if !touched.removed_bounds.is_empty() {
            return self.repair_all_comment_anchors(&touched.removed_bounds);
        }
        let targets: Vec<NodeId> = touched
            .comments
            .iter()
            .filter(|id| {
                self.nodes.get(*id).is_some_and(|node| {
                    matches!(
                        &node.kind,
                        NodeKind::Comment(thread)
                            if comment_anchor_needs_detach(id, &thread.anchor, &self.nodes)
                    )
                })
            })
            .cloned()
            .collect();
        self.detach_comment_anchors(targets, &touched.removed_bounds)
    }

    fn detach_comment_anchors(
        &mut self,
        targets: Vec<NodeId>,
        removed_bounds: &BTreeMap<NodeId, Rect>,
    ) -> Vec<NodeOp> {
        let mut repairs = Vec::with_capacity(targets.len());
        for id in targets {
            let needs_detach = self.nodes.get(&id).is_some_and(|n| {
                matches!(
                    &n.kind,
                    NodeKind::Comment(thread)
                        if comment_anchor_needs_detach(&id, &thread.anchor, &self.nodes)
                )
            });
            if !needs_detach {
                continue;
            }
            if let Some(node) = self.nodes.get_mut(&id) {
                let fallback = node.bounds;
                if let NodeKind::Comment(thread) = &mut node.kind
                    && let CommentAnchor::Node { node_id, offset } = &thread.anchor
                {
                    let rect = removed_bounds.get(node_id).copied().unwrap_or(fallback);
                    let pos = compute_detached_pos(rect, *offset);
                    thread.anchor = CommentAnchor::World { pos };
                    thread.anchor_rev = thread.anchor_rev.saturating_add(1);
                    node.bounds = Rect::new(pos.x, pos.y, 0.0, 0.0);
                    repairs.push(NodeOp::Upsert(node.clone()));
                }
            }
        }
        repairs
    }

    fn repair_all_widget_snapshots(&mut self) -> Vec<NodeOp> {
        let mut repairs = Vec::new();
        for node in self.nodes.values_mut() {
            if sanitize_widget_snapshot(node) {
                repairs.push(NodeOp::Upsert(node.clone()));
            }
        }
        repairs
    }

    fn repair_widget_snapshots_for(&mut self, widget_ids: &[NodeId]) -> Vec<NodeOp> {
        let mut repairs = Vec::new();
        for id in widget_ids {
            if let Some(node) = self.nodes.get_mut(id)
                && sanitize_widget_snapshot(node)
            {
                repairs.push(NodeOp::Upsert(node.clone()));
            }
        }
        repairs
    }
}

fn sanitize_widget_snapshot(node: &mut Node) -> bool {
    if let NodeKind::Widget {
        snapshot_data_url, ..
    } = &mut node.kind
        && snapshot_data_url
            .as_deref()
            .is_some_and(|url| !canvas_schema::is_safe_widget_snapshot_url(url))
    {
        *snapshot_data_url = None;
        return true;
    }
    false
}

fn comment_anchor_needs_detach(
    comment_id: &NodeId,
    anchor: &CommentAnchor,
    nodes: &BTreeMap<NodeId, Node>,
) -> bool {
    let CommentAnchor::Node { node_id, .. } = anchor else {
        return false;
    };
    node_id == comment_id || nodes.get(node_id).is_none_or(Node::is_comment)
}

fn endpoint_needs_detach(
    connector_id: &NodeId,
    endpoint: &ConnectorEndpoint,
    nodes: &BTreeMap<NodeId, Node>,
) -> bool {
    let ConnectorEndpoint::Bound { node_id, .. } = endpoint else {
        return false;
    };
    node_id == connector_id || !nodes.contains_key(node_id)
}

#[cfg(kani)]
pub(crate) fn parent_chain_reaches_cycle_or_dangling(
    parents: &[Option<usize>],
    start: usize,
) -> bool {
    let len = parents.len();
    let mut cur = start;
    for _ in 0..len {
        let Some(&next_opt) = parents.get(cur) else {
            return true;
        };
        let Some(next) = next_opt else {
            return false;
        };
        if next >= len {
            return true;
        }
        cur = next;
    }
    true
}

#[cfg(kani)]
pub(crate) fn repair_parent_indices(parents: &mut [Option<usize>]) -> bool {
    let len = parents.len();
    let mut changed = false;
    for i in 0..len {
        if let Some(slot) = parents.get_mut(i)
            && let Some(p) = *slot
            && (p == i || p >= len)
        {
            *slot = None;
            changed = true;
        }
    }
    for i in 0..len {
        if parent_chain_reaches_cycle_or_dangling(parents, i)
            && let Some(slot) = parents.get_mut(i)
        {
            *slot = None;
            changed = true;
        }
    }
    changed
}

pub(crate) fn compute_detached_pos(rect: Rect, anchor: Vec2) -> Vec2 {
    let ax = if anchor.x.is_finite() {
        anchor.x.clamp(0.0, 1.0)
    } else {
        0.5
    };
    let ay = if anchor.y.is_finite() {
        anchor.y.clamp(0.0, 1.0)
    } else {
        0.5
    };
    let x = rect.x + rect.width * ax;
    let y = rect.y + rect.height * ay;
    let safe_x = if x.is_finite() {
        x
    } else if rect.x.is_finite() {
        rect.x
    } else {
        0.0
    };
    let safe_y = if y.is_finite() {
        y
    } else if rect.y.is_finite() {
        rect.y
    } else {
        0.0
    };
    Vec2::new(safe_x, safe_y)
}

fn detach_endpoint(
    endpoint: &mut ConnectorEndpoint,
    removed_bounds: &BTreeMap<NodeId, Rect>,
    fallback_bounds: Rect,
) {
    let ConnectorEndpoint::Bound {
        node_id, anchor, ..
    } = endpoint
    else {
        return;
    };
    let rect = removed_bounds
        .get(node_id)
        .copied()
        .unwrap_or(fallback_bounds);
    *endpoint = ConnectorEndpoint::Free {
        pos: compute_detached_pos(rect, *anchor),
    };
}
