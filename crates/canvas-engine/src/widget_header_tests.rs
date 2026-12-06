use super::*;
use crate::canvas_icons::{CanvasIcon, canvas_icon_commands};
use crate::double_click::DoubleClickOutcome;
use crate::widget::WidgetCreateSpec;
use canvas_schema::{BoardId, StylusSample};

fn stylus(screen: Vec2, timestamp_ms: i64) -> StylusSample {
    StylusSample {
        screen,
        pressure: 0.5,
        tilt_x: 0.0,
        tilt_y: 0.0,
        timestamp_ms,
        is_predicted: false,
    }
}

fn sample_widget_engine() -> (CanvasEngine, NodeId) {
    let mut engine = CanvasEngine::new(BoardId("wh-test".to_owned()));
    let id = engine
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
        .expect("create widget");
    (engine, id)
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
    let mut engine = CanvasEngine::new(BoardId("wh-frame".to_owned()));
    let id = engine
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
        .expect("create live frame");

    // Stale legacy "localhost:5175" title auto-heals to live host "nytimes.com".
    let label = {
        let NodeKind::Widget {
            bundle_id,
            title,
            state_json,
            ..
        } = &engine.sync.view_doc.nodes.get(&id).expect("node").kind
        else {
            panic!("expected widget");
        };
        widget_header_display_title(title.as_deref(), bundle_id, state_json).into_owned()
    };
    assert_eq!(label, "nytimes.com");

    // Explicit custom title overrides the live host and supports undo.
    assert!(engine.set_widget_title(&id, "Front Page"));
    assert_eq!(
        match &engine.sync.view_doc.nodes.get(&id).expect("node").kind {
            NodeKind::Widget {
                bundle_id,
                title,
                state_json,
                ..
            } => widget_header_display_title(title.as_deref(), bundle_id, state_json).into_owned(),
            _ => String::new(),
        },
        "Front Page"
    );

    // Clearing title reverts to tracking the live host.
    assert!(engine.set_widget_title(&id, "   "));
    assert_eq!(
        match &engine.sync.view_doc.nodes.get(&id).expect("node").kind {
            NodeKind::Widget {
                bundle_id,
                title,
                state_json,
                ..
            } => {
                assert!(title.is_none());
                widget_header_display_title(title.as_deref(), bundle_id, state_json).into_owned()
            }
            _ => String::new(),
        },
        "nytimes.com"
    );

    // Empty URL falls back to clean "Website" label rather than raw bundle_id.
    assert_eq!(
        widget_header_display_title(None, "app.frame", r#"{"url":""}"#),
        "Website"
    );
}

#[test]
fn double_click_pill_edits_title_while_body_activates_widget() {
    let (mut engine, id) = sample_widget_engine();
    let (bounds, layout) = {
        let node = engine.sync.view_doc.nodes.get(&id).expect("node");
        let l =
            widget_header_layout(node, node.bounds, node.rotation_rad, 1.0).expect("header layout");
        (node.bounds, l)
    };
    let body_screen = engine.camera.world_to_screen(Vec2::new(
        bounds.x + bounds.width * 0.5,
        bounds.y + bounds.height * 0.5,
    ));
    let drag_screen = engine.camera.world_to_screen(Vec2::new(
        layout.drag_rect.x + layout.drag_rect.width * 0.5,
        layout.drag_rect.y + layout.drag_rect.height * 0.5,
    ));
    // Hidden at rest: double-clicking where the hidden pill sits does not trigger widget title edit.
    assert_eq!(
        engine.resolve_double_click_at(drag_screen),
        DoubleClickOutcome::None
    );

    // Hovering the widget reveals the pill; moving onto the pill allows double-click rename.
    engine.pointer_hover_unified(body_screen);
    engine.pointer_hover_unified(drag_screen);
    assert_eq!(
        engine.resolve_double_click_at(drag_screen),
        DoubleClickOutcome::EditWidgetTitle {
            node_id: id.0.clone()
        }
    );
    let pause_rect = layout.pause_rect.expect("pause rect");
    let pause_screen = engine.camera.world_to_screen(Vec2::new(
        pause_rect.x + pause_rect.width * 0.5,
        pause_rect.y + pause_rect.height * 0.5,
    ));
    assert_eq!(
        engine.resolve_double_click_at(pause_screen),
        DoubleClickOutcome::None
    );
    assert_eq!(
        engine.resolve_double_click_at(body_screen),
        DoubleClickOutcome::ActivateWidget { node_id: id.0 }
    );
}

#[test]
fn pause_click_toggles_state_and_interaction_auto_resumes() {
    let (mut engine, id) = sample_widget_engine();
    let (bounds, layout) = {
        let node = engine.sync.view_doc.nodes.get(&id).expect("node");
        let l =
            widget_header_layout(node, node.bounds, node.rotation_rad, 1.0).expect("header layout");
        (node.bounds, l)
    };
    let pause_rect = layout.pause_rect.expect("pause button");
    let pause_center = Vec2::new(
        pause_rect.x + pause_rect.width * 0.5,
        pause_rect.y + pause_rect.height * 0.5,
    );
    let screen = engine.camera.world_to_screen(pause_center);
    assert_eq!(hit_visible_widget_header_part(&engine, pause_center), None);

    // Reveal via hover, then click pause.
    let body_screen = engine.camera.world_to_screen(Vec2::new(
        bounds.x + bounds.width * 0.5,
        bounds.y + bounds.height * 0.5,
    ));
    engine.pointer_hover_unified(body_screen);
    engine.pointer_hover_unified(screen);
    assert_eq!(
        hit_visible_widget_header_part(&engine, pause_center),
        Some((id.clone(), WidgetHeaderPart::Pause))
    );

    engine.pointer_down_unified(stylus(screen, 10), 0, false);
    assert!(engine.is_widget_paused(&id));
    // Paused widget keeps its pill visible and clickable even after hover clears.
    engine.clear_hover();
    assert_eq!(
        hit_visible_widget_header_part(&engine, pause_center),
        Some((id.clone(), WidgetHeaderPart::Pause))
    );
    let vis = engine.visible_widgets(Vec2::new(1280.0, 800.0));
    assert!(vis.iter().any(|w| w.node_id == id.0 && w.is_paused));

    let session = engine.begin_widget_interaction(&id).expect("session");
    assert!(!session.is_paused);
    assert!(!engine.is_widget_paused(&id));
}

#[test]
fn drag_pill_hits_widget_and_moves_it_even_when_selected() {
    let (mut engine, id) = sample_widget_engine();
    engine.selection.insert(id.clone());
    let node = engine.sync.view_doc.nodes.get(&id).expect("node");
    let orig = node.bounds;
    let layout =
        widget_header_layout(node, node.bounds, node.rotation_rad, 1.0).expect("header layout");
    let drag_center = Vec2::new(
        layout.drag_rect.x + layout.drag_rect.width * 0.5,
        layout.drag_rect.y + layout.drag_rect.height * 0.5,
    );
    let start = engine.camera.world_to_screen(drag_center);
    let end = Vec2::new(start.x + 40.0, start.y + 25.0);
    engine.pointer_down_unified(stylus(start, 10), 0, false);
    engine.pointer_move_unified(&[stylus(end, 20)], 0);
    engine.pointer_up_unified(stylus(end, 30));
    let moved = engine.sync.view_doc.nodes.get(&id).expect("moved").bounds;
    assert!((moved.x - (orig.x + 40.0)).abs() < 1e-6);
    assert!((moved.y - (orig.y + 25.0)).abs() < 1e-6);
}

#[test]
fn hover_cursor_reports_pointer_on_pause_and_grab_on_drag() {
    let (mut engine, id) = sample_widget_engine();
    let (bounds, layout) = {
        let node = engine.sync.view_doc.nodes.get(&id).expect("node");
        let l =
            widget_header_layout(node, node.bounds, node.rotation_rad, 1.0).expect("header layout");
        (node.bounds, l)
    };
    let pause_rect = layout.pause_rect.expect("pause button");
    let pause_screen = engine.camera.world_to_screen(Vec2::new(
        pause_rect.x + pause_rect.width * 0.5,
        pause_rect.y + pause_rect.height * 0.5,
    ));
    let drag_screen = engine.camera.world_to_screen(Vec2::new(
        layout.drag_rect.x + layout.drag_rect.width * 0.5,
        layout.drag_rect.y + layout.drag_rect.height * 0.5,
    ));
    // At rest, hovering over where the hidden pill would sit keeps default cursor.
    engine.pointer_hover_unified(pause_screen);
    assert_eq!(engine.selection_overlay().hover_cursor, "default");

    // Hover widget body -> cross gap bridge -> pause/drag cursors activate cleanly.
    let body_screen = engine.camera.world_to_screen(Vec2::new(
        bounds.x + bounds.width * 0.5,
        bounds.y + bounds.height * 0.5,
    ));
    let gap_screen = engine
        .camera
        .world_to_screen(Vec2::new(layout.pill.x + 12.0, bounds.y - 2.0));
    engine.pointer_hover_unified(body_screen);
    engine.pointer_hover_unified(gap_screen);
    assert_eq!(engine.hovered_node.as_ref(), Some(&id));

    engine.pointer_hover_unified(pause_screen);
    assert_eq!(engine.selection_overlay().hover_cursor, "pointer");

    engine.pointer_hover_unified(drag_screen);
    assert_eq!(engine.selection_overlay().hover_cursor, "grab");
}

fn section_overlap_fixture() -> (CanvasEngine, NodeId, NodeId, Vec2, Vec2, Vec2) {
    let (mut engine, wid) = sample_widget_engine();
    let sec_id = NodeId("sec-overlap".to_owned());
    engine
        .dispatch(&Command::CreateNode {
            node: Node {
                id: sec_id.clone(),
                parent: None,
                bounds: Rect::new(80.0, 100.0, 420.0, 320.0),
                rotation_rad: 0.0,
                z_order: "0a".to_owned(),
                kind: NodeKind::Section {
                    title: "3D PBR Materials".to_owned(),
                    fill: canvas_math::Oklch::new(0.6, 0.0, 0.0, 0.15),
                },
                extra: std::collections::BTreeMap::new(),
            },
            agent_turn: None,
        })
        .expect("create section");
    engine.camera.zoom = 0.5;
    let sec = engine.sync.view_doc.nodes.get(&sec_id).expect("sec");
    let w = engine.sync.view_doc.nodes.get(&wid).expect("wid");
    let sec_hdr = crate::geometry::section_header_rect(sec);
    let wid_layout = widget_header_layout(w, w.bounds, w.rotation_rad, 0.5).expect("layout");
    let overlap_world = Vec2::new(
        wid_layout.drag_rect.x + 12.0,
        sec_hdr.y + sec_hdr.height * 0.5,
    );
    assert!(wid_layout.pill.intersects(sec_hdr));
    assert!(wid_layout.drag_rect.contains_point(overlap_world));
    assert!(sec_hdr.contains_point(overlap_world));
    let overlap_screen = engine.camera.world_to_screen(overlap_world);
    let body_screen = engine.camera.world_to_screen(Vec2::new(
        w.bounds.x + w.bounds.width * 0.5,
        w.bounds.y + w.bounds.height * 0.5,
    ));
    let gap_screen = engine
        .camera
        .world_to_screen(Vec2::new(wid_layout.pill.x + 12.0, w.bounds.y - 3.0));
    (engine, sec_id, wid, overlap_screen, body_screen, gap_screen)
}

#[test]
fn hidden_widget_pill_never_obscures_overlapping_section_pill_at_rest() {
    let (mut engine, sec_id, wid, overlap_screen, body_screen, gap_screen) =
        section_overlap_fixture();

    // At rest: widget pill is omitted from GPU frame and section pill owns hover & double-click.
    let rest_rects = engine.prepare_frame(Vec2::new(1280.0, 800.0)).rect_count();
    let _ = engine.take_needs_redraw();
    engine.pointer_hover_unified(overlap_screen);
    assert_eq!(engine.hovered_node.as_ref(), Some(&sec_id));
    assert!(engine.take_needs_redraw());
    assert_eq!(
        engine.resolve_double_click_at(overlap_screen),
        DoubleClickOutcome::EditSection { node_id: sec_id.0 }
    );

    // Hovering the widget reveals its pill and moving up across the gap keeps widget priority.
    engine.pointer_hover_unified(body_screen);
    assert_eq!(engine.hovered_node.as_ref(), Some(&wid));
    assert!(engine.take_needs_redraw());
    assert!(engine.prepare_frame(Vec2::new(1280.0, 800.0)).rect_count() > rest_rects);

    engine.pointer_hover_unified(gap_screen);
    assert_eq!(engine.hovered_node.as_ref(), Some(&wid));
    engine.pointer_hover_unified(overlap_screen);
    assert_eq!(engine.hovered_node.as_ref(), Some(&wid));
    assert_eq!(
        engine.resolve_double_click_at(overlap_screen),
        DoubleClickOutcome::EditWidgetTitle { node_id: wid.0 }
    );

    // Clearing hover hides the pill again and requests redraw.
    let _ = engine.take_needs_redraw();
    engine.clear_hover();
    assert!(engine.take_needs_redraw());
    assert_eq!(
        engine.prepare_frame(Vec2::new(1280.0, 800.0)).rect_count(),
        rest_rects
    );
}

#[test]
fn hover_highlight_matches_rounded_widget_and_selection_stays_square() {
    let (mut engine, id) = sample_widget_engine();
    let node = engine.sync.view_doc.nodes.get(&id).expect("node");
    let center = engine.camera.world_to_screen(Vec2::new(
        node.bounds.x + node.bounds.width * 0.5,
        node.bounds.y + node.bounds.height * 0.5,
    ));
    engine.pointer_hover_unified(center);
    let hovered_frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
    let hover_rect_start = hovered_frame.rect_floats.len() - crate::RECT_FLOATS_PER_INSTANCE;
    let hover_radius = hovered_frame.rect_floats.get(hover_rect_start + 8).copied();
    assert_eq!(hover_radius, Some(12.0));

    engine.selection.insert(id);
    let selected_frame = engine.prepare_frame(Vec2::new(1280.0, 800.0));
    let sel_rect_idx = selected_frame.rect_count() - 9;
    let sel_radius = selected_frame
        .rect_floats
        .get(sel_rect_idx * crate::RECT_FLOATS_PER_INSTANCE + 8)
        .copied();
    assert_eq!(sel_radius, Some(0.0));
}
