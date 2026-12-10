//! Always-on exhaustive proofs for `BoardDoc::apply_ops_sanitized`, `repair_parent_links`,
//! connector detachment overflow resilience, and `CANV1` binary snapshot codec panic-freedom
//! (paired with `#[cfg(kani)]` harnesses in `crates/canvas-sync/src/kani_proofs.rs`).

use super::*;
use canvas_math::Oklch;
use canvas_schema::{
    CardStyle, ClientId, ConnectorCap, InkPointDelta, InkStroke, OpId, SyncServerMsg,
};

fn make_card(id: &str, parent: Option<&str>, bounds: Rect) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: parent.map(|p| NodeId(p.to_owned())),
        bounds,
        rotation_rad: 0.0,
        z_order: format!("z-{id}"),
        kind: NodeKind::Card {
            text_key: id.to_owned(),
            fill: Oklch::new(0.9, 0.0, 0.0, 1.0),
            style: CardStyle::card(),
        },
        extra: BTreeMap::new(),
    }
}

#[test]
fn exhaustive_all_625_four_node_parent_graphs_repair_cleanly_and_idempotently() {
    let ids = ["a", "b", "c", "d"];
    let choices: [Option<&str>; 5] = [None, Some("a"), Some("b"), Some("c"), Some("d")];
    let rect = Rect::new(0.0, 0.0, 100.0, 60.0);
    let mut repaired_graphs = 0usize;

    for p0 in choices {
        for p1 in choices {
            for p2 in choices {
                for p3 in choices {
                    let parents = [p0, p1, p2, p3];
                    let ops: Vec<NodeOp> = ids
                        .iter()
                        .zip(parents)
                        .map(|(id, p)| NodeOp::Upsert(make_card(id, p, rect)))
                        .collect();
                    let mut doc = BoardDoc::new(BoardId("exhaustive".to_owned()));
                    let first_repairs = doc.apply_ops_sanitized(&ops);
                    if !first_repairs.is_empty() {
                        repaired_graphs += 1;
                    }
                    assert_eq!(doc.check_invariants(), Ok(()));

                    // Strict idempotence: repair(repair(doc)) == repair(doc) with zero further repairs.
                    let snapshot_after_first = doc.nodes.clone();
                    let second_repairs = doc.apply_ops_sanitized(&[]);
                    assert!(second_repairs.is_empty());
                    assert_eq!(doc.nodes, snapshot_after_first);
                    assert_eq!(doc.check_invariants(), Ok(()));
                }
            }
        }
    }
    assert!(repaired_graphs > 400);
}

#[test]
fn apply_ops_sanitized_repairs_dangling_self_bound_overflow_and_unsafe_widget() {
    let mut doc = BoardDoc::new(BoardId("sanitized".to_owned()));
    let huge = Rect::new(1e308, 1e308, 1e308, 1e308);
    let target = make_card("t1", None, huge);
    let conn = Node {
        id: NodeId("c1".to_owned()),
        parent: Some(NodeId("missing-parent".to_owned())),
        bounds: Rect::new(0.0, 0.0, 80.0, 40.0),
        rotation_rad: 0.0,
        z_order: "z-c1".to_owned(),
        kind: NodeKind::Connector {
            start: ConnectorEndpoint::bound_fixed(NodeId("t1".to_owned()), Vec2::new(1.0, 1.0)),
            end: ConnectorEndpoint::bound_auto(NodeId("c1".to_owned())),
            color: Oklch::new(0.5, 0.0, 0.0, 1.0),
            width: 2.0,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            label: None,
            routing: canvas_schema::ConnectorRouting::default(),
        },
        extra: BTreeMap::new(),
    };
    let widget = Node {
        id: NodeId("w1".to_owned()),
        parent: None,
        bounds: Rect::new(10.0, 10.0, 200.0, 150.0),
        rotation_rad: 0.0,
        z_order: "z-w1".to_owned(),
        kind: NodeKind::Widget {
            bundle_id: "b".to_owned(),
            state_json: "{}".to_owned(),
            title: None,
            html: None,
            snapshot_data_url: Some("data:image/svg+xml,<svg one onload=alert(1)>".to_owned()),
            summary: None,
            error_message: None,
        },
        extra: BTreeMap::new(),
    };
    let _ = doc.apply_ops_sanitized(&[
        NodeOp::Upsert(target),
        NodeOp::Upsert(conn),
        NodeOp::Upsert(widget),
    ]);
    assert_eq!(doc.check_invariants(), Ok(()));

    // Remove `t1` (whose `huge` rect overflows `x + width * 1.0`): connector must stay finite!
    let _ = doc.apply_ops_sanitized(&[NodeOp::Remove(NodeId("t1".to_owned()))]);
    assert_eq!(doc.check_invariants(), Ok(()));
}

#[test]
fn canv1_binary_snapshot_exact_roundtrip_and_corrupt_byte_panic_freedom() {
    let ink = Node {
        id: NodeId("ink-1".to_owned()),
        parent: None,
        bounds: Rect::new(5.0, -5.0, 120.0, 40.0),
        rotation_rad: 0.1,
        z_order: "a0".to_owned(),
        kind: NodeKind::Ink(InkStroke {
            origin: Vec2::new(5.0, -5.0),
            created_at_ms: 12345,
            color: Oklch::new(0.6, 0.15, 200.0, 1.0),
            base_width: 3.0,
            points: vec![InkPointDelta {
                dx: 1.5,
                dy: -0.5,
                dt_ms: 8,
                pressure: 0.7,
                tilt_x: 0.0,
                tilt_y: 0.0,
            }],
            ocr_text: Some("hi".to_owned()),
            ocr_confidence: Some(0.9),
            ocr_lang: Some("en".to_owned()),
            ocr_updated_at_ms: Some(12350),
        }),
        extra: BTreeMap::new(),
    };
    let msg = SyncServerMsg::Snapshot {
        board_id: BoardId("b1".to_owned()),
        server_seq: 42,
        nodes: vec![ink, make_card("c1", None, Rect::new(0.0, 0.0, 100.0, 50.0))],
        acked_ops: vec![OpId {
            client: ClientId("p1".to_owned()),
            seq: 7,
        }],
        text_snapshot_b64: Some("AA==".to_owned()),
    };
    let encoded = encode_snapshot_bin(&msg).expect("encode CANV1");
    assert_eq!(decode_snapshot_bin(&encoded).expect("decode CANV1"), msg);

    for len in 0..encoded.len() {
        let _ = decode_snapshot_bin(&encoded[..len]);
    }
    for i in 0..encoded.len() {
        let mut mutated = encoded.clone();
        mutated[i] ^= 0xFF;
        let _ = decode_snapshot_bin(&mutated);
    }
    let mut bomb = b"CANV\x01".to_vec();
    bomb.extend_from_slice(&u32::MAX.to_le_bytes());
    bomb.extend_from_slice(&[0u8; 16]);
    assert!(decode_snapshot_bin(&bomb).is_err());
}
