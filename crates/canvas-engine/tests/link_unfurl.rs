#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "integration test assertions"
)]

mod common;

use canvas_engine::{
    ActionId, ImageAssetKind, InvocationSource, LinkUnfurlMeta, LinkUnfurlStyleView, PropertyState,
    ResizeHandle, ToolMode,
};
use canvas_math::{Rect, Vec2};
use canvas_schema::{BoardId, LinkUnfurlSize, Node, NodeId, NodeKind, SemanticRole, SyncServerMsg};
use common::{TestBoard, VP, assets_fonts_dir, sample_p};

fn make_hydrated_unfurl() -> (TestBoard, NodeId, String, String) {
    let mut board = TestBoard::new("unfurl-test");
    let bytes = std::fs::read(assets_fonts_dir().join("dm-sans-latin-wght-normal.ttf")).unwrap();
    board.register_font("dm-sans-latin-wght-normal.ttf".to_owned(), bytes);
    let id = board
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
    assert_eq!(board.visible_link_hosts(VP), vec!["arxiv.org".to_owned()]);
    let fav_sha = "b".repeat(64);
    let thumb_sha = "c".repeat(64);
    assert!(board.update_link_unfurl(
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
    (board, id, fav_sha, thumb_sha)
}

#[test]
fn link_unfurl_validates_hydrates_projects_semantically_and_roundtrips_canv1() {
    let (board, id, _, _) = make_hydrated_unfurl();
    let mut guard = TestBoard::new("unfurl-guard");
    assert!(
        guard
            .create_link_unfurl("javascript:alert(1)", None, LinkUnfurlMeta::default())
            .is_none()
    );

    let node = board.node(&id);
    assert!((node.bounds.width - 304.0).abs() < 1e-3);
    assert!((node.bounds.height - 316.0).abs() < 1e-3);
    assert!(matches!(
        node.kind,
        NodeKind::LinkUnfurl {
            size: LinkUnfurlSize::Big,
            ..
        }
    ));

    let tree = board.semantic_tree();
    let sem = tree.reading_order.iter().find(|n| n.id == id).unwrap();
    assert_eq!(sem.role, SemanticRole::LinkUnfurl);
    assert!(sem.label.contains("Attention Is All You Need"));
    assert!(sem.label.contains("https://arxiv.org/abs/2401.00001"));

    let msg = SyncServerMsg::Snapshot {
        board_id: BoardId("unfurl-test".to_owned()),
        server_seq: 7,
        nodes: board.doc().nodes.values().cloned().collect(),
        acked_ops: Vec::new(),
        text_snapshot_b64: None,
    };
    let bin = canvas_sync::encode_snapshot_bin(&msg).unwrap();
    let mut peer = TestBoard::new("unfurl-test");
    assert!(peer.receive_snapshot_bin(&bin).unwrap());
    assert_eq!(peer.doc().nodes.get(&id), board.doc().nodes.get(&id));
}

#[test]
fn link_unfurl_packs_gpu_images_and_hit_tests_footer_only() {
    let (mut board, id, fav_sha, thumb_sha) = make_hydrated_unfurl();
    let frame = board.prepare_frame(VP);
    assert!(frame.rect_count() >= 1);
    assert!(frame.glyph_count() >= 5);
    assert!(frame.image_assets.iter().any(|a| {
        a.kind == ImageAssetKind::MediaImage && a.sha256.as_deref() == Some(thumb_sha.as_str())
    }));
    assert!(frame.image_assets.iter().any(|a| {
        a.kind == ImageAssetKind::MediaImage && a.sha256.as_deref() == Some(fav_sha.as_str())
    }));

    let bounds = board.bounds(&id);
    let body_pt = Vec2::new(bounds.x + bounds.width * 0.5, bounds.y + 30.0);
    let footer_pt = Vec2::new(
        bounds.x + bounds.width * 0.5,
        bounds.y + bounds.height - 12.0,
    );
    assert_eq!(board.hit_test_link_at(body_pt), None);
    assert_eq!(
        board.hit_test_link_at(footer_pt).as_deref(),
        Some("https://arxiv.org/abs/2401.00001")
    );
    board.update_hover_screen(footer_pt);
    assert_eq!(board.selection_overlay().hover_cursor, "pointer");
}

#[test]
fn link_unfurl_toggles_small_and_big_preserving_top_left_and_undo() {
    let (mut board, id, _, _) = make_hydrated_unfurl();
    let before = board.bounds(&id);
    let ov_big = board.selection_overlay();
    assert_eq!(
        ov_big.active_link_unfurl_style,
        Some(LinkUnfurlStyleView {
            size: PropertyState::Same(LinkUnfurlSize::Big),
        })
    );
    assert_eq!(ov_big.active_aspect_lock, None);

    board.set_selection_link_unfurl_size(LinkUnfurlSize::Small);
    let sb = board.bounds(&id);
    assert!((sb.x - before.x).abs() < 1e-3 && (sb.y - before.y).abs() < 1e-3);
    assert!((sb.width - 480.0).abs() < 1e-3 && (sb.height - 112.0).abs() < 1e-3);
    assert_eq!(
        board.selection_overlay().active_link_unfurl_style,
        Some(LinkUnfurlStyleView {
            size: PropertyState::Same(LinkUnfurlSize::Small),
        })
    );

    assert!(board.undo());
    let undone = board.node(&id);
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
    let (mut board, id, fav_sha, thumb_sha) = make_hydrated_unfurl();
    board.set_selection_link_unfurl_size(LinkUnfurlSize::Small);
    let sb = board.bounds(&id);

    let frame = board.prepare_frame(VP);
    assert!(frame.image_assets.iter().any(|a| {
        a.kind == ImageAssetKind::MediaImage && a.sha256.as_deref() == Some(thumb_sha.as_str())
    }));
    assert!(frame.image_assets.iter().any(|a| {
        a.kind == ImageAssetKind::MediaImage && a.sha256.as_deref() == Some(fav_sha.as_str())
    }));
    let right_thumb_pt = Vec2::new(sb.x + sb.width - 30.0, sb.y + sb.height - 16.0);
    let left_footer_pt = Vec2::new(sb.x + 40.0, sb.y + sb.height - 14.0);
    assert_eq!(board.hit_test_link_at(right_thumb_pt), None);
    assert_eq!(
        board.hit_test_link_at(left_footer_pt).as_deref(),
        Some("https://arxiv.org/abs/2401.00001")
    );
}

#[test]
fn link_unfurl_has_no_resize_handles_and_rejects_corner_drag() {
    let (mut board, unfurl_id, _, _) = make_hydrated_unfurl();
    board.set_tool_mode(ToolMode::Select);

    let ov = board.selection_overlay();
    assert!(ov.selection_box.is_some());
    assert!(
        ov.handles.is_empty(),
        "LinkUnfurl must not show resize handles"
    );

    let b = board.bounds(&unfurl_id);
    let se_corner = Vec2::new(b.x + b.width, b.y + b.height);
    board.update_hover_screen(se_corner);
    assert_ne!(board.selection_overlay().hover_cursor, "nwse-resize");

    let drag_end = Vec2::new(se_corner.x + 120.0, se_corner.y + 80.0);
    board.pointer_down_unified(sample_p(se_corner.x, se_corner.y, 0, 0.5), 0, false);
    board.pointer_move_unified(&[sample_p(drag_end.x, drag_end.y, 0, 0.5)], 0);
    board.pointer_up_unified(sample_p(drag_end.x, drag_end.y, 0, 0.5));
    let after = board.bounds(&unfurl_id);
    assert!((after.width - b.width).abs() < 1e-3 && (after.height - b.height).abs() < 1e-3);
}

#[test]
fn link_unfurl_preserves_size_in_mixed_multi_resize() {
    let (mut board, unfurl_id, _, _) = make_hydrated_unfurl();
    board.set_tool_mode(ToolMode::Select);

    let card_id = board.add_card(Rect::new(500.0, 120.0, 220.0, 140.0), "Note");
    let _ = board.execute_action_with_source(ActionId::SelectAll, VP, InvocationSource::Shortcut);
    let mixed_ov = board.selection_overlay();
    assert_eq!(mixed_ov.handles.len(), 4);
    let se = mixed_ov
        .handles
        .iter()
        .find(|h| h.kind == ResizeHandle::Se)
        .unwrap();
    let card_before = board.bounds(&card_id);
    let unfurl_before = board.bounds(&unfurl_id);
    board.pointer_down_unified(sample_p(se.x, se.y, 0, 0.5), 0, false);
    board.pointer_move_unified(&[sample_p(se.x + 160.0, se.y + 120.0, 0, 0.5)], 0);
    board.pointer_up_unified(sample_p(se.x + 160.0, se.y + 120.0, 0, 0.5));
    let card_after = board.bounds(&card_id);
    let unfurl_after = board.bounds(&unfurl_id);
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
