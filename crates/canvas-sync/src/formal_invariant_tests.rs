//! Always-on exhaustive proofs for `BoardDoc::apply_ops_sanitized`, `repair_parent_links`,
//! connector detachment overflow resilience, and `CANV1` binary snapshot codec panic-freedom
//! (paired with `#[cfg(kani)]` harnesses in `crates/canvas-sync/src/kani_proofs.rs`).

use super::*;
use canvas_math::Oklch;
use canvas_schema::{
    CardStyle, ClientId, ConnectorCap, InkPointDelta, InkStroke, OpId, SyncServerMsg,
};

fn make_card(id: &str, parent: Option<&str>, bounds: Rect) -> Node {
    let node = Node::new(
        NodeId(id.to_owned()),
        bounds,
        format!("z-{id}"),
        NodeKind::Card {
            text_key: id.to_owned(),
            fill: Oklch::new(0.9, 0.0, 0.0, 1.0),
            style: CardStyle::card(),
        },
    );
    if let Some(p) = parent {
        node.with_parent(NodeId(p.to_owned()))
    } else {
        node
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
                    let ops: Vec<NodeOp> = ids
                        .iter()
                        .zip([p0, p1, p2, p3])
                        .map(|(id, p)| NodeOp::Upsert(make_card(id, p, rect)))
                        .collect();
                    let mut doc = BoardDoc::new(BoardId("exhaustive".to_owned()));
                    if !doc.apply_ops_sanitized(&ops).is_empty() {
                        repaired_graphs += 1;
                    }
                    assert_eq!(doc.check_invariants(), Ok(()));

                    let snapshot_after_first = doc.nodes.clone();
                    assert!(doc.apply_ops_sanitized(&[]).is_empty());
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
    let target = make_card("t1", None, Rect::new(1e308, 1e308, 1e308, 1e308));
    let conn = Node::new(
        NodeId("c1".to_owned()),
        Rect::new(0.0, 0.0, 80.0, 40.0),
        "z-c1",
        NodeKind::Connector {
            start: ConnectorEndpoint::bound_fixed(NodeId("t1".to_owned()), Vec2::new(1.0, 1.0)),
            end: ConnectorEndpoint::bound_auto(NodeId("c1".to_owned())),
            color: Oklch::new(0.5, 0.0, 0.0, 1.0),
            width: 2.0,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            label: None,
            routing: canvas_schema::ConnectorRouting::default(),
        },
    )
    .with_parent(NodeId("missing-parent".to_owned()));
    let widget = Node::new(
        NodeId("w1".to_owned()),
        Rect::new(10.0, 10.0, 200.0, 150.0),
        "z-w1",
        NodeKind::Widget {
            bundle_id: "b".to_owned(),
            state_json: "{}".to_owned(),
            title: None,
            html: None,
            snapshot_data_url: Some("data:image/svg+xml,<svg one onload=alert(1)>".to_owned()),
            summary: None,
            error_message: None,
        },
    );
    let _ = doc.apply_ops_sanitized(&[
        NodeOp::Upsert(target),
        NodeOp::Upsert(conn),
        NodeOp::Upsert(widget),
    ]);
    assert_eq!(doc.check_invariants(), Ok(()));

    let _ = doc.apply_ops_sanitized(&[NodeOp::Remove(NodeId("t1".to_owned()))]);
    assert_eq!(doc.check_invariants(), Ok(()));
}

#[test]
fn canv1_binary_snapshot_exact_roundtrip_and_corrupt_byte_panic_freedom() {
    let mut stroke = InkStroke::new(
        Vec2::new(5.0, -5.0),
        12345,
        Oklch::new(0.6, 0.15, 200.0, 1.0),
        3.0,
        vec![InkPointDelta::new(1.5, -0.5, 8, 0.7, 0.0, 0.0)],
    );
    stroke.ocr_text = Some("hi".to_owned());
    stroke.ocr_confidence = Some(0.9);
    stroke.ocr_lang = Some("en".to_owned());
    stroke.ocr_updated_at_ms = Some(12350);
    let ink = Node::new(
        NodeId("ink-1".to_owned()),
        Rect::new(5.0, -5.0, 120.0, 40.0),
        "a0",
        NodeKind::Ink(stroke),
    )
    .with_rotation(0.1);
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
