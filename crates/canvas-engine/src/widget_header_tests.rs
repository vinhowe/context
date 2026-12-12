use super::*;
use crate::canvas_icons::{CanvasIcon, canvas_icon_commands};
use crate::double_click::DoubleClickOutcome;
use crate::test_kit::{TestBoard, VP, sample_p};
use crate::widget::WidgetCreateSpec;

fn sample_widget_board() -> (TestBoard, NodeId) {
    let mut board = TestBoard::new("wh-test");
    let id = board
        .create_widget(
            Rect::new(100.0, 120.0, 320.0, 240.0),
            WidgetCreateSpec {
                bundle_id: "ai.demo".to_owned(),
                title: Some("Three.js Demo".to_owned()),
                html: Some("<div>hi</div>".to_owned()),
                state_json: "{}".to_owned(),
                summary: None,
            },
        )
        .unwrap();
    (board, id)
}

fn rect_center(r: Rect) -> Vec2 {
    Vec2::new(r.x + r.width * 0.5, r.y + r.height * 0.5)
}

#[test]
fn exported_canvas_icons_have_geometry() {
    for icon in [
        CanvasIcon::AlertTriangle,
        CanvasIcon::GripHorizontal,
        CanvasIcon::Pause,
        CanvasIcon::Play,
    ] {
        assert!(!canvas_icon_commands(icon).is_empty());
    }
}

#[test]
fn app_frame_derives_live_host_and_supports_custom_title_override() {
    let mut board = TestBoard::new("wh-frame");
    let id = board
        .create_widget(
            Rect::new(80.0, 100.0, 420.0, 600.0),
            WidgetCreateSpec {
                bundle_id: "app.frame".to_owned(),
                title: Some("localhost:5175".to_owned()),
                html: None,
                state_json: r#"{"url":"https://www.nytimes.com/section/tech"}"#.to_owned(),
                summary: None,
            },
        )
        .unwrap();

    let display_title = |b: &TestBoard| match &b.node(&id).kind {
        NodeKind::Widget {
            bundle_id,
            title,
            state_json,
            ..
        } => (
            title.clone(),
            widget_header_display_title(title.as_deref(), bundle_id, state_json).into_owned(),
        ),
        _ => panic!("expected widget"),
    };

    assert_eq!(display_title(&board).1, "nytimes.com");
    assert!(board.set_widget_title(&id, "Front Page"));
    assert_eq!(display_title(&board).1, "Front Page");
    assert!(board.set_widget_title(&id, "   "));
    let (cleared_title, reverted) = display_title(&board);
    assert!(cleared_title.is_none());
    assert_eq!(reverted, "nytimes.com");
    assert_eq!(
        widget_header_display_title(None, "app.frame", r#"{"url":""}"#),
        "Website"
    );
}

#[test]
fn double_click_pill_edits_title_while_body_activates_widget() {
    let (mut board, id) = sample_widget_board();
    let (bounds, layout) = {
        let node = board.node(&id);
        (
            node.bounds,
            widget_header_layout(node, node.bounds, node.rotation_rad, 1.0).unwrap(),
        )
    };
    let body_screen = board.camera.world_to_screen(rect_center(bounds));
    let drag_screen = board.camera.world_to_screen(rect_center(layout.drag_rect));
    assert_eq!(
        board.resolve_double_click_at(drag_screen),
        DoubleClickOutcome::None
    );

    board.pointer_hover_unified(body_screen);
    board.pointer_hover_unified(drag_screen);
    assert_eq!(
        board.resolve_double_click_at(drag_screen),
        DoubleClickOutcome::EditWidgetTitle {
            node_id: id.0.clone()
        }
    );
    let pause_screen = board
        .camera
        .world_to_screen(rect_center(layout.pause_rect.unwrap()));
    assert_eq!(
        board.resolve_double_click_at(pause_screen),
        DoubleClickOutcome::None
    );
    assert_eq!(
        board.resolve_double_click_at(body_screen),
        DoubleClickOutcome::ActivateWidget { node_id: id.0 }
    );
}

#[test]
fn pause_click_toggles_state_and_interaction_auto_resumes() {
    let (mut board, id) = sample_widget_board();
    let (bounds, layout) = {
        let node = board.node(&id);
        (
            node.bounds,
            widget_header_layout(node, node.bounds, node.rotation_rad, 1.0).unwrap(),
        )
    };
    let pause_center = rect_center(layout.pause_rect.unwrap());
    let screen = board.camera.world_to_screen(pause_center);
    assert_eq!(hit_visible_widget_header_part(&board, pause_center), None);

    let body_screen = board.camera.world_to_screen(rect_center(bounds));
    board.pointer_hover_unified(body_screen);
    board.pointer_hover_unified(screen);
    assert_eq!(
        hit_visible_widget_header_part(&board, pause_center),
        Some((id.clone(), WidgetHeaderPart::Pause))
    );

    board.pointer_down_unified(sample_p(screen.x, screen.y, 10, 0.5), 0, false);
    assert!(board.is_widget_paused(&id));
    board.clear_hover();
    assert_eq!(
        hit_visible_widget_header_part(&board, pause_center),
        Some((id.clone(), WidgetHeaderPart::Pause))
    );
    assert!(
        board
            .visible_widgets(VP)
            .iter()
            .any(|w| w.node_id == id.0 && w.is_paused)
    );

    let session = board.begin_widget_interaction(&id).unwrap();
    assert!(!session.is_paused);
    assert!(!board.is_widget_paused(&id));
}

#[test]
fn drag_pill_hits_widget_and_moves_it_even_when_selected() {
    let (mut board, id) = sample_widget_board();
    board.selection.insert(id.clone());
    let (orig, layout) = {
        let node = board.node(&id);
        (
            node.bounds,
            widget_header_layout(node, node.bounds, node.rotation_rad, 1.0).unwrap(),
        )
    };
    let start = board.camera.world_to_screen(rect_center(layout.drag_rect));
    let end = Vec2::new(start.x + 40.0, start.y + 25.0);
    board.pointer_down_unified(sample_p(start.x, start.y, 10, 0.5), 0, false);
    board.pointer_move_unified(&[sample_p(end.x, end.y, 20, 0.5)], 0);
    board.pointer_up_unified(sample_p(end.x, end.y, 30, 0.5));
    let moved = board.bounds(&id);
    assert!((moved.x - (orig.x + 40.0)).abs() < 1e-6);
    assert!((moved.y - (orig.y + 25.0)).abs() < 1e-6);
}

#[test]
fn hover_cursor_reports_pointer_on_pause_and_grab_on_drag() {
    let (mut board, id) = sample_widget_board();
    let (bounds, layout) = {
        let node = board.node(&id);
        (
            node.bounds,
            widget_header_layout(node, node.bounds, node.rotation_rad, 1.0).unwrap(),
        )
    };
    let pause_screen = board
        .camera
        .world_to_screen(rect_center(layout.pause_rect.unwrap()));
    let drag_screen = board.camera.world_to_screen(rect_center(layout.drag_rect));
    board.pointer_hover_unified(pause_screen);
    assert_eq!(board.selection_overlay().hover_cursor, "default");

    let body_screen = board.camera.world_to_screen(rect_center(bounds));
    let gap_screen = board
        .camera
        .world_to_screen(Vec2::new(layout.pill.x + 12.0, bounds.y - 2.0));
    board.pointer_hover_unified(body_screen);
    board.pointer_hover_unified(gap_screen);
    assert_eq!(board.hovered_node.as_ref(), Some(&id));

    board.pointer_hover_unified(pause_screen);
    assert_eq!(board.selection_overlay().hover_cursor, "pointer");

    board.pointer_hover_unified(drag_screen);
    assert_eq!(board.selection_overlay().hover_cursor, "grab");
}

#[test]
fn hidden_widget_pill_never_obscures_overlapping_section_pill_at_rest() {
    let (mut board, wid) = sample_widget_board();
    let sec_id = board.add_section(
        "sec-overlap",
        Rect::new(80.0, 100.0, 420.0, 320.0),
        "3D PBR Materials",
        "0a",
    );
    board.camera.zoom = 0.5;
    let (overlap_screen, body_screen, gap_screen) = {
        let (sec, w) = (board.node(&sec_id), board.node(&wid));
        let sec_hdr = crate::geometry::section_header_rect(sec);
        let wid_layout = widget_header_layout(w, w.bounds, w.rotation_rad, 0.5).unwrap();
        let overlap_world = Vec2::new(
            wid_layout.drag_rect.x + 12.0,
            sec_hdr.y + sec_hdr.height * 0.5,
        );
        assert!(wid_layout.pill.intersects(sec_hdr));
        assert!(wid_layout.drag_rect.contains_point(overlap_world));
        assert!(sec_hdr.contains_point(overlap_world));
        (
            board.camera.world_to_screen(overlap_world),
            board.camera.world_to_screen(rect_center(w.bounds)),
            board
                .camera
                .world_to_screen(Vec2::new(wid_layout.pill.x + 12.0, w.bounds.y - 3.0)),
        )
    };

    let rest_rects = board.prepare_frame(VP).rect_count();
    let _ = board.take_needs_redraw();
    board.pointer_hover_unified(overlap_screen);
    assert_eq!(board.hovered_node.as_ref(), Some(&sec_id));
    assert!(board.take_needs_redraw());
    assert_eq!(
        board.resolve_double_click_at(overlap_screen),
        DoubleClickOutcome::EditSection { node_id: sec_id.0 }
    );

    board.pointer_hover_unified(body_screen);
    assert_eq!(board.hovered_node.as_ref(), Some(&wid));
    assert!(board.take_needs_redraw());
    assert!(board.prepare_frame(VP).rect_count() > rest_rects);

    board.pointer_hover_unified(gap_screen);
    assert_eq!(board.hovered_node.as_ref(), Some(&wid));
    board.pointer_hover_unified(overlap_screen);
    assert_eq!(board.hovered_node.as_ref(), Some(&wid));
    assert_eq!(
        board.resolve_double_click_at(overlap_screen),
        DoubleClickOutcome::EditWidgetTitle { node_id: wid.0 }
    );

    let _ = board.take_needs_redraw();
    board.clear_hover();
    assert!(board.take_needs_redraw());
    assert_eq!(board.prepare_frame(VP).rect_count(), rest_rects);
}

#[test]
fn hover_highlight_matches_rounded_widget_and_selection_stays_square() {
    let (mut board, id) = sample_widget_board();
    let center = board.camera.world_to_screen(rect_center(board.bounds(&id)));
    board.pointer_hover_unified(center);
    let hovered_frame = board.prepare_frame(VP);
    let hover_rect_start = hovered_frame.rect_floats.len() - crate::RECT_FLOATS_PER_INSTANCE;
    assert_eq!(
        hovered_frame.rect_floats.get(hover_rect_start + 8).copied(),
        Some(12.0)
    );

    board.selection.insert(id);
    let selected_frame = board.prepare_frame(VP);
    let sel_rect_idx = selected_frame.rect_count() - 9;
    assert_eq!(
        selected_frame
            .rect_floats
            .get(sel_rect_idx * crate::RECT_FLOATS_PER_INSTANCE + 8)
            .copied(),
        Some(0.0)
    );
}
