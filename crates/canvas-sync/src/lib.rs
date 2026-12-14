#![allow(unexpected_cfgs, reason = "Kani verifier sets cfg(kani)")]
//! Sans-IO board state, authoritative LWW sync state machines, forward-op undo stack,
//! `TextCrdt` boundary, and Deterministic Simulation Testing (DST) chaos fuzzer.

mod client;
mod crdt;
#[cfg(test)]
mod formal_invariant_tests;
#[cfg(kani)]
mod kani_proofs;
mod sanitize;
mod server;
mod snapshot_bin;
mod undo;

#[cfg(test)]
use canvas_math::{Rect, Vec2};
#[cfg(test)]
use canvas_schema::NodeOp;
use canvas_schema::{
    AtomicPatch, BoardId, CommentAnchor, ConnectorEndpoint, Node, NodeId, NodeKind,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub use canvas_schema::ClientKind;
pub use client::{PendingOp, PresencePayload, SyncClient};
pub use crdt::{LoroTextCrdt, PlainTextCrdt, TextCrdt, Utf16Splice};
#[cfg(kani)]
pub(crate) use sanitize::{
    compute_detached_pos, parent_chain_reaches_cycle_or_dangling, repair_parent_indices,
};
pub use server::{CommittedOp, PushOutcome, SyncServerState};
pub use snapshot_bin::{SNAPSHOT_BIN_MIME, decode_snapshot_bin, encode_snapshot_bin};
pub use undo::{UndoEntry, UndoStack};

pub(crate) const MAX_DELTA_LOG: usize = 32;

/// Compact per-revision mutation record for incremental spatial & tessellation cache sync.
#[derive(Debug, Clone, Default)]
pub struct BoardDelta {
    pub rev: u64,
    pub upserted: Vec<NodeId>,
    pub removed: Vec<NodeId>,
}

/// Canonical deterministic board document (`BTreeMap` guarantees deterministic iteration order).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BoardDoc {
    pub id: BoardId,
    pub revision: u64,
    pub nodes: BTreeMap<NodeId, Node>,
    #[serde(skip)]
    pub(crate) delta_log: Vec<BoardDelta>,
}

impl PartialEq for BoardDoc {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id && self.revision == other.revision && self.nodes == other.nodes
    }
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
    InvalidComment(NodeId),
    DanglingCommentAnchor {
        comment: NodeId,
        missing_target: NodeId,
    },
    SelfBoundComment(NodeId),
}

impl BoardDoc {
    #[must_use]
    pub const fn new(id: BoardId) -> Self {
        Self {
            id,
            revision: 0,
            nodes: BTreeMap::new(),
            delta_log: Vec::new(),
        }
    }

    /// Return the contiguous sequence of deltas advancing `from_rev` to `self.revision`, if retained.
    #[must_use]
    pub fn deltas_since(&self, from_rev: u64) -> Option<&[BoardDelta]> {
        if from_rev == self.revision {
            return Some(&[]);
        }
        if from_rev > self.revision || self.delta_log.is_empty() {
            return None;
        }
        let target_first = from_rev.saturating_add(1);
        let idx = self.delta_log.iter().position(|d| d.rev == target_first)?;
        let slice = self.delta_log.get(idx..)?;
        if slice.last().is_some_and(|d| d.rev == self.revision) {
            Some(slice)
        } else {
            None
        }
    }

    /// Discard retained deltas (e.g. after direct in-place node mutation outside `apply_ops_sanitized`).
    pub fn clear_delta_log(&mut self) {
        self.delta_log.clear();
    }

    /// Apply a pre-validated `AtomicPatch` atomically and sanitize any dangling/cyclic parents or connector bindings.
    pub fn apply_patch(&mut self, patch: &AtomicPatch) {
        self.apply_ops_sanitized(&patch.ops);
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
                NodeKind::Comment(_) if !node.has_valid_geometry() => {
                    return Err(InvariantViolation::InvalidComment(id.clone()));
                }
                _ => {}
            }
            self.check_parent_chain(id)?;
            self.check_connector_endpoints(id, node)?;
            self.check_comment_anchor(id, node)?;
        }
        Ok(())
    }

    fn check_comment_anchor(&self, id: &NodeId, node: &Node) -> Result<(), InvariantViolation> {
        let NodeKind::Comment(thread) = &node.kind else {
            return Ok(());
        };
        if let CommentAnchor::Node { node_id, .. } = &thread.anchor {
            if node_id == id {
                return Err(InvariantViolation::SelfBoundComment(id.clone()));
            }
            match self.nodes.get(node_id) {
                Some(target) if !target.is_comment() => {}
                _ => {
                    return Err(InvariantViolation::DanglingCommentAnchor {
                        comment: id.clone(),
                        missing_target: node_id.clone(),
                    });
                }
            }
        }
        Ok(())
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

    pub(crate) fn check_parent_chain(&self, start: &NodeId) -> Result<(), InvariantViolation> {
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

fn hash_bytes(hash: &mut u64, bytes: &[u8]) {
    for byte in bytes {
        *hash ^= u64::from(*byte);
        *hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    *hash ^= 0xff;
    *hash = hash.wrapping_mul(0x0100_0000_01b3);
}
