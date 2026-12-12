#![allow(clippy::unwrap_used, reason = "integration test assertions")]

mod common;

use canvas_engine::{InputModality, ResizeHandle, ToolMode, ToolState};
use canvas_math::{Rect, Vec2};
use canvas_schema::{CardStyle, Command, NodeId, TextSizing};
use common::TestBoard;
use core::f64::consts::{FRAC_PI_2, FRAC_PI_4, PI, TAU};

fn create_fixed_card(board: &mut TestBoard, bounds: Rect, rotation_rad: f64) -> NodeId {
    let id = board.add_styled_card(
        bounds,
        "Hello",
        CardStyle {
            sizing: TextSizing::Fixed,
            ..CardStyle::default()
        },
    );
    if rotation_rad != 0.0 {
        let node = board.node(&id).clone().with_rotation(rotation_rad);
        board.dispatch(&Command::update(vec![node])).unwrap();
    }
    board.set_tool_mode(ToolMode::Select);
    board.selection.clear();
    board.selection.insert(id.clone());
    id
}

fn rotated_local_to_screen(b: Rect, rot: f64, local: Vec2) -> Vec2 {
    let center = Vec2::new(b.x + b.width * 0.5, b.y + b.height * 0.5);
    let rel = Vec2::new(local.x - b.width * 0.5, local.y - b.height * 0.5);
    let (s, c) = rot.sin_cos();
    center + Vec2::new(rel.x * c - rel.y * s, rel.x * s + rel.y * c)
}

fn drag_edge_and_assert(
    board: &mut TestBoard,
    grab: Vec2,
    target: Vec2,
    expected_handle: ResizeHandle,
    expected_cursor: &str,
) {
    board.update_hover_screen(grab);
    assert_eq!(board.selection_overlay().hover_cursor, expected_cursor);
    board.select_pointer_down(grab, false);
    assert!(matches!(
        board.tool,
        ToolState::Resizing(ref st) if st.handle == expected_handle
    ));
    assert_eq!(board.selection_overlay().hover_cursor, expected_cursor);
    board.select_pointer_move(target, false);
    board.select_pointer_up(target);
}

#[test]
fn selection_overlay_projects_only_four_corner_handles() {
    let mut board = TestBoard::new("corner-only-handles");
    let _id = create_fixed_card(&mut board, Rect::new(100.0, 100.0, 240.0, 140.0), 0.0);

    let fine_overlay = board.selection_overlay();
    let kinds: Vec<ResizeHandle> = fine_overlay.handles.iter().map(|h| h.kind).collect();
    assert_eq!(
        kinds,
        vec![
            ResizeHandle::Nw,
            ResizeHandle::Ne,
            ResizeHandle::Se,
            ResizeHandle::Sw,
        ]
    );
    assert!(fine_overlay.rotate_handle.is_none());

    board.set_input_modality(InputModality::Coarse);
    let rh = board.selection_overlay().rotate_handle.unwrap();
    assert!((rh.x - 220.0).abs() < 1e-4);
    assert!(rh.y > 240.0 + 20.0 && rh.y < 240.0 + 44.0);
}

#[test]
fn dragging_off_midpoint_along_horizontal_edges_resizes_and_sets_cursor() {
    let mut board = TestBoard::new("edge-drag-ew");
    let initial = Rect::new(100.0, 120.0, 240.0, 140.0);
    let id = create_fixed_card(&mut board, initial, 0.0);

    let east_pt = Vec2::new(initial.x + initial.width + 4.0, initial.y + 35.0);
    drag_edge_and_assert(
        &mut board,
        east_pt,
        Vec2::new(initial.x + initial.width + 60.0, east_pt.y),
        ResizeHandle::E,
        "ew-resize",
    );
    let after_e = board.bounds(&id);
    assert!((after_e.width - 300.0).abs() < 1e-4);
    assert!((after_e.height - initial.height).abs() < 1e-4);
    assert!((after_e.x - initial.x).abs() < 1e-4);

    let west_pt = Vec2::new(after_e.x, after_e.y + after_e.height * 0.75);
    drag_edge_and_assert(
        &mut board,
        west_pt,
        Vec2::new(after_e.x - 40.0, west_pt.y),
        ResizeHandle::W,
        "ew-resize",
    );
    let after_w = board.bounds(&id);
    assert!((after_w.x - (after_e.x - 40.0)).abs() < 1e-4);
    assert!((after_w.width - (after_e.width + 40.0)).abs() < 1e-4);
}

#[test]
fn dragging_off_midpoint_along_vertical_edges_resizes_and_sets_cursor() {
    let mut board = TestBoard::new("edge-drag-ns");
    let initial = Rect::new(100.0, 120.0, 240.0, 140.0);
    let id = create_fixed_card(&mut board, initial, 0.0);

    let south_pt = Vec2::new(initial.x + initial.width * 0.25, initial.y + initial.height);
    drag_edge_and_assert(
        &mut board,
        south_pt,
        Vec2::new(south_pt.x, south_pt.y + 50.0),
        ResizeHandle::S,
        "ns-resize",
    );
    let after_s = board.bounds(&id);
    assert!((after_s.height - (initial.height + 50.0)).abs() < 1e-4);

    let north_pt = Vec2::new(after_s.x + after_s.width * 0.75, after_s.y);
    drag_edge_and_assert(
        &mut board,
        north_pt,
        Vec2::new(north_pt.x, north_pt.y - 30.0),
        ResizeHandle::N,
        "ns-resize",
    );
    let after_n = board.bounds(&id);
    assert!((after_n.y - (after_s.y - 30.0)).abs() < 1e-4);
    assert!((after_n.height - (after_s.height + 30.0)).abs() < 1e-4);
}

#[test]
fn rotated_node_edge_hit_testing_resizes_and_rotates_cursors() {
    let mut board = TestBoard::new("rotated-edge-handles");
    let bounds = Rect::new(200.0, 200.0, 220.0, 120.0);

    let id90 = create_fixed_card(&mut board, bounds, FRAC_PI_2);
    let east_90 = rotated_local_to_screen(bounds, FRAC_PI_2, Vec2::new(bounds.width, 30.0));
    let north_90 = rotated_local_to_screen(bounds, FRAC_PI_2, Vec2::new(60.0, 0.0));
    board.update_hover_screen(north_90);
    assert_eq!(board.selection_overlay().hover_cursor, "ew-resize");

    drag_edge_and_assert(
        &mut board,
        east_90,
        Vec2::new(east_90.x, east_90.y + 50.0),
        ResizeHandle::E,
        "ns-resize",
    );
    let resized90 = board.bounds(&id90);
    assert!((resized90.width - (bounds.width + 50.0)).abs() < 1e-3);
    assert!((resized90.height - bounds.height).abs() < 1e-3);

    let _id45 = create_fixed_card(&mut board, bounds, FRAC_PI_4);
    for (local, cursor) in [
        (Vec2::new(bounds.width, 35.0), "nwse-resize"),
        (Vec2::new(60.0, 0.0), "nesw-resize"),
        (Vec2::new(0.0, 0.0), "ns-resize"),
    ] {
        board.update_hover_screen(rotated_local_to_screen(bounds, FRAC_PI_4, local));
        assert_eq!(board.selection_overlay().hover_cursor, cursor);
    }
}

#[test]
fn small_node_preserves_draggable_interior_while_edges_remain_grabbable() {
    let mut board = TestBoard::new("small-node-interior");
    let id = create_fixed_card(&mut board, Rect::new(100.0, 100.0, 24.0, 24.0), 0.0);

    let center = Vec2::new(112.0, 112.0);
    board.update_hover_screen(center);
    assert_eq!(board.selection_overlay().hover_cursor, "default");
    board.select_pointer_down(center, false);
    assert!(matches!(board.tool, ToolState::Dragging(_)));
    board.select_pointer_move(Vec2::new(152.0, 142.0), false);
    board.select_pointer_up(Vec2::new(152.0, 142.0));

    let moved = board.bounds(&id);
    assert!((moved.x - 140.0).abs() < 1e-4);
    assert!((moved.y - 130.0).abs() < 1e-4);
    assert!((moved.width - 24.0).abs() < 1e-4);

    let east_outer = Vec2::new(moved.x + moved.width + 5.0, moved.y + moved.height * 0.5);
    board.update_hover_screen(east_outer);
    assert_eq!(board.selection_overlay().hover_cursor, "ew-resize");
    board.select_pointer_down(east_outer, false);
    assert!(matches!(
        board.tool,
        ToolState::Resizing(ref st) if st.handle == ResizeHandle::E
    ));
    board.select_pointer_up(east_outer);
}

fn assert_corner_rotate_hit(board: &mut TestBoard, pt: Vec2, expected_cursor: &str) {
    board.update_hover_screen(pt);
    assert_eq!(board.selection_overlay().hover_cursor, expected_cursor);
    board.select_pointer_down(pt, false);
    assert!(matches!(board.tool, ToolState::Rotating(_)));
    assert_eq!(board.selection_overlay().hover_cursor, expected_cursor);
    board.select_pointer_up(pt);
}

#[test]
fn outer_corner_rotate_zones_work_on_all_four_corners_without_stealing_resize() {
    let mut board = TestBoard::new("outer-corner-rotate");
    let b = Rect::new(200.0, 200.0, 240.0, 140.0);
    let id = create_fixed_card(&mut board, b, 0.0);

    assert!(board.selection_overlay().rotate_handle.is_none());

    board.update_hover_screen(Vec2::new(b.x + b.width * 0.5, b.y - 36.0));
    assert_eq!(board.selection_overlay().hover_cursor, "default");

    let nw_corner = Vec2::new(b.x, b.y);
    board.update_hover_screen(nw_corner);
    assert_eq!(board.selection_overlay().hover_cursor, "nwse-resize");
    board.select_pointer_down(nw_corner, false);
    assert!(matches!(
        board.tool,
        ToolState::Resizing(ref st) if st.handle == ResizeHandle::Nw
    ));
    board.select_pointer_up(nw_corner);

    for (pt, expected_cursor) in [
        (Vec2::new(b.x - 15.0, b.y - 15.0), "rotate-0"),
        (Vec2::new(b.x + b.width + 15.0, b.y - 15.0), "rotate-90"),
        (
            Vec2::new(b.x + b.width + 15.0, b.y + b.height + 15.0),
            "rotate-180",
        ),
        (Vec2::new(b.x - 15.0, b.y + b.height + 15.0), "rotate-270"),
    ] {
        assert_corner_rotate_hit(&mut board, pt, expected_cursor);
    }

    let pivot = Vec2::new(b.x + b.width * 0.5, b.y + b.height * 0.5);
    let grab = Vec2::new(b.x + b.width + 16.0, b.y - 16.0);
    board.select_pointer_down(grab, false);
    let v = grab - pivot;
    let target = Vec2::new(pivot.x - v.y, pivot.y + v.x);
    board.select_pointer_move(target, false);
    assert_eq!(board.selection_overlay().hover_cursor, "rotate-180");
    board.select_pointer_up(target);
    assert!((board.node(&id).rotation_rad - FRAC_PI_2).abs() < 0.02);
}

#[test]
fn rotated_node_outer_corner_rotate_cursors_and_coarse_bottom_handle_follow_angle() {
    let mut board = TestBoard::new("rotated-adaptive-rotate");
    let b = Rect::new(200.0, 200.0, 220.0, 120.0);
    let id = create_fixed_card(&mut board, b, FRAC_PI_4);

    let nw_outer = rotated_local_to_screen(b, FRAC_PI_4, Vec2::new(-16.0, -16.0));
    assert_corner_rotate_hit(&mut board, nw_outer, "rotate-45");

    let se_outer =
        rotated_local_to_screen(b, FRAC_PI_4, Vec2::new(b.width + 16.0, b.height + 16.0));
    board.update_hover_screen(se_outer);
    assert_eq!(board.selection_overlay().hover_cursor, "rotate-225");

    board.set_input_modality(InputModality::Coarse);
    let rh = board.selection_overlay().rotate_handle.unwrap();
    let expected_rh =
        rotated_local_to_screen(b, FRAC_PI_4, Vec2::new(b.width * 0.5, b.height + 32.0));
    assert!((rh.x - expected_rh.x).abs() < 1e-3);
    assert!((rh.y - expected_rh.y).abs() < 1e-3);

    let pivot = Vec2::new(b.x + b.width * 0.5, b.y + b.height * 0.5);
    board.select_pointer_down(rh, false);
    assert!(matches!(board.tool, ToolState::Rotating(_)));
    assert_eq!(board.selection_overlay().hover_cursor, "grabbing");
    let v = rh - pivot;
    let target = Vec2::new(pivot.x - v.y, pivot.y + v.x);
    board.select_pointer_move(target, false);
    board.select_pointer_up(target);

    let expected = FRAC_PI_4 + FRAC_PI_2;
    let angle_diff = ((board.node(&id).rotation_rad - expected + PI).rem_euclid(TAU)) - PI;
    assert!(angle_diff.abs() < 0.02);

    board.set_input_modality(InputModality::Fine);
    assert!(board.selection_overlay().rotate_handle.is_none());
}
