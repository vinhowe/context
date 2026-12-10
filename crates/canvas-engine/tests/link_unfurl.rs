use canvas_engine::{
    ActionId, CanvasEngine, ImageAssetKind, InvocationSource, LinkUnfurlMeta, LinkUnfurlStyleView,
    PropertyState, ToolMode,
};
use canvas_math::{Rect, Vec2};
use canvas_schema::{
    BoardId, LinkUnfurlSize, Node, NodeId, NodeKind, SemanticRole, StylusSample, SyncServerMsg,
};

fn sample(pos: Vec2) -> StylusSample {
    StylusSample {
        screen: pos,
        pressure: 0.5,
        tilt_x: 0.0,
        tilt_y: 0.0,
        timestamp_ms: 0,
        is_predicted: false,
    }
}

#[expect(clippy::unwrap_used, reason = "test fixture helper")]
fn make_hydrated_unfurl() -> (CanvasEngine, NodeId, String, String) {
    let mut engine = CanvasEngine::new(BoardId("unfurl-test".to_owned()));
    let sans_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../assets/fonts/dm-sans-latin-wght-normal.ttf");
    let bytes = std::fs::read(&sans_path).unwrap();
    engine.register_font("dm-sans-latin-wght-normal.ttf".to_owned(), bytes);
    let id = engine
        .create_link_unfurl(
            "https://arxiv.org/abs/2401.00001",
            Some(Vec2::new(300.0, 260.0)),
            LinkUnfurlMeta {
                title: Some("arxiv.org".to_owned()),
                provider: Some("arxiv.org".to_owned()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(
        engine.visible_link_hosts(Vec2::new(1280.0, 800.0)),
        vec!["arxiv.org".to_owned()]
    );
    let fav_sha = "b".repeat(64);
    let thumb_sha = "c".repeat(64);
    assert!(engine.update_link_unfurl(
        &id,
        LinkUnfurlMeta {
            title: Some("Attention Is All You Need".to_owned()),
            description: Some("Transformer sequence transduction architecture.".to_owned()),
            provider: Some("arXiv".to_owned()),
            favicon_blob: Some(fav_sha.clone()),
            favicon_mime: Some("image/png".to_owned()),
            thumbnail_blob: Some(thumb_sha.clone()),
            thumbnail_mime: Some("image/jpeg".to_owned()),
            size: None,
        },
    ));
    (engine, id, fav_sha, thumb_sha)
}

#[test]
fn link_unfurl_validates_hydrates_projects_semantically_and_roundtrips_canv1() {
    let (engine, id, _, _) = make_hydrated_unfurl();
    let mut guard_engine = CanvasEngine::new(BoardId("unfurl-guard".to_owned()));
    assert!(
        guard_engine
            .create_link_unfurl("javascript:alert(1)", None, LinkUnfurlMeta::default())
            .is_none()
    );

    let node = engine.doc().nodes.get(&id).unwrap();
    assert!((node.bounds.width - 304.0).abs() < 1e-3);
    assert!((node.bounds.height - 316.0).abs() < 1e-3);
    assert!(matches!(
        node.kind,
        NodeKind::LinkUnfurl {
            size: LinkUnfurlSize::Big,
            ..
        }
    ));

    let tree = engine.semantic_tree();
    let sem = tree.reading_order.iter().find(|n| n.id == id).unwrap();
    assert_eq!(sem.role, SemanticRole::LinkUnfurl);
    assert!(sem.label.contains("Attention Is All You Need"));
    assert!(sem.label.contains("https://arxiv.org/abs/2401.00001"));

    let msg = SyncServerMsg::Snapshot {
        board_id: BoardId("unfurl-test".to_owned()),
        server_seq: 7,
        nodes: engine.doc().nodes.values().cloned().collect(),
        acked_ops: Vec::new(),
        text_snapshot_b64: None,
    };
    let bin = canvas_sync::encode_snapshot_bin(&msg).unwrap();
    let mut peer = CanvasEngine::new(BoardId("unfurl-test".to_owned()));
    assert!(peer.receive_snapshot_bin(&bin).unwrap());
    assert_eq!(peer.doc().nodes.get(&id), engine.doc().nodes.get(&id));
}

#[test]
fn link_unfurl_packs_gpu_images_and_hit_tests_footer_only() {
    let (mut engine, id, fav_sha, thumb_sha) = make_hydrated_unfurl();
    let frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
    assert!(frame.rect_count() >= 1);
    assert!(frame.glyph_count() >= 5);
    assert!(frame.image_assets.iter().any(|a| {
        a.kind == ImageAssetKind::MediaImage && a.sha256.as_deref() == Some(thumb_sha.as_str())
    }));
    assert!(frame.image_assets.iter().any(|a| {
        a.kind == ImageAssetKind::MediaImage && a.sha256.as_deref() == Some(fav_sha.as_str())
    }));

    let bounds = engine.doc().nodes.get(&id).unwrap().bounds;
    let body_pt = Vec2::new(bounds.x + bounds.width * 0.5, bounds.y + 30.0);
    let footer_pt = Vec2::new(
        bounds.x + bounds.width * 0.5,
        bounds.y + bounds.height - 12.0,
    );
    assert_eq!(engine.hit_test_link_at(body_pt), None);
    assert_eq!(
        engine.hit_test_link_at(footer_pt).as_deref(),
        Some("https://arxiv.org/abs/2401.00001")
    );
    engine.update_hover_screen(footer_pt);
    assert_eq!(engine.selection_overlay().hover_cursor, "pointer");
}

#[test]
fn link_unfurl_toggles_small_and_big_preserving_top_left_and_undo() {
    let (mut engine, id, _, _) = make_hydrated_unfurl();
    let before = engine.doc().nodes.get(&id).unwrap().bounds;
    let ov_big = engine.selection_overlay();
    assert_eq!(
        ov_big.active_link_unfurl_style,
        Some(LinkUnfurlStyleView {
            size: PropertyState::Same(LinkUnfurlSize::Big),
        })
    );
    assert_eq!(ov_big.active_aspect_lock, None);

    engine.set_selection_link_unfurl_size(LinkUnfurlSize::Small);
    let sb = engine.doc().nodes.get(&id).unwrap().bounds;
    assert!((sb.x - before.x).abs() < 1e-3 && (sb.y - before.y).abs() < 1e-3);
    assert!((sb.width - 480.0).abs() < 1e-3 && (sb.height - 112.0).abs() < 1e-3);
    assert_eq!(
        engine.selection_overlay().active_link_unfurl_style,
        Some(LinkUnfurlStyleView {
            size: PropertyState::Same(LinkUnfurlSize::Small),
        })
    );

    assert!(engine.undo());
    let undone = engine.doc().nodes.get(&id).unwrap();
    assert!((undone.bounds.width - 304.0).abs() < 1e-3);
    assert!((undone.bounds.height - 316.0).abs() < 1e-3);
    assert!(matches!(
        undone.kind,
        NodeKind::LinkUnfurl {
            size: LinkUnfurlSize::Big,
            ..
        }
    ));
}

#[test]
fn link_unfurl_small_mode_packs_right_thumbnail_and_excludes_thumb_from_footer_hits() {
    let (mut engine, id, fav_sha, thumb_sha) = make_hydrated_unfurl();
    engine.set_selection_link_unfurl_size(LinkUnfurlSize::Small);
    let sb = engine.doc().nodes.get(&id).unwrap().bounds;

    let frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
    assert!(frame.image_assets.iter().any(|a| {
        a.kind == ImageAssetKind::MediaImage && a.sha256.as_deref() == Some(thumb_sha.as_str())
    }));
    assert!(frame.image_assets.iter().any(|a| {
        a.kind == ImageAssetKind::MediaImage && a.sha256.as_deref() == Some(fav_sha.as_str())
    }));
    let right_thumb_pt = Vec2::new(sb.x + sb.width - 30.0, sb.y + sb.height - 16.0);
    let left_footer_pt = Vec2::new(sb.x + 40.0, sb.y + sb.height - 14.0);
    assert_eq!(engine.hit_test_link_at(right_thumb_pt), None);
    assert_eq!(
        engine.hit_test_link_at(left_footer_pt).as_deref(),
        Some("https://arxiv.org/abs/2401.00001")
    );
}

#[test]
fn link_unfurl_has_no_resize_handles_and_rejects_corner_drag() {
    let (mut engine, unfurl_id, _, _) = make_hydrated_unfurl();
    engine.set_tool_mode(ToolMode::Select);

    let ov = engine.selection_overlay();
    assert!(ov.selection_box.is_some());
    assert!(
        ov.handles.is_empty(),
        "LinkUnfurl must not show resize handles"
    );

    let b = engine.doc().nodes.get(&unfurl_id).unwrap().bounds;
    let se_corner = Vec2::new(b.x + b.width, b.y + b.height);
    engine.update_hover_screen(se_corner);
    assert_ne!(engine.selection_overlay().hover_cursor, "nwse-resize");

    let drag_end = Vec2::new(se_corner.x + 120.0, se_corner.y + 80.0);
    engine.pointer_down_unified(sample(se_corner), 0, false);
    engine.pointer_move_unified(&[sample(drag_end)], 0);
    engine.pointer_up_unified(sample(drag_end));
    let after = engine.doc().nodes.get(&unfurl_id).unwrap().bounds;
    assert!((after.width - b.width).abs() < 1e-3 && (after.height - b.height).abs() < 1e-3);
}

#[test]
fn link_unfurl_preserves_size_in_mixed_multi_resize() {
    let (mut engine, unfurl_id, _, _) = make_hydrated_unfurl();
    engine.set_tool_mode(ToolMode::Select);

    let card_id = engine
        .create_card(Rect::new(500.0, 120.0, 220.0, 140.0), "Note")
        .unwrap();
    let _ = engine.execute_action_with_source(
        ActionId::SelectAll,
        Vec2::new(1280.0, 800.0),
        InvocationSource::Shortcut,
    );
    let mixed_ov = engine.selection_overlay();
    assert_eq!(mixed_ov.handles.len(), 4);
    let se_handle = mixed_ov
        .handles
        .iter()
        .find(|h| h.kind == canvas_engine::ResizeHandle::Se)
        .unwrap();
    let card_before = engine.doc().nodes.get(&card_id).unwrap().bounds;
    let unfurl_before = engine.doc().nodes.get(&unfurl_id).unwrap().bounds;
    let start = Vec2::new(se_handle.x, se_handle.y);
    let end = Vec2::new(start.x + 160.0, start.y + 120.0);
    engine.pointer_down_unified(sample(start), 0, false);
    engine.pointer_move_unified(&[sample(end)], 0);
    engine.pointer_up_unified(sample(end));
    let card_after = engine.doc().nodes.get(&card_id).unwrap().bounds;
    let unfurl_after = engine.doc().nodes.get(&unfurl_id).unwrap().bounds;
    assert!(card_after.width > card_before.width + 10.0);
    assert!((unfurl_after.width - unfurl_before.width).abs() < 1e-3);
    assert!((unfurl_after.height - unfurl_before.height).abs() < 1e-3);
}

#[test]
fn link_unfurl_legacy_json_without_size_defaults_to_big() {
    let raw = r#"{
        "id": "link_legacy",
        "parent": null,
        "bounds": { "x": 10.0, "y": 20.0, "width": 304.0, "height": 165.0 },
        "rotation_rad": 0.0,
        "z_order": "000001",
        "kind": { "type": "link_unfurl", "url": "https://example.com", "title": "Example" }
    }"#;
    let node: Node = serde_json::from_str(raw).unwrap();
    assert!(matches!(
        node.kind,
        NodeKind::LinkUnfurl {
            size: LinkUnfurlSize::Big,
            ..
        }
    ));
}
