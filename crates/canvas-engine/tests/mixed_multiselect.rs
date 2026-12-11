#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    reason = "integration test assertions"
)]

mod common;

use canvas_engine::{ActionId, PropertyState, ToolMode};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    CardChrome, CardStyle, Command, ConnectorCap, ConnectorEndpoint, ConnectorRouting,
    InkPointDelta, InkStroke, Node, NodeId, NodeKind, TextAlign, TextFont, TextSizing,
};
use common::{TestBoard, VP, sample};

fn draw_styled_ink(board: &mut TestBoard, y: f64, color: Oklch, width: f32) -> NodeId {
    let n = board.doc().nodes.len() + 1;
    let pt = InkPointDelta::new(40.0, 0.0, 8, 0.5, 0.0, 0.0);
    board.insert(Node::new(
        NodeId(format!("ink-{n}")),
        Rect::new(20.0, y - 5.0, 80.0, 10.0),
        format!("a{n:06}"),
        NodeKind::Ink(InkStroke::new(
            Vec2::new(20.0, y),
            100,
            color,
            width,
            vec![pt, pt],
        )),
    ))
}

fn add_filled_section(board: &mut TestBoard, x: f64, title: &str, fill: Oklch) -> NodeId {
    let n = board.doc().nodes.len() + 1;
    board.insert(Node::new(
        NodeId(format!("sec-{n}")),
        Rect::new(x, 20.0, 300.0, 220.0),
        format!("a{n:06}"),
        NodeKind::section(title, fill),
    ))
}

fn add_styled_connector(
    board: &mut TestBoard,
    y: f64,
    color: Oklch,
    width: f32,
    caps: (ConnectorCap, ConnectorCap),
) -> NodeId {
    let n = board.doc().nodes.len() + 1;
    board.insert(Node::new(
        NodeId(format!("conn-{n}")),
        Rect::new(40.0, y, 160.0, 10.0),
        format!("a{n:06}"),
        NodeKind::Connector {
            start: ConnectorEndpoint::free(Vec2::new(40.0, y)),
            end: ConnectorEndpoint::free(Vec2::new(200.0, y)),
            color,
            width,
            start_cap: caps.0,
            end_cap: caps.1,
            routing: ConnectorRouting::Elbow,
            label: None,
        },
    ))
}

fn setup_heterogeneous_cards() -> (TestBoard, NodeId, NodeId) {
    let mut board = TestBoard::new("mixed-text");
    let c1 = board.add_card(Rect::new(40.0, 40.0, 220.0, 130.0), "Alpha");
    let c2 = board.add_card(Rect::new(300.0, 40.0, 220.0, 130.0), "Beta");
    board.selection.clear();
    board.selection.insert(c2.clone());
    board.set_selection_font(TextFont::Mono);
    board.set_selection_align(TextAlign::Right);
    board.adjust_selection_font_size(6.0);
    board.selection.insert(c1.clone());
    (board, c1, c2)
}

fn add_loose_text(
    board: &mut TestBoard,
    bounds: Rect,
    sizing: TextSizing,
    align: TextAlign,
    text: &str,
) -> NodeId {
    board.add_styled_card(
        bounds,
        text,
        CardStyle {
            chrome: CardChrome::Loose,
            sizing,
            align,
            ..CardStyle::loose(sizing)
        },
    )
}

#[test]
fn single_and_homogeneous_text_selection_report_same() {
    let mut board = TestBoard::new("same-text");
    let c1 = board.add_card(Rect::new(40.0, 40.0, 220.0, 130.0), "Alpha");
    let c2 = board.add_card(Rect::new(300.0, 40.0, 220.0, 130.0), "Beta");

    board.selection.clear();
    board.selection.insert(c1);
    let single = board.selection_overlay().active_text_style.unwrap();
    assert_eq!(single.font, PropertyState::Same(TextFont::Serif));
    assert_eq!(single.align, PropertyState::Same(TextAlign::Left));
    assert_eq!(single.base_font_size, PropertyState::Same(16.0));

    board.selection.insert(c2);
    assert_eq!(board.selection_overlay().active_text_style.unwrap(), single);
}

#[test]
fn heterogeneous_text_selection_projects_mixed_and_null_json() {
    let (board, _, _) = setup_heterogeneous_cards();
    let mixed = board.selection_overlay().active_text_style.unwrap();
    assert_eq!(mixed.font, PropertyState::Mixed);
    assert_eq!(mixed.align, PropertyState::Mixed);
    assert_eq!(mixed.base_font_size, PropertyState::Mixed);
    assert!(!mixed.sizing.is_mixed());

    let json = serde_json::to_value(board.selection_overlay()).unwrap();
    let text_json = &json["active_text_style"];
    assert!(text_json["font"].is_null());
    assert!(text_json["align"].is_null());
    assert!(text_json["base_font_size"].is_null());
    assert_eq!(text_json["sizing"], "auto_height");
}

#[test]
fn applying_text_style_while_mixed_unifies_atomically_with_single_undo() {
    let (mut board, _, _) = setup_heterogeneous_cards();

    board.set_selection_font(TextFont::Sans);
    let after_font = board.selection_overlay().active_text_style.unwrap();
    assert_eq!(after_font.font, PropertyState::Same(TextFont::Sans));
    assert_eq!(after_font.align, PropertyState::Mixed);
    assert!(board.undo());
    assert_eq!(
        board.selection_overlay().active_text_style.unwrap().font,
        PropertyState::Mixed
    );

    board.set_selection_align(TextAlign::Center);
    assert_eq!(
        board.selection_overlay().active_text_style.unwrap().align,
        PropertyState::Same(TextAlign::Center)
    );
}

#[test]
fn ink_and_section_multiselect_handle_achromatic_and_mixed_colors() {
    let mut board = TestBoard::new("mixed-ink-section");
    let black = Oklch::new(0.18, 0.0, 0.0, 1.0);
    let black_alt = Oklch::new(0.18, 0.0, 240.0, 1.0);
    let red = Oklch::new(0.62, 0.21, 25.0, 1.0);
    let blue = Oklch::new(0.55, 0.18, 255.0, 1.0);

    let i1 = draw_styled_ink(&mut board, 40.0, black, 3.0);
    let i2 = draw_styled_ink(&mut board, 80.0, black_alt, 3.0);
    let i3 = draw_styled_ink(&mut board, 120.0, red, 7.0);

    board.selection.clear();
    board.selection.insert(i1);
    board.selection.insert(i2);
    let same = board.selection_overlay().active_ink_style.unwrap();
    assert!(!same.color.is_mixed());
    assert_eq!(same.base_width, PropertyState::Same(3.0));

    board.selection.insert(i3);
    let mixed = board.selection_overlay().active_ink_style.unwrap();
    assert_eq!(mixed.color, PropertyState::Mixed);
    assert_eq!(mixed.base_width, PropertyState::Mixed);

    board.set_selection_ink_color(blue);
    assert_eq!(
        board.selection_overlay().active_ink_style.unwrap().color,
        PropertyState::Same(blue)
    );
    assert!(board.undo());
    assert_eq!(
        board.selection_overlay().active_ink_style.unwrap().color,
        PropertyState::Mixed
    );

    let s1 = add_filled_section(&mut board, 20.0, "A", Oklch::new(0.62, 0.21, 25.0, 0.16));
    let s2 = add_filled_section(&mut board, 360.0, "B", Oklch::new(0.55, 0.18, 255.0, 0.16));
    board.selection.clear();
    board.selection.insert(s1);
    board.selection.insert(s2);
    assert_eq!(
        board.selection_overlay().active_section_style.unwrap().fill,
        PropertyState::Mixed
    );
    board.set_selection_section_fill(red);
    assert_eq!(
        board.selection_overlay().active_section_style.unwrap().fill,
        PropertyState::Same(Oklch::new(red.l, red.c, red.h, 0.16))
    );
}

#[test]
fn connector_multiselect_projects_mixed_and_unifies_caps() {
    let mut board = TestBoard::new("mixed-connectors");
    let black = Oklch::new(0.18, 0.0, 0.0, 1.0);
    let red = Oklch::new(0.62, 0.21, 25.0, 1.0);

    let k1 = add_styled_connector(
        &mut board,
        200.0,
        black,
        2.5,
        (ConnectorCap::None, ConnectorCap::Arrow),
    );
    let k2 = add_styled_connector(
        &mut board,
        240.0,
        red,
        5.0,
        (ConnectorCap::Arrow, ConnectorCap::Arrow),
    );
    board.selection.clear();
    board.selection.insert(k1);
    board.selection.insert(k2);

    let mixed = board.selection_overlay().active_connector_style.unwrap();
    assert_eq!(mixed.color, PropertyState::Mixed);
    assert_eq!(mixed.width, PropertyState::Mixed);
    assert_eq!(mixed.start_cap, PropertyState::Mixed);
    assert_eq!(mixed.end_cap, PropertyState::Same(ConnectorCap::Arrow));

    board.cycle_selection_connector_caps();
    let unified = board.selection_overlay().active_connector_style.unwrap();
    assert_eq!(unified.start_cap, PropertyState::Same(ConnectorCap::None));
    assert_eq!(unified.end_cap, PropertyState::Same(ConnectorCap::Arrow));

    board.set_selection_connector_caps(ConnectorCap::Arrow, ConnectorCap::Arrow);
    let both = board.selection_overlay().active_connector_style.unwrap();
    assert_eq!(both.start_cap, PropertyState::Same(ConnectorCap::Arrow));
    assert_eq!(both.end_cap, PropertyState::Same(ConnectorCap::Arrow));
    assert!(board.undo());
    assert_eq!(
        board
            .selection_overlay()
            .active_connector_style
            .unwrap()
            .start_cap,
        PropertyState::Same(ConnectorCap::None)
    );
}

#[test]
fn mixed_type_selection_groups_and_sections_target_correctly() {
    let mut board = TestBoard::new("mixed-kinds-group");
    let c1 = board.add_card(Rect::new(40.0, 40.0, 200.0, 130.0), "One");
    let c2 = board.add_card(Rect::new(280.0, 40.0, 200.0, 130.0), "Two");
    board.selection.clear();
    board.selection.insert(c2.clone());
    board.set_selection_font(TextFont::Sketch);

    board.set_tool_mode(ToolMode::Ink);
    board.pointer_down_unified(sample(50.0, 260.0, 10), 0, false);
    board.pointer_move_unified(&[sample(150.0, 260.0, 20)], 0);
    board.pointer_up_unified(sample(150.0, 260.0, 30));
    let ink_id = board
        .doc()
        .nodes
        .keys()
        .find(|id| id.0.starts_with("ink-"))
        .unwrap()
        .clone();

    board.set_tool_mode(ToolMode::Select);
    board.selection.clear();
    board.selection.insert(c1);
    board.selection.insert(c2);
    board.selection.insert(ink_id);

    let overlay = board.selection_overlay();
    assert_eq!(
        overlay.active_text_style.unwrap().font,
        PropertyState::Mixed
    );
    assert!(overlay.active_ink_style.is_some());
    assert!(overlay.active_section_style.is_none());

    let _ = board.run_action(ActionId::GroupSelection, VP);
    assert_eq!(board.selection.len(), 1);
    assert_eq!(
        board.selection_overlay().active_text_style.unwrap().font,
        PropertyState::Mixed
    );
    board.set_selection_font(TextFont::Rounded);
    assert_eq!(
        board.selection_overlay().active_text_style.unwrap().font,
        PropertyState::Same(TextFont::Rounded)
    );

    let sec_id = add_filled_section(
        &mut board,
        600.0,
        "Zone",
        Oklch::new(0.55, 0.18, 255.0, 0.16),
    );
    let inside = board.add_card(Rect::new(620.0, 60.0, 180.0, 130.0), "Child");
    let reparented = board.node(&inside).clone().with_parent(sec_id.clone());
    board.dispatch(&Command::update(vec![reparented])).unwrap();
    board.selection.clear();
    board.selection.insert(sec_id);
    let sec_overlay = board.selection_overlay();
    assert!(sec_overlay.active_section_style.is_some());
    assert!(sec_overlay.active_text_style.is_none());
}

#[test]
fn set_selected_text_sizing_transitions_bounds_cleanly_without_jumps() {
    let mut board = TestBoard::new("sizing-transitions");
    let text = "Typography and sizing modes on the infinite canvas";
    let id = add_loose_text(
        &mut board,
        Rect::new(100.0, 100.0, 80.0, 22.0),
        TextSizing::AutoWidth,
        TextAlign::Left,
        text,
    );
    board.selection.clear();
    board.selection.insert(id.clone());

    let before_box = board.selection_overlay().selection_box.unwrap();
    let (auto_w, auto_h) = (before_box.width, before_box.height);
    assert!(auto_w > 200.0);

    // AutoWidth -> AutoHeight freezes current rendered width & height with zero jump.
    board.set_selected_text_sizing(TextSizing::AutoHeight);
    assert!((board.bounds(&id).width - auto_w).abs() < 0.5);
    assert!((board.bounds(&id).height - auto_h).abs() < 0.5);

    // AutoHeight -> Fixed freezes current rendered bounds.
    board.set_selected_text_sizing(TextSizing::Fixed);
    assert!((board.bounds(&id).width - auto_w).abs() < 0.5);
    assert!((board.bounds(&id).height - auto_h).abs() < 0.5);

    // Shrink Fixed width & inflate Fixed height artificially, then switch Fixed -> AutoHeight:
    // width stays narrow, height recomputes to wrapped multi-line height (NOT stale 400px!).
    let mut manual = board.node(&id).clone();
    manual.bounds.width = 160.0;
    manual.bounds.height = 400.0;
    board.dispatch(&Command::update(vec![manual])).unwrap();
    board.set_selected_text_sizing(TextSizing::AutoHeight);
    let wrapped = board.bounds(&id);
    assert!((wrapped.width - 160.0).abs() < 0.5);
    assert!(wrapped.height > auto_h * 1.5);
    assert!(wrapped.height < 250.0);

    // AutoHeight -> AutoWidth expands back to intrinsic unwrapped width and single-line height.
    board.set_selected_text_sizing(TextSizing::AutoWidth);
    let unwrapped = board.bounds(&id);
    assert!((unwrapped.width - auto_w).abs() < 0.5);
    assert!((unwrapped.height - auto_h).abs() < 0.5);
}

#[test]
fn set_selected_text_sizing_projects_mixed_unifies_atomically_and_preserves_alignment_anchor() {
    let mut board = TestBoard::new("sizing-mixed");
    let c1 = add_loose_text(
        &mut board,
        Rect::new(200.0, 100.0, 140.0, 80.0),
        TextSizing::AutoHeight,
        TextAlign::Center,
        "Centered headline text",
    );
    let c2 = add_loose_text(
        &mut board,
        Rect::new(400.0, 100.0, 140.0, 80.0),
        TextSizing::Fixed,
        TextAlign::Left,
        "Fixed box text",
    );

    let c1_center_before = board.bounds(&c1).x + board.bounds(&c1).width * 0.5;

    board.selection.clear();
    board.selection.insert(c1.clone());
    board.selection.insert(c2);

    let mixed = board.selection_overlay().active_text_style.unwrap();
    assert_eq!(mixed.sizing, PropertyState::Mixed);
    let json = serde_json::to_value(board.selection_overlay()).unwrap();
    assert!(json["active_text_style"]["sizing"].is_null());

    // Unify mixed selection to AutoWidth atomically; centered c1 keeps its horizontal center.
    board.set_selected_text_sizing(TextSizing::AutoWidth);
    assert_eq!(
        board.selection_overlay().active_text_style.unwrap().sizing,
        PropertyState::Same(TextSizing::AutoWidth)
    );
    let c1_center_after = board.bounds(&c1).x + board.bounds(&c1).width * 0.5;
    assert!((c1_center_after - c1_center_before).abs() < 0.5);

    // Single undo restores both heterogeneous sizing modes and original bounds.
    assert!(board.undo());
    assert_eq!(
        board.selection_overlay().active_text_style.unwrap().sizing,
        PropertyState::Mixed
    );
}
