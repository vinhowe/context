use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BlobHash, BoardId, CardStyle, ClientId, ConnectorCap, ConnectorEndpoint, InkPointDelta,
    InkStroke, MediaSource, Node, NodeId, NodeKind, OpId, SyncServerMsg,
};
use canvas_sync::{SyncClient, decode_snapshot_bin, encode_snapshot_bin};
use std::collections::BTreeMap;

fn sample_ink_node() -> Node {
    let mut ink_extra = BTreeMap::new();
    ink_extra.insert("custom_tag".to_owned(), serde_json::json!({"v": 2}));
    Node {
        id: NodeId("ink-1".to_owned()),
        parent: Some(NodeId("sec-1".to_owned())),
        bounds: Rect::new(12.5, 24.5, 90.0, 32.0),
        rotation_rad: 0.125,
        z_order: "a1".to_owned(),
        kind: NodeKind::Ink(InkStroke {
            origin: Vec2::new(12.5, 24.5),
            created_at_ms: 1_700_000_123_456,
            color: Oklch::new(0.22, 0.04, 210.0, 0.95),
            base_width: 3.25,
            points: vec![
                InkPointDelta {
                    dx: 0.0,
                    dy: 0.0,
                    dt_ms: 0,
                    pressure: 0.4,
                    tilt_x: -0.1,
                    tilt_y: 0.2,
                },
                InkPointDelta {
                    dx: 18.5,
                    dy: -4.25,
                    dt_ms: 8,
                    pressure: 0.78,
                    tilt_x: 0.05,
                    tilt_y: -0.15,
                },
            ],
            ocr_text: Some("E = mc^2".to_owned()),
            ocr_confidence: Some(0.96),
            ocr_lang: Some("en-US".to_owned()),
            ocr_updated_at_ms: Some(1_700_000_200_000),
        }),
        extra: ink_extra,
    }
}

fn sample_non_ink_nodes() -> Vec<Node> {
    vec![
        Node {
            id: NodeId("sec-1".to_owned()),
            parent: None,
            bounds: Rect::new(0.0, 0.0, 800.0, 600.0),
            rotation_rad: 0.0,
            z_order: "a0".to_owned(),
            kind: NodeKind::Section {
                title: "Notes".to_owned(),
                fill: Oklch::new(0.94, 0.01, 240.0, 0.3),
            },
            extra: BTreeMap::new(),
        },
        Node {
            id: NodeId("card-1".to_owned()),
            parent: Some(NodeId("sec-1".to_owned())),
            bounds: Rect::new(140.0, 40.0, 220.0, 120.0),
            rotation_rad: 0.0,
            z_order: "a2".to_owned(),
            kind: NodeKind::Card {
                text_key: "card-1".to_owned(),
                fill: Oklch::new(0.98, 0.0, 0.0, 1.0),
                style: CardStyle::default(),
            },
            extra: BTreeMap::new(),
        },
        Node {
            id: NodeId("media-1".to_owned()),
            parent: None,
            bounds: Rect::new(400.0, 40.0, 200.0, 150.0),
            rotation_rad: 0.0,
            z_order: "a3".to_owned(),
            kind: NodeKind::Media {
                source: MediaSource::PdfPage {
                    blob: BlobHash("0123456789abcdef".repeat(4)),
                    page_index: 3,
                },
                is_locked: true,
            },
            extra: BTreeMap::new(),
        },
        Node {
            id: NodeId("widget-1".to_owned()),
            parent: None,
            bounds: Rect::new(400.0, 240.0, 320.0, 200.0),
            rotation_rad: 0.0,
            z_order: "a4".to_owned(),
            kind: NodeKind::Widget {
                bundle_id: "ai.calc".to_owned(),
                state_json: r#"{"n":42}"#.to_owned(),
                title: Some("Calc".to_owned()),
                html: Some("<div>42</div>".to_owned()),
                snapshot_data_url: Some("data:image/png;base64,iVBORw0KGgo=".to_owned()),
                summary: Some("42".to_owned()),
                error_message: None,
            },
            extra: BTreeMap::new(),
        },
        Node {
            id: NodeId("conn-1".to_owned()),
            parent: None,
            bounds: Rect::new(140.0, 40.0, 260.0, 120.0),
            rotation_rad: 0.0,
            z_order: "a5".to_owned(),
            kind: NodeKind::Connector {
                start: ConnectorEndpoint::bound_fixed(
                    NodeId("card-1".to_owned()),
                    Vec2::new(1.0, 0.5),
                ),
                end: ConnectorEndpoint::bound_fixed(
                    NodeId("media-1".to_owned()),
                    Vec2::new(0.0, 0.5),
                ),
                color: Oklch::new(0.45, 0.0, 0.0, 1.0),
                width: 2.0,
                start_cap: ConnectorCap::None,
                end_cap: ConnectorCap::Arrow,
                routing: canvas_schema::ConnectorRouting::Elbow,
                label: Some("ref".to_owned()),
            },
            extra: BTreeMap::new(),
        },
    ]
}

fn rich_board_snapshot() -> SyncServerMsg {
    let mut nodes = sample_non_ink_nodes();
    nodes.insert(1, sample_ink_node());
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
    let decoded = decode_snapshot_bin(&encoded).unwrap();
    assert_eq!(decoded, snap);

    let non_snapshot = SyncServerMsg::BoardMeta {
        title: "Title".to_owned(),
    };
    assert!(encode_snapshot_bin(&non_snapshot).is_err());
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

    let compressed = lz4_flex::block::compress_prepend_size(&[0xff_u8; 32]);
    let mut bad_postcard = Vec::from(&b"CANV\x01"[..]);
    bad_postcard.extend_from_slice(&compressed);
    assert!(decode_snapshot_bin(&bad_postcard).is_err());
}

#[test]
fn canv1_deterministic_mutation_fuzzer_never_panics_and_preserves_invariants() {
    let base = encode_snapshot_bin(&rich_board_snapshot()).unwrap();
    let mut state: u64 = 0x1234_5678_9abc_def0;
    let mut next_u64 = || {
        state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    };

    for iter in 0..512_u32 {
        let mut buf = base.clone();
        match iter % 4 {
            0 => {
                let flips = 1 + usize::try_from(next_u64() % 4).unwrap_or(0);
                for _ in 0..flips {
                    let idx = usize::try_from(next_u64() % (buf.len() as u64)).unwrap_or(0);
                    buf[idx] ^= 1_u8 << (next_u64() % 8);
                }
            }
            1 => buf.truncate(usize::try_from(next_u64() % (buf.len() as u64)).unwrap_or(0)),
            2 => {
                let adv_len = match iter % 3 {
                    0 => 128 * 1024 * 1024 + 1,
                    1 => 0,
                    _ => u32::try_from(next_u64() & 0xffff).unwrap_or(1024),
                };
                if buf.len() >= 9 {
                    buf[5..9].copy_from_slice(&adv_len.to_le_bytes());
                }
            }
            _ => {
                buf.truncate(5);
                let extra = usize::try_from(next_u64() % 64).unwrap_or(0);
                for _ in 0..extra {
                    buf.push(u8::try_from(next_u64() & 0xff).unwrap_or(0));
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
