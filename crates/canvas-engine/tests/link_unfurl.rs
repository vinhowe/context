use canvas_engine::{CanvasEngine, ImageAssetKind, LinkUnfurlMeta};
use canvas_math::Vec2;
use canvas_schema::{BoardId, NodeId, NodeKind, SemanticRole, SyncServerMsg};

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
    assert!(node.bounds.height >= 240.0);
    assert!(matches!(node.kind, NodeKind::LinkUnfurl { .. }));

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
