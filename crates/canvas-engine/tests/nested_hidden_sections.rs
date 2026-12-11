mod common;

use canvas_engine::{PropertyState, ToolMode};
use canvas_math::{Rect, Vec2};
use canvas_schema::{Command, NodeKind};
use common::{TestBoard, VP, make_media, make_section_titled};

#[test]
fn nested_sections_stack_outermost_to_innermost_and_hit_innermost_first() {
    let mut board = TestBoard::new("nested-sec");
    // Intentionally give outer a HIGHER z_order than inner to prove ancestor depth wins!
    let outer_id = board.add_section(
        "sec-outer",
        Rect::new(0.0, 0.0, 800.0, 600.0),
        "sec-outer",
        "z999",
    );
    let inner_id = board.insert(
        make_section_titled(
            "sec-inner",
            Rect::new(100.0, 100.0, 400.0, 300.0),
            "sec-inner",
            "z001",
        )
        .with_parent(outer_id.clone()),
    );

    let visible = board.visible_sections(VP);
    assert_eq!(visible.len(), 2);
    assert_eq!(visible[0].node_id, "sec-outer");
    assert_eq!(visible[1].node_id, "sec-inner");

    // Clicking inside the empty inner section selects the inner section, not outer!
    board.set_tool_mode(ToolMode::Select);
    board.select_pointer_down(Vec2::new(250.0, 250.0), false);
    assert!(board.selection.contains(&inner_id));
    assert!(!board.selection.contains(&outer_id));
    board.select_pointer_up(Vec2::new(250.0, 250.0));
}

#[test]
fn hidden_section_masks_descendants_from_render_and_hit_test_while_keeping_layout_bounds() {
    let mut board = TestBoard::new("hidden-sec");
    let orig_bounds = Rect::new(50.0, 50.0, 500.0, 400.0);
    let sec_id = board.add_section("sec-mask", orig_bounds, "sec-mask", "0a");
    let card_id = board.add_card(Rect::new(120.0, 140.0, 200.0, 100.0), "Secret note");
    let card = board.node(&card_id).clone().with_parent(sec_id.clone());
    board.dispatch(&Command::update(vec![card])).unwrap();

    board.insert(
        make_media("sec-img", Rect::new(340.0, 140.0, 120.0, 90.0), "a2", false)
            .with_parent(sec_id.clone()),
    );

    let _ = board.prepare_frame(VP);
    assert!(!board.scratch().image_quad_floats().is_empty());

    board.selection.clear();
    board.selection.insert(sec_id.clone());
    board.set_selection_section_hidden(true);

    assert_eq!(
        board
            .selection_overlay()
            .active_section_style
            .unwrap()
            .is_hidden,
        PropertyState::Same(true)
    );
    assert_eq!(board.bounds(&sec_id), orig_bounds);

    board.selection.clear();
    board.set_tool_mode(ToolMode::Select);
    board.select_pointer_down(Vec2::new(200.0, 180.0), false);
    assert!(board.selection.contains(&sec_id));
    assert!(!board.selection.contains(&card_id));
    board.select_pointer_up(Vec2::new(200.0, 180.0));

    let _ = board.prepare_frame(VP);
    assert!(board.scratch().image_quad_floats().is_empty());
    assert!(!board.scratch().rect_floats().is_empty());

    board.set_selection_section_hidden(false);
    let _ = board.prepare_frame(VP);
    assert!(!board.scratch().image_quad_floats().is_empty());
    board.selection.clear();
    board.select_pointer_down(Vec2::new(200.0, 180.0), false);
    assert!(board.selection.contains(&card_id));
    board.select_pointer_up(Vec2::new(200.0, 180.0));
}

#[test]
fn legacy_section_json_defaults_to_visible() {
    let legacy = r#"{"type":"section","title":"Old","fill":{"l":0.6,"c":0.0,"h":0.0,"a":0.14}}"#;
    let parsed: NodeKind = serde_json::from_str(legacy).unwrap();
    assert!(matches!(
        parsed,
        NodeKind::Section {
            is_hidden: false,
            ..
        }
    ));
}
