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
pub use client::{PendingOp, SyncClient};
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
    let ConnectorEndpoint::Bound { node_id, anchor } = endpoint else {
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

    #[test]
    fn detects_and_repairs_dangling_and_self_bound_connectors() {
        let mut doc = BoardDoc::new(BoardId("b3".to_owned()));
        let card = sample_card("c1", None);
        let conn = Node {
            id: NodeId("conn1".to_owned()),
            parent: None,
            bounds: Rect::new(0.0, 0.0, 120.0, 80.0),
            rotation_rad: 0.0,
            z_order: "a1".to_owned(),
            kind: NodeKind::Connector {
                start: ConnectorEndpoint::Bound {
                    node_id: NodeId("c1".to_owned()),
                    anchor: Vec2::new(1.0, 0.5),
                },
                end: ConnectorEndpoint::Bound {
                    node_id: NodeId("conn1".to_owned()),
                    anchor: Vec2::new(0.0, 0.5),
                },
                color: Oklch::new(0.54, 0.0, 0.0, 1.0),
                width: 2.5,
                start_cap: canvas_schema::ConnectorCap::None,
                end_cap: canvas_schema::ConnectorCap::Arrow,
                label: None,
            },
            extra: BTreeMap::new(),
        };
        doc.nodes.insert(card.id.clone(), card);
        doc.nodes.insert(conn.id.clone(), conn);
        assert!(matches!(
            doc.check_invariants(),
            Err(InvariantViolation::SelfBoundConnector(_))
        ));

        let repairs = doc.apply_ops_sanitized(&[NodeOp::Remove(NodeId("c1".to_owned()))]);
        assert!(!repairs.is_empty());
        assert!(doc.check_invariants().is_ok());
        let fixed = doc.nodes.get(&NodeId("conn1".to_owned())).unwrap();
        if let NodeKind::Connector { start, end, .. } = &fixed.kind {
            assert!(
                matches!(start, ConnectorEndpoint::Free { pos } if (pos.x - 120.0).abs() < 1e-6 && (pos.y - 40.0).abs() < 1e-6)
            );
            assert!(matches!(end, ConnectorEndpoint::Free { .. }));
        } else {
            panic!("expected connector");
        }
    }

    #[test]
    fn detects_invalid_ink_ocr_and_sanitizes_unsafe_widget_snapshot() {
        use canvas_schema::{InkPointDelta, InkStroke};

        let mut doc = BoardDoc::new(BoardId("b4".to_owned()));
        let bad_ink = Node {
            id: NodeId("ink1".to_owned()),
            parent: None,
            bounds: Rect::new(0.0, 0.0, 40.0, 20.0),
            rotation_rad: 0.0,
            z_order: "a0".to_owned(),
            kind: NodeKind::Ink(InkStroke {
                origin: Vec2::ZERO,
                created_at_ms: 10,
                color: Oklch::new(0.2, 0.0, 0.0, 1.0),
                base_width: 3.0,
                points: vec![InkPointDelta {
                    dx: 0.0,
                    dy: 0.0,
                    dt_ms: 0,
                    pressure: 0.5,
                    tilt_x: 0.0,
                    tilt_y: 0.0,
                }],
                ocr_text: Some("hi".to_owned()),
                ocr_confidence: Some(2.0),
                ocr_lang: None,
                ocr_updated_at_ms: None,
            }),
            extra: BTreeMap::new(),
        };
        doc.nodes.insert(bad_ink.id.clone(), bad_ink);
        assert!(matches!(
            doc.check_invariants(),
            Err(InvariantViolation::InvalidInkGeometry(_))
        ));

        doc.nodes.clear();
        let unsafe_widget = Node {
            id: NodeId("w1".to_owned()),
            parent: None,
            bounds: Rect::new(0.0, 0.0, 200.0, 140.0),
            rotation_rad: 0.0,
            z_order: "a1".to_owned(),
            kind: NodeKind::Widget {
                bundle_id: "ai.test".to_owned(),
                state_json: "{}".to_owned(),
                title: Some("Widget".to_owned()),
                html: None,
                snapshot_data_url: Some("data:text/html,<script>alert(1)</script>".to_owned()),
                summary: None,
                error_message: None,
            },
            extra: BTreeMap::new(),
        };
        doc.nodes
            .insert(unsafe_widget.id.clone(), unsafe_widget.clone());
        assert!(matches!(
            doc.check_invariants(),
            Err(InvariantViolation::InvalidWidgetSnapshot(_))
        ));

        let mut sanitized_doc = BoardDoc::new(BoardId("b5".to_owned()));
        let repairs = sanitized_doc.apply_ops_sanitized(&[NodeOp::Upsert(unsafe_widget)]);
        assert_eq!(repairs.len(), 1);
        assert!(sanitized_doc.check_invariants().is_ok());
        let stored = sanitized_doc.nodes.get(&NodeId("w1".to_owned())).unwrap();
        assert!(matches!(
            &stored.kind,
            NodeKind::Widget {
                snapshot_data_url: None,
                ..
            }
        ));
    }

    #[test]
    fn detects_invalid_media_and_sanitizes_invalid_media_upserts() {
        use canvas_schema::{BlobHash, MediaSource};

        let valid_hash = BlobHash("0123456789abcdef".repeat(4));
        let make_media = |blob: BlobHash, mime: &str, width: f64| Node {
            id: NodeId("m1".to_owned()),
            parent: None,
            bounds: Rect::new(10.0, 20.0, width, 120.0),
            rotation_rad: 0.0,
            z_order: "a0".to_owned(),
            kind: NodeKind::Media {
                source: MediaSource::Image {
                    blob,
                    mime: mime.to_owned(),
                },
                is_locked: false,
            },
            extra: BTreeMap::new(),
        };

        let mut doc = BoardDoc::new(BoardId("b-media".to_owned()));
        doc.nodes.insert(
            NodeId("m1".to_owned()),
            make_media(BlobHash("sha256:bad".to_owned()), "image/png", 100.0),
        );
        assert!(matches!(
            doc.check_invariants(),
            Err(InvariantViolation::InvalidMedia(_))
        ));

        doc.nodes.insert(
            NodeId("m1".to_owned()),
            make_media(valid_hash.clone(), "", 100.0),
        );
        assert!(matches!(
            doc.check_invariants(),
            Err(InvariantViolation::InvalidMedia(_))
        ));

        doc.nodes.insert(
            NodeId("m1".to_owned()),
            make_media(valid_hash.clone(), "image/png", 0.0),
        );
        assert!(matches!(
            doc.check_invariants(),
            Err(InvariantViolation::InvalidMedia(_))
        ));

        let mut sanitized = BoardDoc::new(BoardId("b-media-2".to_owned()));
        let _ = sanitized.apply_ops_sanitized(&[
            NodeOp::Upsert(make_media(
                BlobHash("not-hex".to_owned()),
                "image/png",
                80.0,
            )),
            NodeOp::Upsert(make_media(valid_hash, "image/png", 80.0)),
        ]);
        let stored = sanitized.nodes.get(&NodeId("m1".to_owned())).unwrap();
        assert!(stored.has_valid_geometry());
        assert!(sanitized.check_invariants().is_ok());
    }
}
