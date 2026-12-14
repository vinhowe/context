#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    reason = "integration test assertions"
)]

mod common;

use canvas_engine::{
    ActionId, ActionToast, DoubleClickOutcome, InputModality, InvocationSource, MOD_PRIMARY,
    MOD_SHIFT, ResizeHandle, RotateCorner, SelectionHandleHit, ToastTone, ToolMode,
};
use canvas_math::{Rect, Vec2};
use canvas_schema::{Command, ConnectorEndpoint};
use common::{TestBoard, VP};

#[test]
fn hit_test_selection_handle_handles_rotated_corners_edges_rotate_and_connectors() {
    let mut board = TestBoard::new("handle-hit");
    let card_id = board.add_card(Rect::new(100.0, 100.0, 200.0, 100.0), "Hello");

    // Rotate 90deg around center (200, 150): NW (0,0)->(250,50), SE (200,100)->(150,250).
    let rotated = board
        .node(&card_id)
        .clone()
        .with_rotation(core::f64::consts::FRAC_PI_2);
    board.dispatch(&Command::update(vec![rotated])).unwrap();
    board.selection.insert(card_id);

    assert_eq!(
        board.hit_test_selection_handle(Vec2::new(250.0, 50.0)),
        Some(SelectionHandleHit::Resize {
            handle: ResizeHandle::Nw
        })
    );
    assert_eq!(
        board.hit_test_selection_handle(Vec2::new(150.0, 250.0)),
        Some(SelectionHandleHit::Resize {
            handle: ResizeHandle::Se
        })
    );
    assert_eq!(
        board.hit_test_selection_handle(Vec2::new(200.0, 150.0)),
        None
    );
    assert_eq!(
        board.hit_test_selection_handle(Vec2::new(268.0, 32.0)),
        Some(SelectionHandleHit::CornerRotate {
            corner: RotateCorner::Nw
        })
    );

    // Touch rotate button only active in Coarse modality: rotated bottom-mid -> (118, 150).
    assert_eq!(
        board.hit_test_selection_handle(Vec2::new(118.0, 150.0)),
        None
    );
    board.set_input_modality(InputModality::Coarse);
    assert_eq!(
        board.hit_test_selection_handle(Vec2::new(118.0, 150.0)),
        Some(SelectionHandleHit::RotateHandle)
    );

    let conn_id = board.add_connector(
        "conn-1",
        ConnectorEndpoint::free(Vec2::new(400.0, 200.0)),
        ConnectorEndpoint::free(Vec2::new(600.0, 200.0)),
        "z1",
        None,
    );
    board.selection.clear();
    board.selection.insert(conn_id);
    assert_eq!(
        board.hit_test_selection_handle(Vec2::new(400.0, 200.0)),
        Some(SelectionHandleHit::ConnectorStart)
    );
    assert_eq!(
        board.hit_test_selection_handle(Vec2::new(600.0, 200.0)),
        Some(SelectionHandleHit::ConnectorEnd)
    );
}

#[test]
fn resolve_double_click_at_follows_canonical_priority_and_respects_read_only() {
    let mut board = TestBoard::new("dblclick");
    board.add_section(
        "sec-1",
        Rect::new(40.0, 60.0, 500.0, 400.0),
        "Section",
        "0a",
    );
    let card_id = board.add_card(Rect::new(80.0, 120.0, 200.0, 140.0), "Card body");
    let widget_id = board.add_widget(
        Rect::new(320.0, 120.0, 180.0, 120.0),
        "starter.counter",
        "{}",
    );
    board.add_connector(
        "conn-labeled",
        ConnectorEndpoint::free(Vec2::new(80.0, 320.0)),
        ConnectorEndpoint::free(Vec2::new(280.0, 320.0)),
        "z1",
        Some("Flow"),
    );
    board.add_connector(
        "conn-plain",
        ConnectorEndpoint::free(Vec2::new(320.0, 320.0)),
        ConnectorEndpoint::free(Vec2::new(500.0, 320.0)),
        "z2",
        None,
    );

    let sec_vis = board.visible_sections(VP);
    let hdr_pt = Vec2::new(
        sec_vis[0].header_x + sec_vis[0].header_width * 0.5,
        sec_vis[0].header_y + sec_vis[0].header_height * 0.5,
    );
    assert_eq!(
        board.resolve_double_click_at(hdr_pt),
        DoubleClickOutcome::EditSection {
            node_id: "sec-1".to_owned()
        }
    );
    assert_eq!(
        board.resolve_double_click_at(Vec2::new(180.0, 320.0)),
        DoubleClickOutcome::EditConnector {
            node_id: "conn-labeled".to_owned()
        }
    );
    assert_eq!(
        board.resolve_double_click_at(Vec2::new(400.0, 180.0)),
        DoubleClickOutcome::ActivateWidget {
            node_id: widget_id.0
        }
    );
    assert_eq!(
        board.resolve_double_click_at(Vec2::new(410.0, 320.0)),
        DoubleClickOutcome::EditConnector {
            node_id: "conn-plain".to_owned()
        }
    );

    match board.resolve_double_click_at(Vec2::new(140.0, 170.0)) {
        DoubleClickOutcome::EditCard { session } => assert_eq!(session.node_id, card_id.0),
        other => panic!("expected EditCard, got {other:?}"),
    }
    board.end_editing();

    board.set_read_only(true);
    assert_eq!(
        board.resolve_double_click_at(Vec2::new(140.0, 170.0)),
        DoubleClickOutcome::None
    );

    board.set_read_only(false);
    board.set_tool_mode(ToolMode::Ink);
    assert_eq!(
        board.resolve_double_click_at(Vec2::new(140.0, 170.0)),
        DoubleClickOutcome::None
    );
}

#[test]
fn read_only_action_context_filters_palette_and_allows_view_actions() {
    let mut board = TestBoard::new("ro-palette");
    board.set_read_only(true);
    board.set_tool_mode(ToolMode::Hand);

    let palette_ids: Vec<String> = board
        .search_actions("", true)
        .into_iter()
        .map(|d| d.id)
        .collect();
    assert_eq!(
        palette_ids,
        vec![
            "tool.hand",
            "view.zoom_reset",
            "view.zoom_fit",
            "view.zoom_in",
            "view.zoom_out",
            "view.toggle_ui",
            "view.toggle_comments",
            "view.comments_panel",
            "ui.command_palette",
            "view.zoom_selection",
        ]
    );

    let zoom_in =
        board.execute_action_with_source(ActionId::ZoomIn, VP, InvocationSource::Shortcut);
    assert!(zoom_in.handled);
    assert!(!zoom_in.prefs_changed);
    assert_eq!(zoom_in.toast, None);
}

#[test]
fn offscreen_content_detection_and_zoom_fit_restore_visibility() {
    let mut board = TestBoard::new("nav-offscreen");
    let _ = board.prepare_frame(VP);
    assert!(
        !board.is_content_offscreen(),
        "empty board is never offscreen"
    );

    let id = board.add_card(Rect::new(20_000.0, 12_000.0, 320.0, 180.0), "Far note");
    let _ = board.prepare_frame(VP);
    assert!(
        board.is_content_offscreen(),
        "content far from origin is offscreen"
    );

    let fit = board.execute_action_with_source(ActionId::ZoomFit, VP, InvocationSource::Shortcut);
    assert!(fit.handled);
    let _ = board.prepare_frame(VP);
    assert!(
        !board.is_content_offscreen(),
        "content is visible after ZoomFit"
    );

    let _ = board.execute_action_with_source(ActionId::ZoomOut, VP, InvocationSource::Shortcut);
    let before_center = Vec2::new(
        board.camera.origin.x + (VP.x * 0.5) / board.camera.zoom,
        board.camera.origin.y + (VP.y * 0.5) / board.camera.zoom,
    );
    let _ = board.execute_action_with_source(ActionId::ZoomReset, VP, InvocationSource::Shortcut);
    assert!((board.camera.zoom - 1.0).abs() < 1e-9);
    let after_center = Vec2::new(
        board.camera.origin.x + VP.x * 0.5,
        board.camera.origin.y + VP.y * 0.5,
    );
    assert!((before_center.x - after_center.x).abs() < 1e-5);
    assert!((before_center.y - after_center.y).abs() < 1e-5);

    board.selection.insert(id);
    assert!(board.set_camera(-50_000.0, -50_000.0, 0.5));
    let _ = board.prepare_frame(VP);
    assert!(board.is_content_offscreen());
    assert!(
        board
            .execute_action_with_source(ActionId::ZoomSelection, VP, InvocationSource::Shortcut)
            .handled
    );
    let _ = board.prepare_frame(VP);
    assert!(!board.is_content_offscreen());
}

#[test]
fn read_only_action_context_blocks_mutating_shortcuts_with_view_only_toast() {
    let mut board = TestBoard::new("ro-shortcuts");
    board.set_read_only(true);
    board.set_tool_mode(ToolMode::Hand);

    let view_only_toast = Some(ActionToast {
        copy_id: "toast.view_only",
        variant: None,
        fallback: "View-only board",
        tone: ToastTone::Blocked,
    });
    for (key, code, mods, now_ms) in [
        ("e", "KeyE", 0, 100),
        ("Backspace", "Backspace", 0, 120),
        ("z", "KeyZ", MOD_PRIMARY, 140),
    ] {
        let out = board.press_key(key, code, mods, now_ms, VP);
        assert!(!out.handled);
        assert_eq!(out.toast, view_only_toast);
    }
    assert_eq!(board.tool_mode, ToolMode::Hand);

    let esc = board.press_key("Escape", "Escape", 0, 160, VP);
    assert!(!esc.handled);
    assert_eq!(esc.toast, None);
}

#[test]
fn action_outcomes_report_exact_prefs_changed_flag() {
    let mut board = TestBoard::new("prefs-action");
    let cases = [
        (ActionId::ToolInk, InvocationSource::Toolbar, false),
        (
            ActionId::SelectPenPreset(2),
            InvocationSource::Toolbar,
            true,
        ),
        (
            ActionId::SelectPenPreset(2),
            InvocationSource::Toolbar,
            false,
        ),
        (ActionId::ToolSizeIncrease, InvocationSource::Shortcut, true),
        (ActionId::ToggleVimMode, InvocationSource::Palette, true),
    ];
    for (action, source, expected_prefs_changed) in cases {
        let out = board.execute_action_with_source(action, VP, source);
        assert!(out.handled);
        assert_eq!(out.prefs_changed, expected_prefs_changed);
    }
}

#[test]
fn key_outcomes_propagate_prefs_changed_flag() {
    let mut board = TestBoard::new("prefs-key");
    let eraser_mode = board.press_key("E", "KeyE", MOD_SHIFT, 200, VP);
    assert!(eraser_mode.handled);
    assert!(eraser_mode.prefs_changed);
}
