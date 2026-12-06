#![allow(unexpected_cfgs, reason = "Kani verifier sets cfg(kani)")]
//! Sans-IO board state, authoritative LWW sync state machines, forward-op undo stack,
//! `TextCrdt` boundary, and Deterministic Simulation Testing (DST) chaos fuzzer.

mod client;
mod crdt;
#[cfg(test)]
mod dst;
#[cfg(test)]
mod formal_invariant_tests;
#[cfg(kani)]
mod kani_proofs;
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
        let ids: Vec<NodeId> = self.nodes.keys().cloned().collect();
        let len = ids.len();
        let mut parents: Vec<Option<usize>> = ids
            .iter()
            .map(|id| {
                self.nodes
                    .get(id)
                    .and_then(|n| n.parent.as_ref())
                    .map(|p| ids.binary_search(p).unwrap_or(len))
            })
            .collect();
        repair_parent_indices(&mut parents);
        let mut repairs = Vec::new();
        for (id, new_parent) in ids.iter().zip(parents) {
            if new_parent.is_none()
                && let Some(node) = self.nodes.get_mut(id)
                && node.parent.is_some()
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

pub(crate) fn repair_parent_indices(parents: &mut [Option<usize>]) -> bool {
    let len = parents.len();
    let mut changed = false;
    // Pass 1: detach direct dangling/self parents so valid nested children preserve their parent.
    for i in 0..len {
        if let Some(slot) = parents.get_mut(i)
            && let Some(p) = *slot
            && (p == i || p >= len)
        {
            *slot = None;
            changed = true;
        }
    }
    // Pass 2: deterministically break any remaining parent cycles in canonical index order.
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
    *endpoint = ConnectorEndpoint::Free {
        pos: compute_detached_pos(rect, *anchor),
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
