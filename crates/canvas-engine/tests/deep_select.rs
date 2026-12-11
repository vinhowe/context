#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "integration test assertions"
)]

mod common;

use canvas_engine::{MOD_ALT, MOD_PRIMARY, MOD_SHIFT};
use canvas_math::{Rect, Vec2};
use canvas_schema::NodeId;
use common::{TestBoard, VP, sample_p};

fn click(board: &mut TestBoard, x: f64, y: f64, mods: u8) {
    board.pointer_down_unified(sample_p(x, y, 100, 0.5), mods, false);
    board.pointer_up_unified(sample_p(x, y, 105, 0.5));
}

fn drag(board: &mut TestBoard, from: (f64, f64), to: (f64, f64), down_mods: u8, move_mods: u8) {
    board.pointer_down_unified(sample_p(from.0, from.1, 100, 0.5), down_mods, false);
    board.pointer_move_unified(&[sample_p(to.0, to.1, 110, 0.5)], move_mods);
    board.pointer_up_unified(sample_p(to.0, to.1, 120, 0.5));
}

struct NestedFixture {
    board: TestBoard,
    outer: NodeId,
    inner: NodeId,
    card_a: NodeId,
    card_b: NodeId,
    card_c: NodeId,
}

fn setup_nested_groups() -> NestedFixture {
    let mut board = TestBoard::new("deep-select-nested");
    let card_a = board.add_card(Rect::new(100.0, 100.0, 120.0, 80.0), "Alpha");
    let card_b = board.add_card(Rect::new(260.0, 100.0, 120.0, 80.0), "Beta");
    let card_c = board.add_card(Rect::new(420.0, 100.0, 120.0, 80.0), "Gamma");
    let inner = board.group(&[&card_a, &card_b]);
    let outer = board.group(&[&inner, &card_c]);
    board.selection.clear();
    NestedFixture {
        board,
        outer,
        inner,
        card_a,
        card_b,
        card_c,
    }
}

fn assert_near(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() < 1e-3,
        "expected {actual} to be near {expected}"
    );
}

#[test]
fn cmd_click_selects_leaf_in_single_and_nested_groups() {
    let mut fx = setup_nested_groups();

    click(&mut fx.board, 150.0, 140.0, 0);
    assert_eq!(fx.board.selection.len(), 1);
    assert!(fx.board.selection.contains(&fx.outer));

    fx.board.selection.clear();
    click(&mut fx.board, 150.0, 140.0, MOD_ALT);
    assert_eq!(fx.board.selection.len(), 1);
    assert!(fx.board.selection.contains(&fx.outer));

    click(&mut fx.board, 150.0, 140.0, MOD_PRIMARY);
    assert_eq!(fx.board.selection.len(), 1);
    assert!(fx.board.selection.contains(&fx.card_a));

    click(&mut fx.board, 300.0, 140.0, 0);
    assert_eq!(fx.board.selection.len(), 1);
    assert!(fx.board.selection.contains(&fx.card_b));

    click(&mut fx.board, 20.0, 20.0, 0);
    assert!(fx.board.selection.is_empty());
    click(&mut fx.board, 150.0, 140.0, 0);
    assert!(fx.board.selection.contains(&fx.outer));
}

#[test]
fn cmd_click_and_drag_moves_leaf_and_updates_parent_group_bounds() {
    let mut fx = setup_nested_groups();
    fx.board.selection.insert(fx.outer.clone());
    let b_before = fx.board.bounds(&fx.card_b);
    let c_before = fx.board.bounds(&fx.card_c);
    let inner_before = fx.board.bounds(&fx.inner);
    let outer_before = fx.board.bounds(&fx.outer);

    drag(
        &mut fx.board,
        (104.0, 104.0),
        (104.0, 304.0),
        MOD_PRIMARY,
        MOD_PRIMARY | MOD_SHIFT,
    );
    assert!(fx.board.selection.contains(&fx.card_a));

    let a_after = fx.board.node(&fx.card_a);
    assert_near(a_after.bounds.y, 300.0);
    assert_eq!(a_after.parent, Some(fx.inner.clone()));
    assert_eq!(fx.board.bounds(&fx.card_b), b_before);
    assert_eq!(fx.board.bounds(&fx.card_c), c_before);

    assert_near(fx.board.bounds(&fx.inner).height, 280.0);
    assert_near(fx.board.bounds(&fx.outer).height, 280.0);

    fx.board.selection.clear();
    fx.board.selection.insert(fx.outer.clone());
    assert_near(
        fx.board.selection_overlay().selection_box.unwrap().height,
        280.0,
    );

    assert!(fx.board.undo());
    assert_near(fx.board.bounds(&fx.card_a).y, 100.0);
    assert_eq!(fx.board.bounds(&fx.inner), inner_before);
    assert_eq!(fx.board.bounds(&fx.outer), outer_before);
    assert!(fx.board.check_invariants().is_ok());
}

#[test]
fn cmd_shift_click_toggles_and_adds_leaves_across_groups() {
    let mut board = TestBoard::new("deep-select-cross-group");
    let card_a = board.add_card(Rect::new(80.0, 80.0, 100.0, 80.0), "A");
    let card_b = board.add_card(Rect::new(200.0, 80.0, 100.0, 80.0), "B");
    let card_c = board.add_card(Rect::new(80.0, 240.0, 100.0, 80.0), "C");
    let card_d = board.add_card(Rect::new(200.0, 240.0, 100.0, 80.0), "D");
    let card_e = board.add_card(Rect::new(400.0, 80.0, 100.0, 80.0), "E");

    let _grp1 = board.group(&[&card_a, &card_b]);
    let _grp2 = board.group(&[&card_c, &card_d]);
    board.selection.clear();

    click(&mut board, 440.0, 110.0, 0);
    click(&mut board, 120.0, 110.0, MOD_PRIMARY | MOD_SHIFT);
    click(&mut board, 120.0, 270.0, MOD_PRIMARY | MOD_SHIFT);
    assert_eq!(board.selection.len(), 3);
    assert!(
        [&card_a, &card_c, &card_e]
            .into_iter()
            .all(|id| board.selection.contains(id))
    );

    click(&mut board, 120.0, 110.0, MOD_PRIMARY | MOD_SHIFT);
    assert_eq!(board.selection.len(), 2);
    assert!(!board.selection.contains(&card_a));

    let d_before = board.bounds(&card_d);
    drag(&mut board, (120.0, 270.0), (170.0, 270.0), 0, MOD_SHIFT);
    assert_near(board.bounds(&card_c).x, 130.0);
    assert_near(board.bounds(&card_e).x, 450.0);
    assert_eq!(board.bounds(&card_d), d_before);
}

#[test]
fn cmd_shift_click_child_replaces_selected_ancestor_group() {
    let mut fx = setup_nested_groups();
    fx.board.selection.insert(fx.outer.clone());
    click(&mut fx.board, 150.0, 140.0, MOD_PRIMARY | MOD_SHIFT);
    assert_eq!(fx.board.selection.len(), 1);
    assert!(fx.board.selection.contains(&fx.card_a));
    assert!(!fx.board.selection.contains(&fx.outer));
}

#[test]
fn cmd_click_inside_section_and_group_selects_leaf_and_empty_clears() {
    let mut board = TestBoard::new("deep-select-section");
    let card_a = board.add_card(Rect::new(120.0, 120.0, 100.0, 80.0), "S-A");
    let card_b = board.add_card(Rect::new(260.0, 120.0, 100.0, 80.0), "S-B");
    let grp = board.group(&[&card_a, &card_b]);

    assert!(board.press_key("S", "KeyS", MOD_SHIFT, 20, VP).handled);
    drag(&mut board, (80.0, 80.0), (520.0, 360.0), 0, 0);
    let sec = board.selection.iter().next().unwrap().clone();
    assert_eq!(board.node(&grp).parent, Some(sec));

    board.selection.clear();
    click(&mut board, 160.0, 150.0, 0);
    assert!(board.selection.contains(&grp));

    click(&mut board, 160.0, 150.0, MOD_PRIMARY);
    assert_eq!(board.selection.len(), 1);
    assert!(board.selection.contains(&card_a));

    click(&mut board, 450.0, 300.0, MOD_PRIMARY);
    assert!(board.selection.is_empty());
}

#[test]
fn cmd_marquee_deep_selects_and_cmd_hover_highlights_leaf() {
    let mut fx = setup_nested_groups();

    fx.board
        .pointer_hover_unified_mods(Vec2::new(150.0, 140.0), 0);
    assert!((fx.board.selection_overlay().hover_box.unwrap().width - 440.0).abs() < 1e-3);

    fx.board
        .pointer_hover_unified_mods(Vec2::new(150.0, 140.0), MOD_PRIMARY);
    assert!((fx.board.selection_overlay().hover_box.unwrap().width - 120.0).abs() < 1e-3);

    fx.board.selection.insert(fx.outer.clone());
    fx.board
        .pointer_hover_unified_mods(Vec2::new(102.0, 140.0), MOD_PRIMARY);
    let overlay = fx.board.selection_overlay();
    assert!((overlay.hover_box.unwrap().width - 120.0).abs() < 1e-3);
    assert_eq!(overlay.hover_cursor, "default");

    fx.board.selection.clear();
    drag(&mut fx.board, (90.0, 90.0), (390.0, 190.0), 0, 0);
    assert_eq!(fx.board.selection.len(), 1);
    assert!(fx.board.selection.contains(&fx.outer));

    drag(
        &mut fx.board,
        (90.0, 90.0),
        (390.0, 190.0),
        MOD_PRIMARY,
        MOD_PRIMARY,
    );
    assert_eq!(fx.board.selection.len(), 2);
    assert!(fx.board.selection.contains(&fx.card_a));
    assert!(fx.board.selection.contains(&fx.card_b));
}

#[test]
fn double_click_drill_in_still_steps_through_nested_groups() {
    let mut fx = setup_nested_groups();

    assert!(fx.board.begin_editing_at(Vec2::new(150.0, 140.0)).is_none());
    assert_eq!(fx.board.selection.len(), 1);
    assert!(fx.board.selection.contains(&fx.inner));

    assert!(fx.board.begin_editing_at(Vec2::new(150.0, 140.0)).is_none());
    assert_eq!(fx.board.selection.len(), 1);
    assert!(fx.board.selection.contains(&fx.card_a));

    assert!(fx.board.begin_editing_at(Vec2::new(150.0, 140.0)).is_some());
    fx.board.end_editing();
}
