//! Sans-IO board state, LWW sync primitives, forward-op undo stack, and `TextCrdt` boundary.

mod crdt;
mod undo;

use canvas_schema::{AtomicPatch, BoardId, Node, NodeId, NodeOp};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub use crdt::{PlainTextCrdt, TextCrdt, Utf16Splice};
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

    /// Apply a pre-validated `AtomicPatch` atomically.
    pub fn apply_patch(&mut self, patch: &AtomicPatch) {
        for op in &patch.ops {
            match op {
                NodeOp::Upsert(node) => {
                    self.nodes.insert(node.id.clone(), node.clone());
                }
                NodeOp::Remove(id) => {
                    self.nodes.remove(id);
                }
            }
        }
        self.revision = self.revision.saturating_add(1);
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

        doc.nodes
            .insert(NodeId("a".to_owned()), sample_card("a", Some("b")));
        doc.nodes
            .insert(NodeId("b".to_owned()), sample_card("b", Some("a")));
        assert!(matches!(
            doc.check_invariants(),
            Err(InvariantViolation::ParentCycle(_))
        ));
    }
}
