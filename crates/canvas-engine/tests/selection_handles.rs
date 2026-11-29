#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    clippy::float_cmp
)]

use canvas_engine::{CanvasEngine, InputModality, ResizeHandle, ToolMode, ToolState};
use canvas_math::{Rect, Vec2};
use canvas_schema::{BoardId, Command, NodeKind, TextSizing};
use core::f64::consts::{FRAC_PI_2, FRAC_PI_4, PI, TAU};

fn create_fixed_card(
    engine: &mut CanvasEngine,
    bounds: Rect,
    rotation_rad: f64,
) -> canvas_schema::NodeId {
    let id = engine.create_card(bounds, "Hello").unwrap();
    let mut node = engine.doc().nodes.get(&id).unwrap().clone();
    node.rotation_rad = rotation_rad;
    if let NodeKind::Card { style, .. } = &mut node.kind {
        style.sizing = TextSizing::Fixed;
    }
    engine
        .dispatch(&Command::UpdateNodes {
            nodes: vec![node],
            agent_turn: None,
        })
        .unwrap();
    engine.set_tool_mode(ToolMode::Select);
    engine.selection.clear();
    engine.selection.insert(id.clone());
    id
}

fn rotated_local_to_screen(b: Rect, rot: f64, local: Vec2) -> Vec2 {
    let center = Vec2::new(b.x + b.width * 0.5, b.y + b.height * 0.5);
    let rel = Vec2::new(local.x - b.width * 0.5, local.y - b.height * 0.5);
    let (s, c) = rot.sin_cos();
    center + Vec2::new(rel.x * c - rel.y * s, rel.x * s + rel.y * c)
}

fn drag_edge_and_assert(
    engine: &mut CanvasEngine,
    grab: Vec2,
    target: Vec2,
    expected_handle: ResizeHandle,
    expected_cursor: &str,
) {
    engine.update_hover_screen(grab);
    assert_eq!(engine.selection_overlay().hover_cursor, expected_cursor);
    engine.select_pointer_down(grab, false);
    assert!(matches!(
        engine.tool,
        ToolState::Resizing(ref st) if st.handle == expected_handle
    ));
    assert_eq!(engine.selection_overlay().hover_cursor, expected_cursor);
    engine.select_pointer_move(target, false);
    engine.select_pointer_up(target);
}

#[test]
fn selection_overlay_projects_only_four_corner_handles() {
    let mut engine = CanvasEngine::new(BoardId("corner-only-handles".to_owned()));
    let _id = create_fixed_card(&mut engine, Rect::new(100.0, 100.0, 240.0, 140.0), 0.0);

    // Fine pointer (default): 4 corner handles and no floating rotate knob.
    let fine_overlay = engine.selection_overlay();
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

    // Coarse pointer (touch-primary): floating rotate button appears below the bottom edge midpoint.
    engine.set_input_modality(InputModality::Coarse);
    let coarse_overlay = engine.selection_overlay();
    let rh = coarse_overlay.rotate_handle.unwrap();
    assert!((rh.x - 220.0).abs() < 1e-4);
    assert!(rh.y > 240.0 + 20.0 && rh.y < 240.0 + 44.0);
}

#[test]
fn dragging_off_midpoint_along_horizontal_edges_resizes_and_sets_cursor() {
    let mut engine = CanvasEngine::new(BoardId("edge-drag-ew".to_owned()));
    let initial = Rect::new(100.0, 120.0, 240.0, 140.0);
    let id = create_fixed_card(&mut engine, initial, 0.0);

    // Off-midpoint along East border (25% from top, 4px outside border) -> E handle & ew-resize cursor.
    let east_pt = Vec2::new(initial.x + initial.width + 4.0, initial.y + 35.0);
    drag_edge_and_assert(
        &mut engine,
        east_pt,
        Vec2::new(initial.x + initial.width + 60.0, east_pt.y),
        ResizeHandle::E,
        "ew-resize",
    );
    let after_e = engine.doc().nodes.get(&id).unwrap().bounds;
    assert!((after_e.width - 300.0).abs() < 1e-4);
    assert!((after_e.height - initial.height).abs() < 1e-4);
    assert!((after_e.x - initial.x).abs() < 1e-4);

    // Off-midpoint along West border (75% from top) -> W handle & ew-resize cursor.
    let west_pt = Vec2::new(after_e.x, after_e.y + after_e.height * 0.75);
    drag_edge_and_assert(
        &mut engine,
        west_pt,
        Vec2::new(after_e.x - 40.0, west_pt.y),
        ResizeHandle::W,
        "ew-resize",
    );
    let after_w = engine.doc().nodes.get(&id).unwrap().bounds;
    assert!((after_w.x - (after_e.x - 40.0)).abs() < 1e-4);
    assert!((after_w.width - (after_e.width + 40.0)).abs() < 1e-4);
}

#[test]
fn dragging_off_midpoint_along_vertical_edges_resizes_and_sets_cursor() {
    let mut engine = CanvasEngine::new(BoardId("edge-drag-ns".to_owned()));
    let initial = Rect::new(100.0, 120.0, 240.0, 140.0);
    let id = create_fixed_card(&mut engine, initial, 0.0);

    // Off-midpoint along South border (25% from left) -> S handle & ns-resize cursor.
    let south_pt = Vec2::new(initial.x + initial.width * 0.25, initial.y + initial.height);
    drag_edge_and_assert(
        &mut engine,
        south_pt,
        Vec2::new(south_pt.x, south_pt.y + 50.0),
        ResizeHandle::S,
        "ns-resize",
    );
    let after_s = engine.doc().nodes.get(&id).unwrap().bounds;
    assert!((after_s.height - (initial.height + 50.0)).abs() < 1e-4);

    // Off-midpoint along North border (75% from left) -> N handle & ns-resize cursor.
    let north_pt = Vec2::new(after_s.x + after_s.width * 0.75, after_s.y);
    drag_edge_and_assert(
        &mut engine,
        north_pt,
        Vec2::new(north_pt.x, north_pt.y - 30.0),
        ResizeHandle::N,
        "ns-resize",
    );
    let after_n = engine.doc().nodes.get(&id).unwrap().bounds;
    assert!((after_n.y - (after_s.y - 30.0)).abs() < 1e-4);
    assert!((after_n.height - (after_s.height + 30.0)).abs() < 1e-4);
}

#[test]
fn rotated_node_edge_hit_testing_resizes_and_rotates_cursors() {
    let mut engine = CanvasEngine::new(BoardId("rotated-edge-handles".to_owned()));
    let bounds = Rect::new(200.0, 200.0, 220.0, 120.0);

    // 90 deg clockwise: local E edge faces downward (+Y) -> ns-resize; local N faces right -> ew-resize.
    let id90 = create_fixed_card(&mut engine, bounds, FRAC_PI_2);
    let east_90 = rotated_local_to_screen(bounds, FRAC_PI_2, Vec2::new(bounds.width, 30.0));
    let north_90 = rotated_local_to_screen(bounds, FRAC_PI_2, Vec2::new(60.0, 0.0));
    engine.update_hover_screen(north_90);
    assert_eq!(engine.selection_overlay().hover_cursor, "ew-resize");

    // Drag rotated East edge outward along +Y (local +X) by 50px -> width grows by 50px, height unchanged.
    drag_edge_and_assert(
        &mut engine,
        east_90,
        Vec2::new(east_90.x, east_90.y + 50.0),
        ResizeHandle::E,
        "ns-resize",
    );
    let resized90 = engine.doc().nodes.get(&id90).unwrap().bounds;
    assert!((resized90.width - (bounds.width + 50.0)).abs() < 1e-3);
    assert!((resized90.height - bounds.height).abs() < 1e-3);

    // 45 deg clockwise: local E edge -> nwse-resize, local N edge -> nesw-resize, NW corner -> ns-resize.
    let _id45 = create_fixed_card(&mut engine, bounds, FRAC_PI_4);
    let east_45 = rotated_local_to_screen(bounds, FRAC_PI_4, Vec2::new(bounds.width, 35.0));
    engine.update_hover_screen(east_45);
    assert_eq!(engine.selection_overlay().hover_cursor, "nwse-resize");

    let north_45 = rotated_local_to_screen(bounds, FRAC_PI_4, Vec2::new(60.0, 0.0));
    engine.update_hover_screen(north_45);
    assert_eq!(engine.selection_overlay().hover_cursor, "nesw-resize");

    let corner_nw_45 = rotated_local_to_screen(bounds, FRAC_PI_4, Vec2::new(0.0, 0.0));
    engine.update_hover_screen(corner_nw_45);
    assert_eq!(engine.selection_overlay().hover_cursor, "ns-resize");
}

#[test]
fn small_node_preserves_draggable_interior_while_edges_remain_grabbable() {
    let mut engine = CanvasEngine::new(BoardId("small-node-interior".to_owned()));
    let bounds = Rect::new(100.0, 100.0, 24.0, 24.0);
    let id = create_fixed_card(&mut engine, bounds, 0.0);

    // Center of a tiny 24x24 node must remain draggable (default cursor, Dragging state).
    let center = Vec2::new(112.0, 112.0);
    engine.update_hover_screen(center);
    assert_eq!(engine.selection_overlay().hover_cursor, "default");
    engine.select_pointer_down(center, false);
    assert!(matches!(engine.tool, ToolState::Dragging(_)));
    engine.select_pointer_move(Vec2::new(152.0, 142.0), false);
    engine.select_pointer_up(Vec2::new(152.0, 142.0));

    let moved = engine.doc().nodes.get(&id).unwrap().bounds;
    assert!((moved.x - 140.0).abs() < 1e-4);
    assert!((moved.y - 130.0).abs() < 1e-4);
    assert!((moved.width - 24.0).abs() < 1e-4);

    // Just outside its East edge still grabs E for horizontal resize.
    let east_outer = Vec2::new(moved.x + moved.width + 5.0, moved.y + moved.height * 0.5);
    engine.update_hover_screen(east_outer);
    assert_eq!(engine.selection_overlay().hover_cursor, "ew-resize");
    engine.select_pointer_down(east_outer, false);
    assert!(matches!(
        engine.tool,
        ToolState::Resizing(ref st) if st.handle == ResizeHandle::E
    ));
    engine.select_pointer_up(east_outer);
}

fn assert_corner_rotate_hit(engine: &mut CanvasEngine, pt: Vec2, expected_cursor: &str) {
    engine.update_hover_screen(pt);
    assert_eq!(engine.selection_overlay().hover_cursor, expected_cursor);
    engine.select_pointer_down(pt, false);
    assert!(matches!(engine.tool, ToolState::Rotating(_)));
    assert_eq!(engine.selection_overlay().hover_cursor, expected_cursor);
    engine.select_pointer_up(pt);
}

#[test]
fn outer_corner_rotate_zones_work_on_all_four_corners_without_stealing_resize() {
    let mut engine = CanvasEngine::new(BoardId("outer-corner-rotate".to_owned()));
    let b = Rect::new(200.0, 200.0, 240.0, 140.0);
    let id = create_fixed_card(&mut engine, b, 0.0);

    // Fine pointer: no floating rotate knob above or below the box.
    assert!(engine.selection_overlay().rotate_handle.is_none());

    // Clicking where the old top rotate handle sat does not start rotating.
    engine.update_hover_screen(Vec2::new(b.x + b.width * 0.5, b.y - 36.0));
    assert_eq!(engine.selection_overlay().hover_cursor, "default");

    // Clicking directly on the NW corner resizes (never stolen by rotate).
    let nw_corner = Vec2::new(b.x, b.y);
    engine.update_hover_screen(nw_corner);
    assert_eq!(engine.selection_overlay().hover_cursor, "nwse-resize");
    engine.select_pointer_down(nw_corner, false);
    assert!(matches!(
        engine.tool,
        ToolState::Resizing(ref st) if st.handle == ResizeHandle::Nw
    ));
    engine.select_pointer_up(nw_corner);

    // All 4 outer-corner rotate zones return angle-matched rotate cursors and enter Rotating.
    let cases = [
        (Vec2::new(b.x - 15.0, b.y - 15.0), "rotate-0"),
        (Vec2::new(b.x + b.width + 15.0, b.y - 15.0), "rotate-90"),
        (
            Vec2::new(b.x + b.width + 15.0, b.y + b.height + 15.0),
            "rotate-180",
        ),
        (Vec2::new(b.x - 15.0, b.y + b.height + 15.0), "rotate-270"),
    ];
    for (pt, expected_cursor) in cases {
        assert_corner_rotate_hit(&mut engine, pt, expected_cursor);
    }

    // Dragging the NE outer corner rotates the card 90 deg clockwise around its center pivot.
    let pivot = Vec2::new(b.x + b.width * 0.5, b.y + b.height * 0.5);
    let grab = Vec2::new(b.x + b.width + 16.0, b.y - 16.0);
    engine.select_pointer_down(grab, false);
    let v = grab - pivot;
    let target = Vec2::new(pivot.x - v.y, pivot.y + v.x);
    engine.select_pointer_move(target, false);
    assert_eq!(engine.selection_overlay().hover_cursor, "rotate-180");
    engine.select_pointer_up(target);

    let after = engine.doc().nodes.get(&id).unwrap();
    assert!((after.rotation_rad - FRAC_PI_2).abs() < 0.02);
}

#[test]
fn rotated_node_outer_corner_rotate_cursors_and_coarse_bottom_handle_follow_angle() {
    let mut engine = CanvasEngine::new(BoardId("rotated-adaptive-rotate".to_owned()));
    let b = Rect::new(200.0, 200.0, 220.0, 120.0);
    let id = create_fixed_card(&mut engine, b, FRAC_PI_4);

    // At 45 deg clockwise, outer NW corner reports rotate-45 and outer SE reports rotate-225.
    let nw_outer = rotated_local_to_screen(b, FRAC_PI_4, Vec2::new(-16.0, -16.0));
    engine.update_hover_screen(nw_outer);
    assert_eq!(engine.selection_overlay().hover_cursor, "rotate-45");
    engine.select_pointer_down(nw_outer, false);
    assert!(matches!(engine.tool, ToolState::Rotating(_)));
    engine.select_pointer_up(nw_outer);

    let se_outer =
        rotated_local_to_screen(b, FRAC_PI_4, Vec2::new(b.width + 16.0, b.height + 16.0));
    engine.update_hover_screen(se_outer);
    assert_eq!(engine.selection_overlay().hover_cursor, "rotate-225");

    // Switching to Coarse modality projects the floating rotate knob along rotated local +Y (below box).
    engine.set_input_modality(InputModality::Coarse);
    let rh = engine.selection_overlay().rotate_handle.unwrap();
    let expected_rh =
        rotated_local_to_screen(b, FRAC_PI_4, Vec2::new(b.width * 0.5, b.height + 32.0));
    assert!((rh.x - expected_rh.x).abs() < 1e-3);
    assert!((rh.y - expected_rh.y).abs() < 1e-3);

    // Dragging the bottom touch rotate knob rotates cleanly around the node center.
    let pivot = Vec2::new(b.x + b.width * 0.5, b.y + b.height * 0.5);
    engine.select_pointer_down(rh, false);
    assert!(matches!(engine.tool, ToolState::Rotating(_)));
    assert_eq!(engine.selection_overlay().hover_cursor, "grabbing");
    let v = rh - pivot;
    let target = Vec2::new(pivot.x - v.y, pivot.y + v.x);
    engine.select_pointer_move(target, false);
    engine.select_pointer_up(target);

    let rotated = engine.doc().nodes.get(&id).unwrap();
    let expected = FRAC_PI_4 + FRAC_PI_2;
    let angle_diff = ((rotated.rotation_rad - expected + PI).rem_euclid(TAU)) - PI;
    assert!(angle_diff.abs() < 0.02);

    // Switching back to Fine removes the floating knob immediately.
    engine.set_input_modality(InputModality::Fine);
    assert!(engine.selection_overlay().rotate_handle.is_none());
}
