#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    reason = "integration test assertions"
)]

mod common;

use canvas_engine::{
    CARD_FILL_DEFAULT, CARD_FILL_NONE, CARD_FILL_PRESETS, PropertyState, RECT_FLOATS_PER_INSTANCE,
    resolve_card_fill_oklch, resolve_card_text_oklch, style_schema_json,
};
#[cfg(feature = "raster")]
use canvas_engine::{RenderOptions, render_frame_to_png};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    CardChrome, CardShape, CardStroke, CardStyle, Node, NodeId, NodeKind, TextAlign, TextSizing,
    TextVerticalAlign,
};
use common::TestBoard;

fn make_card(id: &str, bounds: Rect, fill: Oklch, style: CardStyle) -> Node {
    Node::new(
        NodeId(id.to_owned()),
        bounds,
        format!("z_{id}"),
        NodeKind::Card {
            text_key: format!("card:{id}"),
            fill,
            style,
        },
    )
}

fn click_select(board: &mut TestBoard, pt: Vec2) {
    board.select_pointer_down(pt, false);
    board.select_pointer_up(pt);
}

#[test]
fn card_fill_palette_adapts_cleanly_for_light_and_dark_themes() {
    let raw = style_schema_json();
    let parsed: serde_json::Value = serde_json::from_str(&raw).expect("valid style schema");
    let presets = parsed["card_fill_presets"]
        .as_array()
        .expect("card_fill_presets array");
    assert_eq!(presets.len(), CARD_FILL_PRESETS.len());
    assert_eq!(parsed["card_shape_padding"]["ellipse"][0], 28.0);
    assert_eq!(parsed["card_shape_padding"]["narrow_pad_x_ratio"], 0.22);

    assert!(resolve_card_fill_oklch(CARD_FILL_NONE, false).is_none());
    assert!(resolve_card_fill_oklch(CARD_FILL_NONE, true).is_none());

    let def_light = resolve_card_fill_oklch(CARD_FILL_DEFAULT, false).expect("default light");
    let def_dark = resolve_card_fill_oklch(CARD_FILL_DEFAULT, true).expect("default dark");
    assert!(def_light.l > 0.9);
    assert!(def_dark.l < 0.3);

    let butter = CARD_FILL_PRESETS
        .iter()
        .find(|p| p.id == "butter")
        .expect("butter preset");
    let light_butter = resolve_card_fill_oklch(butter.light, false).expect("butter light");
    let dark_butter = resolve_card_fill_oklch(butter.light, true).expect("butter dark");
    assert!((light_butter.l - butter.light.l).abs() < 1e-4);
    assert!((dark_butter.l - butter.dark.l).abs() < 1e-4);

    assert!(resolve_card_text_oklch(Some(light_butter), None, true).l < 0.3);
    assert!(resolve_card_text_oklch(Some(dark_butter), None, false).l > 0.85);
}

#[test]
fn card_shapes_and_outlined_boxes_emit_expected_shader_modes_and_hit_test_accurately() {
    let mut board = TestBoard::new("b-shapes");
    let butter = CARD_FILL_PRESETS
        .iter()
        .find(|p| p.id == "butter")
        .expect("butter")
        .light;

    board.insert(make_card(
        "c-ellipse",
        Rect::new(0.0, 0.0, 200.0, 200.0),
        butter,
        CardStyle {
            shape: CardShape::Ellipse,
            ..CardStyle::card()
        },
    ));
    board.insert(make_card(
        "c-diamond",
        Rect::new(260.0, 0.0, 200.0, 200.0),
        CARD_FILL_NONE,
        CardStyle {
            shape: CardShape::Diamond,
            stroke: Some(CardStroke::new(Oklch::new(0.62, 0.21, 25.0, 1.0), 3.0)),
            ..CardStyle::card()
        },
    ));

    // Corner (4, 4) is inside bounding box but outside the ellipse -> miss; center (100, 100) -> hit.
    click_select(&mut board, Vec2::new(4.0, 4.0));
    assert!(board.selection_overlay().selected_ids.is_empty());
    click_select(&mut board, Vec2::new(100.0, 100.0));
    assert_eq!(board.selection_overlay().selected_ids, vec!["c-ellipse"]);

    // Corner (264, 4) is outside the diamond -> miss; center (360, 100) -> hit.
    click_select(&mut board, Vec2::new(264.0, 4.0));
    assert!(board.selection_overlay().selected_ids.is_empty());
    click_select(&mut board, Vec2::new(360.0, 100.0));
    assert_eq!(board.selection_overlay().selected_ids, vec!["c-diamond"]);

    // Clear selection so selection handles don't add extra rects, then inspect GPU rect shader modes.
    click_select(&mut board, Vec2::new(700.0, 500.0));
    board.set_theme_dark(false);
    #[cfg(feature = "raster")]
    let cam = board.camera;
    let frame = board.prepare_frame(Vec2::new(800.0, 600.0));
    let modes: Vec<f32> = frame
        .rect_floats
        .chunks_exact(RECT_FLOATS_PER_INSTANCE)
        .map(|inst| inst[11])
        .collect();
    assert!(
        modes.iter().any(|&m| (m - 2.0).abs() < 1e-3),
        "expected filled ellipse mode 2.0, got {modes:?}"
    );
    assert!(
        modes.iter().any(|&m| (m - 5.0).abs() < 1e-3),
        "expected hollow diamond mode 5.0, got {modes:?}"
    );
    assert!(
        !modes.iter().any(|&m| (m - 4.0).abs() < 1e-3),
        "transparent diamond must not emit filled diamond mode 4.0, got {modes:?}"
    );

    #[cfg(feature = "raster")]
    {
        let png = render_frame_to_png(
            &frame,
            cam,
            RenderOptions {
                width: 320,
                height: 240,
                is_dark: false,
                show_grid: false,
            },
        );
        assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
    }
}

#[test]
fn loose_text_omits_card_surface_style() {
    let mut board = TestBoard::new("b-loose-style");
    let loose_id = board.insert(make_card(
        "loose",
        Rect::new(300.0, 0.0, 140.0, 40.0),
        CARD_FILL_DEFAULT,
        CardStyle::loose(TextSizing::AutoWidth),
    ));
    click_select(&mut board, Vec2::new(320.0, 16.0));
    assert_eq!(board.selection_overlay().selected_ids, vec!["loose"]);
    assert!(board.selection_overlay().active_card_style.is_none());
    assert!(matches!(
        board.node(&loose_id).kind,
        NodeKind::Card {
            style: CardStyle {
                chrome: CardChrome::Loose,
                ..
            },
            ..
        }
    ));
}

#[test]
fn selection_card_style_projects_and_mutates_with_undo() {
    let mut board = TestBoard::new("b-card-style");
    board.insert(make_card(
        "c1",
        Rect::new(0.0, 0.0, 200.0, 140.0),
        CARD_FILL_DEFAULT,
        CardStyle::card(),
    ));

    click_select(&mut board, Vec2::new(100.0, 70.0));
    let before = board.selection_overlay().active_card_style.unwrap();
    assert_eq!(before.shape, PropertyState::Same(CardShape::Rect));
    assert_eq!(before.stroke_width, PropertyState::Same(0.0));

    let coral = CARD_FILL_PRESETS
        .iter()
        .find(|p| p.id == "coral")
        .unwrap()
        .light;
    board.set_selection_card_fill(coral);
    board.set_selection_card_shape(CardShape::Ellipse);
    board.set_selection_card_stroke(Oklch::new(0.62, 0.21, 25.0, 1.0), 3.0);

    let after = board.selection_overlay().active_card_style.unwrap();
    assert_eq!(after.shape, PropertyState::Same(CardShape::Ellipse));
    assert_eq!(after.stroke_width, PropertyState::Same(3.0));
    assert_eq!(after.fill, PropertyState::Same(coral));

    board.set_selection_card_stroke(CARD_FILL_NONE, 0.0);
    assert_eq!(
        board
            .selection_overlay()
            .active_card_style
            .unwrap()
            .stroke_width,
        PropertyState::Same(0.0)
    );
    assert!(board.undo());
    assert_eq!(
        board
            .selection_overlay()
            .active_card_style
            .unwrap()
            .stroke_width,
        PropertyState::Same(3.0)
    );
}

#[test]
fn selection_vertical_align_projects_mutates_and_undoes() {
    let mut board = TestBoard::new("b-valign-sel");
    board.insert(make_card(
        "c1",
        Rect::new(0.0, 0.0, 200.0, 140.0),
        CARD_FILL_DEFAULT,
        CardStyle::card(),
    ));

    click_select(&mut board, Vec2::new(100.0, 70.0));
    assert_eq!(
        board
            .selection_overlay()
            .active_card_style
            .unwrap()
            .vertical_align,
        PropertyState::Same(TextVerticalAlign::Top)
    );

    board.set_selection_vertical_align(TextVerticalAlign::Middle);
    assert_eq!(
        board
            .selection_overlay()
            .active_card_style
            .unwrap()
            .vertical_align,
        PropertyState::Same(TextVerticalAlign::Middle)
    );

    board.set_selection_vertical_align(TextVerticalAlign::Bottom);
    assert_eq!(
        board
            .selection_overlay()
            .active_card_style
            .unwrap()
            .vertical_align,
        PropertyState::Same(TextVerticalAlign::Bottom)
    );
    assert!(board.undo());
    assert_eq!(
        board
            .selection_overlay()
            .active_card_style
            .unwrap()
            .vertical_align,
        PropertyState::Same(TextVerticalAlign::Middle)
    );
}

#[test]
fn edit_session_carries_theme_resolved_fill_for_colored_card() {
    let mut board = TestBoard::new("b-edit-fill");
    let coral = CARD_FILL_PRESETS
        .iter()
        .find(|p| p.id == "coral")
        .unwrap()
        .light;
    board.insert(make_card(
        "c1",
        Rect::new(0.0, 0.0, 200.0, 140.0),
        coral,
        CardStyle::card(),
    ));
    board.set_theme_dark(true);
    let session = board.begin_editing_at(Vec2::new(100.0, 70.0)).unwrap();
    let resolved = session.fill.unwrap();
    assert!(
        resolved.l < 0.4,
        "dark mode fill should be adapted dark, got {resolved:?}"
    );
}

#[test]
fn middle_vertical_align_centers_short_pills_tall_shapes_narrow_boxes_and_links() {
    use canvas_layout::card_vertical_offset;

    let pill_style = CardStyle {
        sizing: TextSizing::Fixed,
        align: TextAlign::Center,
        vertical_align: TextVerticalAlign::Middle,
        ..CardStyle::card()
    };
    let pill_layout = canvas_layout::layout_card_styled("LM layer 1", 144.0, &pill_style);
    let pill_dy = card_vertical_offset(&pill_style, 32.0, pill_layout.content_height);
    let run = pill_layout.runs.first().expect("pill run");
    let shifted_top = run.y + pill_dy;
    assert!(
        shifted_top > 2.0 && shifted_top + run.height < 30.0,
        "short 32px pill text should sit vertically centered inside [0,32], got top={shifted_top} h={}",
        run.height
    );

    let ellipse_style = CardStyle {
        sizing: TextSizing::Fixed,
        shape: CardShape::Ellipse,
        align: TextAlign::Center,
        vertical_align: TextVerticalAlign::Middle,
        ..CardStyle::card()
    };
    let ellipse_layout = canvas_layout::layout_card_styled("Decision", 200.0, &ellipse_style);
    let ellipse_dy = card_vertical_offset(&ellipse_style, 140.0, ellipse_layout.content_height);
    assert!(
        ellipse_dy > 20.0,
        "tall 140px ellipse text should shift down toward vertical center, got dy={ellipse_dy}"
    );

    let narrow_layout = canvas_layout::layout_card_styled("Hi", 80.0, &ellipse_style);
    let narrow_run = narrow_layout.runs.first().expect("narrow run");
    let narrow_mid_x = narrow_run.x + narrow_run.width * 0.5;
    assert!(
        (narrow_mid_x - 40.0).abs() < 6.0,
        "narrow 80px centered shape should center near x=40, got mid_x={narrow_mid_x}"
    );

    let mut board = TestBoard::new("b-valign-link");
    board.insert(make_card(
        "el1",
        Rect::new(0.0, 0.0, 220.0, 160.0),
        CARD_FILL_DEFAULT,
        ellipse_style,
    ));
    board.sync.apply_local_text_splice(
        "card:el1",
        &canvas_sync::Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: "[Paper](https://arxiv.org/abs/1234.5678)".to_owned(),
        },
    );
    assert_eq!(
        board.hit_test_link_at(Vec2::new(110.0, 80.0)).as_deref(),
        Some("https://arxiv.org/abs/1234.5678"),
        "clicking vertical center of middle-aligned ellipse should hit the link"
    );
    assert_eq!(
        board.hit_test_link_at(Vec2::new(110.0, 22.0)),
        None,
        "top padding area should no longer hit the centered link"
    );
}
