#![allow(
    clippy::unwrap_used,
    clippy::indexing_slicing,
    reason = "integration test assertions"
)]

mod common;

use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BlobHash, BoardId, ConnectorEndpoint, InkPointDelta, InkStroke, MediaSource, Node, NodeId,
    NodeKind, NodeOp,
};
use canvas_sync::{BoardDoc, InvariantViolation};
use common::{make_card, make_connector};

fn sample_card(id: &str, parent: Option<&str>) -> Node {
    let mut node = make_card(id, parent.map(|p| NodeId(p.to_owned())), 0.0, 0.0, "a0");
    node.bounds = Rect::new(0.0, 0.0, 120.0, 80.0);
    node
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
    let conn = make_connector(
        "conn1",
        ConnectorEndpoint::bound_fixed(NodeId("c1".to_owned()), Vec2::new(1.0, 0.5)),
        ConnectorEndpoint::bound_fixed(NodeId("conn1".to_owned()), Vec2::new(0.0, 0.5)),
        "a1",
        None,
    );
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
    let NodeKind::Connector { start, end, .. } = &fixed.kind else {
        panic!("expected connector");
    };
    assert!(
        matches!(start, ConnectorEndpoint::Free { pos } if (pos.x - 120.0).abs() < 1e-6 && (pos.y - 40.0).abs() < 1e-6)
    );
    assert!(matches!(end, ConnectorEndpoint::Free { .. }));
}

#[test]
fn detects_invalid_ink_ocr_and_sanitizes_unsafe_widget_snapshot() {
    let mut doc = BoardDoc::new(BoardId("b4".to_owned()));
    let mut stroke = InkStroke::new(
        Vec2::ZERO,
        10,
        Oklch::new(0.2, 0.0, 0.0, 1.0),
        3.0,
        vec![InkPointDelta::new(0.0, 0.0, 0, 0.5, 0.0, 0.0)],
    );
    stroke.ocr_text = Some("hi".to_owned());
    stroke.ocr_confidence = Some(2.0);
    let bad_ink = Node::new(
        NodeId("ink1".to_owned()),
        Rect::new(0.0, 0.0, 40.0, 20.0),
        "a0",
        NodeKind::Ink(stroke),
    );
    doc.nodes.insert(bad_ink.id.clone(), bad_ink);
    assert!(matches!(
        doc.check_invariants(),
        Err(InvariantViolation::InvalidInkGeometry(_))
    ));

    doc.nodes.clear();
    let unsafe_widget = Node::new(
        NodeId("w1".to_owned()),
        Rect::new(0.0, 0.0, 200.0, 140.0),
        "a1",
        NodeKind::Widget {
            bundle_id: "ai.test".to_owned(),
            state_json: "{}".to_owned(),
            title: Some("Widget".to_owned()),
            html: None,
            snapshot_data_url: Some("data:text/html,<script>alert(1)</script>".to_owned()),
            summary: None,
            error_message: None,
        },
    );
    doc.nodes
        .insert(unsafe_widget.id.clone(), unsafe_widget.clone());
    assert!(matches!(
        doc.check_invariants(),
        Err(InvariantViolation::InvalidWidgetSnapshot(_))
    ));

    let mut sanitized_doc = BoardDoc::new(BoardId("b5".to_owned()));
    assert_eq!(
        sanitized_doc
            .apply_ops_sanitized(&[NodeOp::Upsert(unsafe_widget)])
            .len(),
        1
    );
    assert!(sanitized_doc.check_invariants().is_ok());
    assert!(matches!(
        &sanitized_doc
            .nodes
            .get(&NodeId("w1".to_owned()))
            .unwrap()
            .kind,
        NodeKind::Widget {
            snapshot_data_url: None,
            ..
        }
    ));
}

#[test]
fn detects_invalid_media_and_sanitizes_invalid_media_upserts() {
    let valid_hash = BlobHash("0123456789abcdef".repeat(4));
    let make_media = |blob: BlobHash, mime: &str, width: f64| {
        Node::new(
            NodeId("m1".to_owned()),
            Rect::new(10.0, 20.0, width, 120.0),
            "a0",
            NodeKind::media(
                MediaSource::Image {
                    blob,
                    mime: mime.to_owned(),
                },
                false,
            ),
        )
    };

    let mut doc = BoardDoc::new(BoardId("b-media".to_owned()));
    for invalid in [
        make_media(BlobHash("sha256:bad".to_owned()), "image/png", 100.0),
        make_media(valid_hash.clone(), "", 100.0),
        make_media(valid_hash.clone(), "image/png", 0.0),
    ] {
        doc.nodes.insert(NodeId("m1".to_owned()), invalid);
        assert!(matches!(
            doc.check_invariants(),
            Err(InvariantViolation::InvalidMedia(_))
        ));
    }

    let mut sanitized = BoardDoc::new(BoardId("b-media-2".to_owned()));
    let _ = sanitized.apply_ops_sanitized(&[
        NodeOp::Upsert(make_media(
            BlobHash("not-hex".to_owned()),
            "image/png",
            80.0,
        )),
        NodeOp::Upsert(make_media(valid_hash, "image/png", 80.0)),
    ]);
    assert!(
        sanitized
            .nodes
            .get(&NodeId("m1".to_owned()))
            .unwrap()
            .has_valid_geometry()
    );
    assert!(sanitized.check_invariants().is_ok());
}
