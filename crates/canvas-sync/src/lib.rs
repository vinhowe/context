//! Sans-IO board state, authoritative LWW sync state machines, forward-op undo stack,
//! `TextCrdt` boundary, and Deterministic Simulation Testing (DST) chaos fuzzer.

mod client;
mod crdt;
#[cfg(test)]
mod dst;
mod server;
mod undo;

use canvas_schema::{AtomicPatch, BoardId, Node, NodeId, NodeOp};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub use client::{PendingOp, SyncClient};
pub use crdt::{LoroTextCrdt, PlainTextCrdt, TextCrdt, Utf16Splice};
pub use server::{CommittedOp, PushOutcome, SyncServerState};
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
    DanglingParent {
        node: NodeId,
        missing_parent: NodeId,
    },
    ParentCycle(NodeId),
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

    /// Apply a pre-validated `AtomicPatch` atomically and sanitize any dangling/cyclic parents.
    pub fn apply_patch(&mut self, patch: &AtomicPatch) {
        self.apply_ops_sanitized(&patch.ops);
    }

    /// Apply raw node operations and deterministically detach any dangling or cyclic parent refs.
    /// Returns any extra `NodeOp::Upsert` repairs applied to keep the tree invariant-clean.
    pub fn apply_ops_sanitized(&mut self, ops: &[NodeOp]) -> Vec<NodeOp> {
        for op in ops {
            match op {
                NodeOp::Upsert(node) => {
                    if node.bounds.is_valid() && node.rotation_rad.is_finite() {
                        self.nodes.insert(node.id.clone(), node.clone());
                    }
                }
                NodeOp::Remove(id) => {
                    self.nodes.remove(id);
                }
            }
        }
        let repairs = self.repair_parent_links();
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
            self.check_parent_chain(id)?;
        }
        Ok(())
    }

    fn repair_parent_links(&mut self) -> Vec<NodeOp> {
        let ids: Vec<NodeId> = self.nodes.keys().cloned().collect();
        let mut repairs = Vec::new();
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

fn hash_bytes(hash: &mut u64, bytes: &[u8]) {
    for byte in bytes {
        *hash ^= u64::from(*byte);
        *hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    *hash ^= 0xff;
    *hash = hash.wrapping_mul(0x0100_0000_01b3);
}

#[cfg(test)]
mod tests {
    use super::*;
    use canvas_math::{Oklch, Rect};
    use canvas_schema::NodeKind;

    fn sample_card(id: &str, parent: Option<&str>) -> Node {
        Node {
            id: NodeId(id.to_owned()),
            parent: parent.map(|p| NodeId(p.to_owned())),
            bounds: Rect::new(0.0, 0.0, 120.0, 80.0),
            rotation_rad: 0.0,
            z_order: "a0".to_owned(),
            kind: NodeKind::Card {
                text_key: id.to_owned(),
                fill: Oklch::new(0.95, 0.01, 240.0, 1.0),
                style: canvas_schema::CardStyle::default(),
            },
            extra: BTreeMap::new(),
        }
    }

    #[test]
    fn detects_parent_cycles_and_dangling_parents() {
        let mut doc = BoardDoc::new(BoardId("b1".to_owned()));
        doc.nodes
            .insert(NodeId("a".to_owned()), sample_card("a", Some("missing")));
        assert!(matches!(
            doc.check_invariants(),
            Err(InvariantViolation::DanglingParent { .. })
        ));

        doc.nodes.clear();
        doc.nodes
            .insert(NodeId("a".to_owned()), sample_card("a", Some("b")));
        doc.nodes
            .insert(NodeId("b".to_owned()), sample_card("b", Some("a")));
        assert!(matches!(
            doc.check_invariants(),
            Err(InvariantViolation::ParentCycle(_))
        ));
    }

    #[test]
    fn apply_ops_sanitized_detaches_dangling_and_cyclic_parents() {
        let mut doc = BoardDoc::new(BoardId("b2".to_owned()));
        let repairs = doc.apply_ops_sanitized(&[
            NodeOp::Upsert(sample_card("a", Some("b"))),
            NodeOp::Upsert(sample_card("b", Some("a"))),
        ]);
        assert!(!repairs.is_empty());
        assert!(doc.check_invariants().is_ok());
    }
}
