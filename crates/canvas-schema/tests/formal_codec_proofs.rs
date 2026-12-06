//! Always-on bounded exhaustive & adversarial formal proofs for `canvas-schema`
//! (paired with `#[cfg(kani)]` symbolic CBMC harnesses in `crates/canvas-schema/src/kani_proofs.rs`).

use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    AtomicPatch, BlobHash, BoardId, CardChrome, CardStyle, ClientId, ClientKind, Command,
    ConnectorCap, ConnectorEndpoint, DraftRectKind, EphemeralDraft, EphemeralScene, EraserMode,
    InkLiveTransform, InkPointDelta, InkStroke, InputEvent, LiveNodePose,
    MAX_PRESENCE_SELECTED_IDS, MediaSource, Node, NodeId, NodeKind, NodeOp, NodeTransform, OpId,
    PeerPresence, Rejection, SemanticNode, SemanticTree, StylusSample, SyncClientMsg,
    SyncServerMsg, TextAlign, TextFont, TextSizing, ToolPreferences, detect_media_mime,
    deterministic_peer_hue, is_safe_widget_snapshot_url, is_valid_media_mime,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use std::collections::BTreeMap;

fn assert_json_roundtrip<T: Serialize + DeserializeOwned + PartialEq + std::fmt::Debug>(value: &T) {
    let encoded = serde_json::to_string(value);
    assert!(encoded.is_ok(), "serialize failed: {encoded:?}");
    let Ok(json) = encoded else { return };
    let decoded = serde_json::from_str::<T>(&json);
    assert!(decoded.is_ok(), "deserialize failed: {decoded:?}");
    let Ok(parsed) = decoded else { return };
    assert_eq!(&parsed, value);
    assert_eq!(
        serde_json::to_string(&parsed).ok().as_deref(),
        Some(json.as_str())
    );
}

fn valid_hash() -> BlobHash {
    BlobHash("0123456789abcdef".repeat(4))
}

fn mk_node(id: &str, parent: Option<&str>, kind: NodeKind) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: parent.map(|p| NodeId(p.to_owned())),
        bounds: Rect::new(10.0, 20.0, 220.0, 120.0),
        rotation_rad: 0.0,
        z_order: format!("z-{id}"),
        kind,
        extra: BTreeMap::new(),
    }
}

fn sample_ink_node(fill: Oklch) -> Node {
    let pt = InkPointDelta {
        dx: 2.5,
        dy: -1.25,
        dt_ms: 16,
        pressure: 0.75,
        tilt_x: 0.1,
        tilt_y: -0.2,
    };
    mk_node(
        "ink-1",
        None,
        NodeKind::Ink(InkStroke {
            origin: Vec2::new(10.0, -20.0),
            created_at_ms: 1_700_000_000_000,
            color: fill,
            base_width: 3.5,
            points: vec![pt],
            ocr_text: Some("hello".into()),
            ocr_confidence: Some(0.95),
            ocr_lang: Some("en".into()),
            ocr_updated_at_ms: Some(1_700_000_001_000),
        }),
    )
}

fn sample_nodes() -> Vec<Node> {
    let fill = Oklch::new(0.62, 0.19, 255.0, 1.0);
    let style = CardStyle {
        chrome: CardChrome::Loose,
        sizing: TextSizing::AutoWidth,
        align: TextAlign::Center,
        font: TextFont::Sketch,
        base_font_size: 18.0,
        text_color: Some(fill),
    };
    let cid = |s: &str| NodeId(s.into());
    vec![
        sample_ink_node(fill),
        mk_node(
            "card-1",
            Some("sec-1"),
            NodeKind::Card {
                text_key: "card-1".into(),
                fill,
                style,
            },
        ),
        mk_node("grp-1", None, NodeKind::Group),
        mk_node(
            "sec-1",
            None,
            NodeKind::Section {
                title: "Ideas".into(),
                fill,
            },
        ),
        mk_node(
            "conn-1",
            None,
            NodeKind::Connector {
                start: ConnectorEndpoint::bound_auto(cid("card-1")),
                end: ConnectorEndpoint::bound_fixed(cid("sec-1"), Vec2::new(1.0, 0.5)),
                color: fill,
                width: 2.5,
                start_cap: ConnectorCap::None,
                end_cap: ConnectorCap::Arrow,
                label: Some("links".into()),
            },
        ),
        mk_node(
            "img-1",
            None,
            NodeKind::Media {
                source: MediaSource::Image {
                    blob: valid_hash(),
                    mime: "image/png".into(),
                },
                is_locked: false,
            },
        ),
        mk_node(
            "pdf-1",
            None,
            NodeKind::Media {
                source: MediaSource::PdfPage {
                    blob: valid_hash(),
                    page_index: 3,
                },
                is_locked: true,
            },
        ),
        mk_node(
            "wid-1",
            None,
            NodeKind::Widget {
                bundle_id: "chart.v1".into(),
                state_json: r#"{"v":1}"#.into(),
                title: Some("Chart".into()),
                html: Some("<div>ok</div>".into()),
                snapshot_data_url: Some("data:image/png;base64,iVBORw0KGgo=".into()),
                summary: Some("chart summary".into()),
                error_message: None,
            },
        ),
    ]
}

#[test]
fn exhaustive_node_command_patch_and_input_json_roundtrip() {
    let nodes = sample_nodes();
    for node in &nodes {
        assert!(node.has_valid_geometry());
        assert_json_roundtrip(node);
    }
    let first = nodes[0].clone();
    let id = first.id.clone();
    let patch = AtomicPatch {
        ops: vec![
            NodeOp::Upsert(first.clone()),
            NodeOp::Remove(NodeId("old".into())),
        ],
        inverse: vec![NodeOp::Remove(id.clone())],
        agent_turn: None,
    };
    assert_json_roundtrip(&patch);
    let tf = NodeTransform {
        id: id.clone(),
        bounds: first.bounds,
        rotation_rad: 0.5,
    };
    for cmd in [
        Command::CreateNode {
            node: first.clone(),
            agent_turn: None,
        },
        Command::DeleteNodes {
            ids: vec![id.clone()],
            agent_turn: None,
        },
        Command::TranslateNodes {
            ids: vec![id.clone()],
            delta: Vec2::new(5.0, -3.0),
            agent_turn: None,
        },
        Command::TransformNodes {
            updates: vec![tf],
            agent_turn: None,
        },
        Command::UpdateNodes {
            nodes: vec![first.clone()],
            agent_turn: None,
        },
        Command::ReparentNode {
            id: id.clone(),
            new_parent: None,
            agent_turn: None,
        },
        Command::ReplaceNodes {
            remove: vec![id],
            insert: vec![first],
            agent_turn: None,
        },
    ] {
        assert_json_roundtrip(&cmd);
    }
    assert_json_roundtrip(&Rejection::CycleDetected {
        id: NodeId("a".into()),
        parent: NodeId("b".into()),
    });
    let s = StylusSample {
        screen: Vec2::new(1.0, 2.0),
        timestamp_ms: 100,
        pressure: 0.5,
        tilt_x: 0.0,
        tilt_y: 0.0,
        is_predicted: false,
    };
    for ev in [
        InputEvent::PointerDown(s),
        InputEvent::PointerMove(vec![s]),
        InputEvent::PointerUp(s),
        InputEvent::PointerCancel,
        InputEvent::Pan {
            delta: Vec2::new(3.0, -4.0),
        },
        InputEvent::Zoom {
            screen_anchor: Vec2::new(10.0, 20.0),
            factor: 1.25,
        },
    ] {
        assert_json_roundtrip(&ev);
    }
}

#[test]
fn exhaustive_sync_wire_and_semantic_tree_json_roundtrip() {
    let nodes = sample_nodes();
    let first = nodes[0].clone();
    let cid = ClientId("peer-a".into());
    let op_id = OpId {
        client: cid.clone(),
        seq: 7,
    };
    let patch = AtomicPatch {
        ops: vec![NodeOp::Upsert(first.clone())],
        inverse: vec![],
        agent_turn: None,
    };
    let pose = LiveNodePose {
        node_id: first.id.clone(),
        bounds: first.bounds,
        rotation_rad: 0.0,
        ink_transform: Some(InkLiveTransform::IDENTITY),
        connector_endpoints: Some((
            ConnectorEndpoint::Free { pos: Vec2::ZERO },
            ConnectorEndpoint::bound_auto(first.id.clone()),
        )),
    };
    let eph = EphemeralScene {
        gesture_id: 42,
        poses: vec![pose],
        draft: Some(EphemeralDraft::RectPreview {
            bounds: Rect::new(0.0, 0.0, 50.0, 50.0),
            rect_kind: DraftRectKind::Section,
        }),
        dimmed: vec![first.id.clone()],
    };
    for msg in [
        SyncClientMsg::Hello {
            board_id: BoardId("b1".into()),
            client_id: cid,
            last_seen_seq: 3,
            display_name: "Peer A".into(),
            is_agent: false,
            client_kind: ClientKind::Web,
        },
        SyncClientMsg::PushPatch { op_id, patch },
        SyncClientMsg::Presence {
            cursor: Some(Vec2::new(12.0, 34.0)),
            tool: "ink".into(),
            ephemeral: Some(Box::new(eph)),
            selected: vec![first.id.clone()],
            focused: Some(first.id),
        },
        SyncClientMsg::TextUpdate {
            update_b64: "AA==".into(),
            agent_turn: None,
        },
    ] {
        assert_json_roundtrip(&msg);
    }
}

#[test]
fn exhaustive_sync_server_prefs_and_semantic_tree_json_roundtrip() {
    let nodes = sample_nodes();
    let first = nodes[0].clone();
    let cid = ClientId("peer-a".into());
    let op_id = OpId {
        client: cid.clone(),
        seq: 7,
    };
    let presence = PeerPresence::resting(cid.clone(), "Peer A".into(), ClientKind::Ipad, 120.0);
    for msg in [
        SyncServerMsg::Snapshot {
            board_id: BoardId("b1".into()),
            server_seq: 9,
            nodes,
            acked_ops: vec![op_id.clone()],
            text_snapshot_b64: Some("AQ==".into()),
        },
        SyncServerMsg::Committed {
            server_seq: 10,
            op_id: op_id.clone(),
            ops: vec![NodeOp::Upsert(first.clone())],
            agent_turn: None,
        },
        SyncServerMsg::TextUpdate {
            server_seq: 11,
            client_id: cid,
            update_b64: "AA==".into(),
            agent_turn: None,
        },
        SyncServerMsg::Rejected {
            op_id,
            reason: "bad".into(),
        },
        SyncServerMsg::PeerPresence {
            peers: vec![presence],
        },
        SyncServerMsg::BoardMeta {
            title: "Main Board".into(),
        },
    ] {
        assert_json_roundtrip(&msg);
    }
    assert_json_roundtrip(&ToolPreferences::default());
    let sem: SemanticNode = serde_json::from_str(
        r#"{"id":"ink-1","role":"ink_stroke","label":"ink","screen_rect":{"x":0,"y":0,"width":10,"height":10},"children":[],"heading_level":2}"#,
    )
    .expect("semantic node");
    assert_json_roundtrip(&SemanticTree {
        reading_order: vec![sem],
        raw_ink_stroke_count: 4,
    });
}

#[test]
fn codec_panic_freedom_on_truncated_flipped_and_corrupt_wire_bytes() {
    let valid_payload = serde_json::to_vec(&SyncServerMsg::Snapshot {
        board_id: BoardId("b1".into()),
        server_seq: 1,
        nodes: sample_nodes(),
        acked_ops: vec![],
        text_snapshot_b64: None,
    })
    .expect("encode");

    for len in 0..valid_payload.len() {
        let prefix = &valid_payload[..len];
        let _ = serde_json::from_slice::<SyncServerMsg>(prefix);
        let _ = serde_json::from_slice::<SyncClientMsg>(prefix);
        let _ = serde_json::from_slice::<Node>(prefix);
        let _ = serde_json::from_slice::<ToolPreferences>(prefix);
    }
    for stride in (0..valid_payload.len()).step_by(17) {
        let mut mutated = valid_payload.clone();
        mutated[stride] ^= 0xFF;
        let _ = serde_json::from_slice::<SyncServerMsg>(&mutated);
        let _ = serde_json::from_slice::<AtomicPatch>(&mutated);
    }
    for garbage in [
        &b""[..],
        &b"{}"[..],
        &b"null"[..],
        &b"{\"type\":\"snapshot\",\"nodes\":[{\"bounds\":{\"x\":1e999}}]}"[..],
        &[0xFF, 0xFE, 0x00, 0x80, 0xC0, 0xAF],
    ] {
        let _ = serde_json::from_slice::<SyncServerMsg>(garbage);
        let _ = serde_json::from_slice::<SyncClientMsg>(garbage);
        let _ = serde_json::from_slice::<Node>(garbage);
    }
}

#[test]
fn exhaustive_media_magic_mime_and_blob_hash_validation() {
    let cases: &[(&[u8], Option<&str>)] = &[
        (b"\x89PNG\r\n\x1a\n\x00", Some("image/png")),
        (&[0xFF, 0xD8, 0xFF, 0xE0], Some("image/jpeg")),
        (b"RIFF\x12\x34\x56\x78WEBPextra", Some("image/webp")),
        (b"%PDF-1.7\n", Some("application/pdf")),
        (b"\0\0\0\x10ftypavif\0\0\0\0", Some("image/avif")),
        (b"\0\0\0\x18ftypmif1\0\0\0\0miafavis", Some("image/avif")),
        (b"\0\0\0\x08ftypavif\0\0\0\0", None),
        (b"\xff\xff\xff\xffftypmif1\0\0\0\0avif", Some("image/avif")),
    ];
    for &(bytes, expected) in cases {
        assert_eq!(detect_media_mime(bytes), expected);
    }
    let png = b"\x89PNG\r\n\x1a\n";
    for n in 0..png.len() {
        assert_eq!(detect_media_mime(&png[..n]), None);
    }
    assert!(valid_hash().is_valid());
    assert!(!BlobHash("A".repeat(64)).is_valid() && !BlobHash("a".repeat(63)).is_valid());
    assert!(is_valid_media_mime("image/svg+xml"));
    assert!(!is_valid_media_mime("image/png; charset=utf-8") && !is_valid_media_mime(" image/png"));
}

#[test]
fn exhaustive_widget_snapshot_xss_defense_and_kani_counterexample_regression() {
    assert!(is_safe_widget_snapshot_url(
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=="
    ));
    assert!(is_safe_widget_snapshot_url(
        "data:image/svg+xml;charset=utf-8,<svg viewBox='0 0 10 10'><circle cx='5' cy='5' r='4'/></svg>"
    ));
    let unsafe_urls = [
        "data:image/svg+xml,<svg one onload=alert(1)>",
        "data:image/svg+xml,<svg onx onclick=alert(1)>",
        "data:image/svg+xml,<svg><script>alert(1)</script></svg>",
        "data:image/svg+xml,<svg><foreignObject/></svg>",
        "data:image/svg+xml,<svg><x:script/></svg>",
        "data:image/svg+xml,%253Cscript%253Ealert(1)%253C/script%253E",
        "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+",
        "data:text/html,<script>alert(1)</script>",
        "data:image/png;base64,not valid base64!@#",
    ];
    for url in unsafe_urls {
        assert!(
            !is_safe_widget_snapshot_url(url),
            "expected rejection: {url}"
        );
    }
}

#[test]
fn ink_transform_and_presence_isolation_invariants() {
    let p = Vec2::new(42.5, -17.25);
    assert_eq!(InkLiveTransform::IDENTITY.transform_point(p), p);
    let rot = InkLiveTransform {
        dx: 0.0,
        dy: 0.0,
        pivot: Vec2::new(10.0, -5.0),
        d_rot: 0.73,
        scale_x: 1.0,
        scale_y: 1.0,
    };
    let back = InkLiveTransform {
        d_rot: -0.73,
        ..rot
    }
    .transform_point(rot.transform_point(p));
    assert!((back.x - p.x).abs() < 1e-11 && (back.y - p.y).abs() < 1e-11);

    let gid = ClientId("guest-1".into());
    let mut peer = PeerPresence::resting(
        gid.clone(),
        "Guest".into(),
        ClientKind::Guest,
        deterministic_peer_hue(&gid),
    );
    assert!(peer.hue.is_finite() && (0.0..360.0).contains(&peer.hue));
    let msg = SyncClientMsg::Presence {
        cursor: Some(Vec2::new(1.0, 2.0)),
        tool: "ink".into(),
        ephemeral: Some(Box::default()),
        selected: (0..100).map(|i| NodeId(format!("n{i}"))).collect(),
        focused: Some(NodeId("n0".into())),
    };
    assert!(peer.apply_client_presence(msg.clone(), false));
    assert_eq!(peer.tool, "select");
    assert!(peer.ephemeral.is_none() && peer.selected.is_empty() && peer.focused.is_none());
    assert!(peer.apply_client_presence(msg, true));
    assert_eq!(peer.selected.len(), MAX_PRESENCE_SELECTED_IDS);
}

#[test]
fn tool_preferences_adversarial_clamping_and_eraser_mode_roundtrip() {
    let mut prefs = ToolPreferences::default();
    for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, -50.0, 500.0] {
        prefs.set_pen_preset_width(0, bad);
        prefs.select_pen_preset(255);
        let w = prefs.active_pen_width();
        assert!(
            w.is_finite()
                && (ToolPreferences::MIN_PEN_WIDTH..=ToolPreferences::MAX_PEN_WIDTH).contains(&w)
        );
        prefs.set_eraser_preset_radius(0, bad);
        prefs.select_eraser_preset(255);
        let r = prefs.active_eraser_radius();
        assert!(
            r.is_finite()
                && (ToolPreferences::MIN_ERASER_RADIUS..=ToolPreferences::MAX_ERASER_RADIUS)
                    .contains(&r)
        );
        prefs.add_color(Oklch::new(bad, bad, bad, bad));
        let c = prefs.active_color();
        assert!(c.l.is_finite() && c.c.is_finite() && c.h.is_finite() && c.a.is_finite());
    }
    for m in [EraserMode::VectorSplit, EraserMode::WholeStroke] {
        assert_eq!(EraserMode::from_u8(m.to_u8()), m);
    }
}
