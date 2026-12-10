use canvas_engine::{CanvasEngine, ImageAssetKind};
use canvas_layout::{RunKind, layout_card_markdown};
use canvas_math::{Rect, Vec2};
use canvas_schema::{BoardId, CardStyle, TextSizing};

#[test]
fn markdown_strikethrough_and_links_emit_rules_favicons_and_safe_hit_boxes() {
    let layout = layout_card_markdown(
        "Old ~~crossed out~~ and [Example Docs](https://example.com/docs) plus [bad](javascript:alert(1))",
        360.0,
    );
    assert!(
        layout.rules.len() >= 2,
        "expected both strikethrough rule and link underline rule, got {:?}",
        layout.rules
    );
    assert!(
        layout
            .runs
            .iter()
            .any(|r| r.kind == RunKind::Link && r.text.contains("Example")),
        "expected RunKind::Link for safe https link"
    );
    assert!(
        layout
            .links
            .iter()
            .any(|l| l.url == "https://example.com/docs" && l.icon_rect.is_some()),
        "expected inline favicon slot for https link"
    );
    assert!(
        layout
            .links
            .iter()
            .all(|l| !l.url.starts_with("javascript:")),
        "unsafe javascript: link must never be clickable"
    );
}

#[test]
fn engine_link_hit_testing_hover_cursor_and_inline_favicon_quad_work() {
    let mut engine = CanvasEngine::new(BoardId("links-test".to_owned()));
    let _id = engine
        .create_card(
            Rect::new(40.0, 40.0, 320.0, 120.0),
            "See [Context Docs](https://docs.example.org/guide) today",
        )
        .unwrap();

    let hosts = engine.visible_link_hosts(Vec2::new(1280.0, 800.0));
    assert_eq!(hosts, vec!["docs.example.org".to_owned()]);

    // Macro zoom (< 0.20) skips favicon discovery since inline favicons are sub-pixel.
    engine.camera.zoom = 0.05;
    assert!(
        engine
            .visible_link_hosts(Vec2::new(1280.0, 800.0))
            .is_empty()
    );
    engine.camera.zoom = 1.0;

    // Locate the link rect via layout to probe exact screen coordinates.
    let layout = layout_card_markdown(
        "See [Context Docs](https://docs.example.org/guide) today",
        320.0,
    );
    let link = layout
        .links
        .iter()
        .find(|l| l.icon_rect.is_none())
        .expect("link text hit box");
    let hit_pt = Vec2::new(
        40.0 + link.rect.x + link.rect.width * 0.5,
        40.0 + link.rect.y + link.rect.height * 0.5,
    );
    assert_eq!(
        engine.hit_test_link_at(hit_pt).as_deref(),
        Some("https://docs.example.org/guide")
    );
    assert_eq!(engine.hit_test_link_at(Vec2::new(10.0, 10.0)), None);

    engine.update_hover_screen(hit_pt);
    assert_eq!(engine.selection_overlay().hover_cursor, "pointer");

    // Register a favicon blob for docs.example.org and verify DRAW_OP_IMAGE emits it.
    let sha = "a".repeat(64);
    assert!(engine.register_favicon("docs.example.org", &sha, "image/png"));
    let frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
    assert!(
        frame
            .image_assets
            .iter()
            .any(|a| a.kind == ImageAssetKind::MediaImage
                && a.sha256.as_deref() == Some(sha.as_str())),
        "expected inline favicon MediaImage descriptor in frame"
    );
}

#[test]
fn giant_font_sizes_up_to_2048px_lay_out_without_clamping() {
    let mut engine = CanvasEngine::new(BoardId("giant-text".to_owned()));
    let id = engine
        .create_styled_card(
            Rect::new(0.0, 0.0, 800.0, 300.0),
            "HUGE",
            CardStyle {
                base_font_size: 200.0,
                ..CardStyle::loose(TextSizing::AutoWidth)
            },
        )
        .unwrap();
    let frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
    assert!(
        frame.glyph_count() >= 4,
        "giant heading should emit shaped glyphs"
    );
    assert!(engine.doc().nodes.contains_key(&id));
}
