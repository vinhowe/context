use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BlobHash, BoardId, CardStyle, ConnectorCap, ConnectorEndpoint, InkPointDelta, InkStroke,
    MediaSource, Node, NodeId, NodeKind, NodeOp,
};
use canvas_sync::{BoardDoc, InvariantViolation};
use std::collections::BTreeMap;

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
            style: CardStyle::default(),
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
            start: ConnectorEndpoint::bound_fixed(NodeId("c1".to_owned()), Vec2::new(1.0, 0.5)),
            end: ConnectorEndpoint::bound_fixed(NodeId("conn1".to_owned()), Vec2::new(0.0, 0.5)),
            color: Oklch::new(0.54, 0.0, 0.0, 1.0),
            width: 2.5,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            routing: canvas_schema::ConnectorRouting::Elbow,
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
