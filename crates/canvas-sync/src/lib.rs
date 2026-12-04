//! Sans-IO board state, authoritative LWW sync state machines, forward-op undo stack,
//! `TextCrdt` boundary, and Deterministic Simulation Testing (DST) chaos fuzzer.

mod client;
mod crdt;
#[cfg(test)]
mod dst;
mod server;
mod snapshot_bin;
mod undo;

use canvas_math::{Rect, Vec2};
use canvas_schema::{AtomicPatch, BoardId, ConnectorEndpoint, Node, NodeId, NodeKind, NodeOp};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub use canvas_schema::ClientKind;
pub use client::{PendingOp, PresencePayload, SyncClient};
pub use crdt::{LoroTextCrdt, PlainTextCrdt, TextCrdt, Utf16Splice};
pub use server::{CommittedOp, PushOutcome, SyncServerState};
pub use snapshot_bin::{SNAPSHOT_BIN_MIME, decode_snapshot_bin, encode_snapshot_bin};
pub use undo::{UndoEntry, UndoStack};

/// Canonical deterministic board document (`BTreeMap` guarantees deterministic iteration order).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BoardDoc {
    pub id: BoardId,
    pub revision: u64,
    pub nodes: BTreeMap<NodeId, Node>,
}

/// Violation reported by `BoardDoc::check_invariants`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InvariantViolation {
    NonFiniteNodeBounds(NodeId),
    NonFiniteRotation(NodeId),
    NonFiniteConnectorGeometry(NodeId),
    InvalidInkGeometry(NodeId),
    InvalidCardStyle(NodeId),
    InvalidMedia(NodeId),
    InvalidWidgetSnapshot(NodeId),
    DanglingParent {
        node: NodeId,
        missing_parent: NodeId,
    },
    ParentCycle(NodeId),
    DanglingConnectorEndpoint {
        connector: NodeId,
        missing_target: NodeId,
    },
    SelfBoundConnector(NodeId),
}

impl BoardDoc {
    #[must_use]
    pub const fn new(id: BoardId) -> Self {
        Self {
            id,
            revision: 0,
            nodes: BTreeMap::new(),
        }
    }

    /// Apply a pre-validated `AtomicPatch` atomically and sanitize any dangling/cyclic parents or connector bindings.
    pub fn apply_patch(&mut self, patch: &AtomicPatch) {
        self.apply_ops_sanitized(&patch.ops);
    }

    /// Apply raw node operations and deterministically repair dangling/cyclic parents and connector bindings.
    /// Returns any extra `NodeOp::Upsert` repairs applied to keep the graph invariant-clean.
    pub fn apply_ops_sanitized(&mut self, ops: &[NodeOp]) -> Vec<NodeOp> {
        let mut removed_bounds: BTreeMap<NodeId, Rect> = BTreeMap::new();
        for op in ops {
            match op {
                NodeOp::Upsert(node) => {
                    if node.has_valid_geometry() {
                        self.nodes.insert(node.id.clone(), node.clone());
                    }
                }
                NodeOp::Remove(id) => {
                    if let Some(prev) = self.nodes.remove(id) {
                        removed_bounds.insert(id.clone(), prev.bounds);
                    }
                }
            }
        }
        let mut repairs = self.repair_parent_links();
        repairs.extend(self.repair_connector_links(&removed_bounds));
        repairs.extend(self.repair_widget_snapshots());
        self.revision = self.revision.saturating_add(1);
        repairs
    }

    /// Deterministic 64-bit FNV-1a hash of the canonical board state (independent of revision).
    #[must_use]
    pub fn canonical_hash(&self) -> u64 {
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        hash_bytes(&mut hash, self.id.0.as_bytes());
        for (id, node) in &self.nodes {
            hash_bytes(&mut hash, id.0.as_bytes());
            if let Ok(encoded) = serde_json::to_vec(node) {
                hash_bytes(&mut hash, &encoded);
            }
        }
        hash
    }

    /// Verify all structural invariants across the board (run in tests and DST).
    ///
    /// # Errors
    /// Returns the first detected [`InvariantViolation`].
    pub fn check_invariants(&self) -> Result<(), InvariantViolation> {
        for (id, node) in &self.nodes {
            if !node.bounds.is_valid() {
                return Err(InvariantViolation::NonFiniteNodeBounds(id.clone()));
            }
            if !node.rotation_rad.is_finite() {
                return Err(InvariantViolation::NonFiniteRotation(id.clone()));
            }
            match &node.kind {
                NodeKind::Ink(_) if !node.has_valid_geometry() => {
                    return Err(InvariantViolation::InvalidInkGeometry(id.clone()));
                }
                NodeKind::Card { .. } if !node.has_valid_geometry() => {
                    return Err(InvariantViolation::InvalidCardStyle(id.clone()));
                }
                NodeKind::Connector { .. } if !node.has_valid_geometry() => {
                    return Err(InvariantViolation::NonFiniteConnectorGeometry(id.clone()));
                }
                NodeKind::Media { .. } if !node.has_valid_geometry() => {
                    return Err(InvariantViolation::InvalidMedia(id.clone()));
                }
                NodeKind::Widget {
                    snapshot_data_url: Some(url),
                    ..
                } if !canvas_schema::is_safe_widget_snapshot_url(url) => {
                    return Err(InvariantViolation::InvalidWidgetSnapshot(id.clone()));
                }
                _ => {}
            }
            self.check_parent_chain(id)?;
            self.check_connector_endpoints(id, node)?;
        }
        Ok(())
    }

    fn repair_parent_links(&mut self) -> Vec<NodeOp> {
        let present: BTreeSet<NodeId> = self.nodes.keys().cloned().collect();
        let ids: Vec<NodeId> = present.iter().cloned().collect();
        let mut repairs = Vec::new();
        // Pass 1: detach only direct dangling/self parents so valid nested children keep their parent
        // regardless of lexicographic ID order when an outer ancestor is removed.
        for id in &ids {
            if let Some(node) = self.nodes.get_mut(id)
                && let Some(parent) = &node.parent
                && (parent == id || !present.contains(parent))
            {
                node.parent = None;
                repairs.push(NodeOp::Upsert(node.clone()));
            }
        }
        // Pass 2: deterministically break any remaining parent cycles.
        for id in ids {
            if self.check_parent_chain(&id).is_err()
                && let Some(node) = self.nodes.get_mut(&id)
            {
                node.parent = None;
                repairs.push(NodeOp::Upsert(node.clone()));
            }
        }
        repairs
    }

    fn repair_connector_links(&mut self, removed_bounds: &BTreeMap<NodeId, Rect>) -> Vec<NodeOp> {
        let present: BTreeSet<NodeId> = self.nodes.keys().cloned().collect();
        let mut repairs = Vec::new();
        for (id, node) in &mut self.nodes {
            let fallback = node.bounds;
            let NodeKind::Connector { start, end, .. } = &mut node.kind else {
                continue;
            };
            let s_fixed = detach_if_invalid(id, start, &present, removed_bounds, fallback);
            let e_fixed = detach_if_invalid(id, end, &present, removed_bounds, fallback);
            if s_fixed || e_fixed {
                repairs.push(NodeOp::Upsert(node.clone()));
            }
        }
        repairs
    }

    fn repair_widget_snapshots(&mut self) -> Vec<NodeOp> {
        let mut repairs = Vec::new();
        for node in self.nodes.values_mut() {
            if let NodeKind::Widget {
                snapshot_data_url, ..
            } = &mut node.kind
                && snapshot_data_url
                    .as_deref()
                    .is_some_and(|url| !canvas_schema::is_safe_widget_snapshot_url(url))
            {
                *snapshot_data_url = None;
                repairs.push(NodeOp::Upsert(node.clone()));
            }
        }
        repairs
    }

    fn check_connector_endpoints(
        &self,
        id: &NodeId,
        node: &Node,
    ) -> Result<(), InvariantViolation> {
        let NodeKind::Connector { start, end, .. } = &node.kind else {
            return Ok(());
        };
        for ep in [start, end] {
            if let ConnectorEndpoint::Bound { node_id, .. } = ep {
                if node_id == id {
                    return Err(InvariantViolation::SelfBoundConnector(id.clone()));
                }
                if !self.nodes.contains_key(node_id) {
                    return Err(InvariantViolation::DanglingConnectorEndpoint {
                        connector: id.clone(),
                        missing_target: node_id.clone(),
                    });
                }
            }
        }
        Ok(())
    }

    fn check_parent_chain(&self, start: &NodeId) -> Result<(), InvariantViolation> {
        let mut visited = BTreeSet::new();
        let mut cur = start;
        while let Some(parent) = self.nodes.get(cur).and_then(|n| n.parent.as_ref()) {
            if !visited.insert(cur.clone()) {
                return Err(InvariantViolation::ParentCycle(start.clone()));
            }
            if !self.nodes.contains_key(parent) {
                return Err(InvariantViolation::DanglingParent {
                    node: cur.clone(),
                    missing_parent: parent.clone(),
                });
            }
            cur = parent;
        }
        Ok(())
    }
}

fn detach_if_invalid(
    connector_id: &NodeId,
    endpoint: &mut ConnectorEndpoint,
    present: &BTreeSet<NodeId>,
    removed_bounds: &BTreeMap<NodeId, Rect>,
    fallback_bounds: Rect,
) -> bool {
    let ConnectorEndpoint::Bound {
        node_id, anchor, ..
    } = endpoint
    else {
        return false;
    };
    if node_id != connector_id && present.contains(node_id) {
        return false;
    }
    let rect = removed_bounds
        .get(node_id)
        .copied()
        .unwrap_or(fallback_bounds);
    let ax = anchor.x.clamp(0.0, 1.0);
    let ay = anchor.y.clamp(0.0, 1.0);
    *endpoint = ConnectorEndpoint::Free {
        pos: Vec2::new(rect.x + rect.width * ax, rect.y + rect.height * ay),
    };
    true
}

fn hash_bytes(hash: &mut u64, bytes: &[u8]) {
    for byte in bytes {
        *hash ^= u64::from(*byte);
        *hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    *hash ^= 0xff;
    *hash = hash.wrapping_mul(0x0100_0000_01b3);
}
