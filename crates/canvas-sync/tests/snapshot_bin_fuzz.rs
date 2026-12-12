#![allow(
    clippy::unwrap_used,
    clippy::indexing_slicing,
    reason = "integration test assertions"
)]

mod common;

use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BlobHash, BoardId, ClientId, ConnectorEndpoint, InkPointDelta, InkStroke, MediaSource, Node,
    NodeId, NodeKind, OpId, SyncServerMsg,
};
use canvas_sync::{SyncClient, decode_snapshot_bin, encode_snapshot_bin};
use common::{SplitMix64, make_card, make_connector, make_section};
use std::collections::BTreeMap;

fn sample_ink_node() -> Node {
    let mut stroke = InkStroke::new(
        Vec2::new(12.5, 24.5),
        1_700_000_123_456,
        Oklch::new(0.22, 0.04, 210.0, 0.95),
        3.25,
        vec![
            InkPointDelta::new(0.0, 0.0, 0, 0.4, -0.1, 0.2),
            InkPointDelta::new(18.5, -4.25, 8, 0.78, 0.05, -0.15),
        ],
    );
    stroke.ocr_text = Some("E = mc^2".to_owned());
    stroke.ocr_confidence = Some(0.96);
    stroke.ocr_lang = Some("en-US".to_owned());
    stroke.ocr_updated_at_ms = Some(1_700_000_200_000);
    Node::new(
        NodeId("ink-1".to_owned()),
        Rect::new(12.5, 24.5, 90.0, 32.0),
        "a1",
        NodeKind::Ink(stroke),
    )
    .with_parent(NodeId("sec-1".to_owned()))
    .with_rotation(0.125)
    .with_extra(BTreeMap::from([(
        "custom_tag".to_owned(),
        serde_json::json!({"v": 2}),
    )]))
}

fn rich_board_snapshot() -> SyncServerMsg {
    let nodes = vec![
        make_section("sec-1", "Notes", Rect::new(0.0, 0.0, 800.0, 600.0), "a0"),
        sample_ink_node(),
        make_card(
            "card-1",
            Some(NodeId("sec-1".to_owned())),
            140.0,
            40.0,
            "a2",
        ),
        Node::new(
            NodeId("media-1".to_owned()),
            Rect::new(400.0, 40.0, 200.0, 150.0),
            "a3",
            NodeKind::media(
                MediaSource::PdfPage {
                    blob: BlobHash("0123456789abcdef".repeat(4)),
                    page_index: 3,
                },
                true,
            ),
        ),
        Node::new(
            NodeId("widget-1".to_owned()),
            Rect::new(400.0, 240.0, 320.0, 200.0),
            "a4",
            NodeKind::Widget {
                bundle_id: "ai.calc".to_owned(),
                state_json: r#"{"n":42}"#.to_owned(),
                title: Some("Calc".to_owned()),
                html: Some("<div>42</div>".to_owned()),
                snapshot_data_url: Some("data:image/png;base64,iVBORw0KGgo=".to_owned()),
                summary: Some("42".to_owned()),
                error_message: None,
            },
        ),
        make_connector(
            "conn-1",
            ConnectorEndpoint::bound_fixed(NodeId("card-1".to_owned()), Vec2::new(1.0, 0.5)),
            ConnectorEndpoint::bound_fixed(NodeId("media-1".to_owned()), Vec2::new(0.0, 0.5)),
            "a5",
            Some("ref"),
        ),
    ];
    SyncServerMsg::Snapshot {
        board_id: BoardId("brd-rich".to_owned()),
        server_seq: 42,
        nodes,
        acked_ops: vec![OpId {
            client: ClientId("web-1".to_owned()),
            seq: 9,
        }],
        text_snapshot_b64: Some("AQIDBA==".to_owned()),
    }
}

#[test]
fn canv1_preserves_all_node_kinds_ink_ocr_parent_and_extra_losslessly() {
    let snap = rich_board_snapshot();
    let encoded = encode_snapshot_bin(&snap).unwrap();
    assert_eq!(decode_snapshot_bin(&encoded).unwrap(), snap);
    assert!(
        encode_snapshot_bin(&SyncServerMsg::BoardMeta {
            title: "Title".to_owned()
        })
        .is_err()
    );
}

#[test]
fn canv1_rejects_truncated_headers_corrupt_lz4_and_corrupt_postcard() {
    let valid = encode_snapshot_bin(&rich_board_snapshot()).unwrap();
    for len in 0..9 {
        assert!(
            decode_snapshot_bin(&valid[..len]).is_err(),
            "expected error for truncated prefix len={len}"
        );
    }
    assert!(decode_snapshot_bin(b"CANV\x01\x00\x00\x00\x00").is_err());

    let mut bad_lz4 = Vec::from(&b"CANV\x01"[..]);
    bad_lz4.extend_from_slice(&64_u32.to_le_bytes());
    bad_lz4.extend_from_slice(&[0xff, 0xff, 0xff, 0xff, 0x01, 0x02]);
    assert!(decode_snapshot_bin(&bad_lz4).is_err());

    let mut bad_postcard = Vec::from(&b"CANV\x01"[..]);
    bad_postcard.extend_from_slice(&lz4_flex::block::compress_prepend_size(&[0xff_u8; 32]));
    assert!(decode_snapshot_bin(&bad_postcard).is_err());
}

#[test]
fn canv1_deterministic_mutation_fuzzer_never_panics_and_preserves_invariants() {
    let base = encode_snapshot_bin(&rich_board_snapshot()).unwrap();
    let mut rng = SplitMix64::new(0x1234_5678_9abc_def0);

    for iter in 0..512_u32 {
        let mut buf = base.clone();
        match iter % 4 {
            0 => {
                for _ in 0..=rng.range(4) {
                    let idx = rng.range(buf.len());
                    buf[idx] ^= 1_u8 << (rng.next_u64() % 8);
                }
            }
            1 => buf.truncate(rng.range(buf.len())),
            2 => {
                let adv_len = match iter % 3 {
                    0 => 128 * 1024 * 1024 + 1,
                    1 => 0,
                    _ => u32::try_from(rng.next_u64() & 0xffff).unwrap_or(1024),
                };
                if buf.len() >= 9 {
                    buf[5..9].copy_from_slice(&adv_len.to_le_bytes());
                }
            }
            _ => {
                buf.truncate(5);
                for _ in 0..rng.range(64) {
                    buf.push(u8::try_from(rng.next_u64() & 0xff).unwrap_or(0));
                }
            }
        }

        if let Ok(decoded) = decode_snapshot_bin(&buf) {
            let mut client = SyncClient::new(
                BoardId("brd-fuzz".to_owned()),
                ClientId("fuzz".to_owned()),
                "Fuzz".to_owned(),
                false,
            );
            let _ = client.receive_server_msg(decoded);
            assert!(client.server_doc.check_invariants().is_ok());
            assert!(client.view_doc.check_invariants().is_ok());
        }
    }
}
