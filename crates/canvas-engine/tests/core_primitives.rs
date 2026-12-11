#![expect(clippy::expect_used, reason = "integration tests assert with expect")]

use canvas_engine::{
    ActionId, ActionToast, CanvasEngine, DoubleClickOutcome, InputModality, InvocationSource,
    KeyPress, MOD_PRIMARY, MOD_SHIFT, ResizeHandle, RotateCorner, SelectionHandleHit, ToastTone,
    ToolMode, WidgetCreateSpec,
};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{BoardId, Command, ConnectorCap, ConnectorEndpoint, Node, NodeId, NodeKind};
use std::collections::BTreeMap;

const VP: Vec2 = Vec2::new(1280.0, 800.0);

fn insert_section(engine: &mut CanvasEngine, id: &str, bounds: Rect, z_order: &str) {
    let node = Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds,
        rotation_rad: 0.0,
        z_order: z_order.to_owned(),
        kind: NodeKind::section("Section", Oklch::new(0.6, 0.1, 200.0, 0.16)),
        extra: BTreeMap::new(),
    };
    engine
        .dispatch(&Command::CreateNode {
            node,
            agent_turn: None,
        })
        .expect("create section");
}

fn insert_connector(
    engine: &mut CanvasEngine,
    id: &str,
    endpoints: (Vec2, Vec2),
    label: Option<&str>,
    z_order: &str,
) {
    let (start, end) = endpoints;
    let min_x = start.x.min(end.x);
    let min_y = start.y.min(end.y);
    let node = Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds: Rect::new(
            min_x,
            min_y,
            (end.x - start.x).abs().max(1.0),
            (end.y - start.y).abs().max(1.0),
        ),
        rotation_rad: 0.0,
        z_order: z_order.to_owned(),
        kind: NodeKind::Connector {
            start: ConnectorEndpoint::Free { pos: start },
            end: ConnectorEndpoint::Free { pos: end },
            color: Oklch::new(0.5, 0.0, 0.0, 1.0),
            width: 2.0,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            routing: canvas_schema::ConnectorRouting::Elbow,
            label: label.map(str::to_owned),
        },
        extra: BTreeMap::new(),
    };
    engine
        .dispatch(&Command::CreateNode {
            node,
            agent_turn: None,
        })
        .expect("create connector");
}

#[test]
fn hit_test_selection_handle_handles_rotated_corners_edges_rotate_and_connectors() {
    let mut engine = CanvasEngine::new(BoardId("handle-hit".to_owned()));
    let card_id = engine
        .create_card(Rect::new(100.0, 100.0, 200.0, 100.0), "Hello")
        .expect("create card");

    // Rotate 90deg around center (200, 150): NW (0,0)->(250,50), SE (200,100)->(150,250).
    let mut rotated = engine.doc().nodes.get(&card_id).expect("card").clone();
    rotated.rotation_rad = core::f64::consts::FRAC_PI_2;
    engine
        .dispatch(&Command::UpdateNodes {
            nodes: vec![rotated],
            agent_turn: None,
        })
        .expect("rotate card");
    engine.selection.insert(card_id);

    assert_eq!(
        engine.hit_test_selection_handle(Vec2::new(250.0, 50.0)),
        Some(SelectionHandleHit::Resize {
            handle: ResizeHandle::Nw
        })
    );
    assert_eq!(
        engine.hit_test_selection_handle(Vec2::new(150.0, 250.0)),
        Some(SelectionHandleHit::Resize {
            handle: ResizeHandle::Se
        })
    );
    assert_eq!(
        engine.hit_test_selection_handle(Vec2::new(200.0, 150.0)),
        None
    );
    assert_eq!(
        engine.hit_test_selection_handle(Vec2::new(268.0, 32.0)),
        Some(SelectionHandleHit::CornerRotate {
            corner: RotateCorner::Nw
        })
    );

    // Touch rotate button only active in Coarse modality: rotated bottom-mid -> (118, 150).
    assert_eq!(
        engine.hit_test_selection_handle(Vec2::new(118.0, 150.0)),
        None
    );
    engine.set_input_modality(InputModality::Coarse);
    assert_eq!(
        engine.hit_test_selection_handle(Vec2::new(118.0, 150.0)),
        Some(SelectionHandleHit::RotateHandle)
    );

    insert_connector(
        &mut engine,
        "conn-1",
        (Vec2::new(400.0, 200.0), Vec2::new(600.0, 200.0)),
        None,
        "z1",
    );
    engine.selection.clear();
    engine.selection.insert(NodeId("conn-1".to_owned()));
    assert_eq!(
        engine.hit_test_selection_handle(Vec2::new(400.0, 200.0)),
        Some(SelectionHandleHit::ConnectorStart)
    );
    assert_eq!(
        engine.hit_test_selection_handle(Vec2::new(600.0, 200.0)),
        Some(SelectionHandleHit::ConnectorEnd)
    );
}

#[test]
fn resolve_double_click_at_follows_canonical_priority_and_respects_read_only() {
    let mut engine = CanvasEngine::new(BoardId("dblclick".to_owned()));
    insert_section(
        &mut engine,
        "sec-1",
        Rect::new(40.0, 60.0, 500.0, 400.0),
        "0a",
    );
    let card_id = engine
        .create_card(Rect::new(80.0, 120.0, 200.0, 140.0), "Card body")
        .expect("create card");
    let widget_id = engine
        .create_widget(
            Rect::new(320.0, 120.0, 180.0, 120.0),
            WidgetCreateSpec {
                bundle_id: "starter.counter".to_owned(),
                title: Some("Counter".to_owned()),
                html: None,
                state_json: "{}".to_owned(),
                summary: None,
            },
        )
        .expect("create widget");
    insert_connector(
        &mut engine,
        "conn-labeled",
        (Vec2::new(80.0, 320.0), Vec2::new(280.0, 320.0)),
        Some("Flow"),
        "z1",
    );
    insert_connector(
        &mut engine,
        "conn-plain",
        (Vec2::new(320.0, 320.0), Vec2::new(500.0, 320.0)),
        None,
        "z2",
    );

    let sec_vis = engine.visible_sections(VP);
    let hdr_pt = Vec2::new(
        sec_vis[0].header_x + sec_vis[0].header_width * 0.5,
        sec_vis[0].header_y + sec_vis[0].header_height * 0.5,
    );
    assert_eq!(
        engine.resolve_double_click_at(hdr_pt),
        DoubleClickOutcome::EditSection {
            node_id: "sec-1".to_owned()
        }
    );
    assert_eq!(
        engine.resolve_double_click_at(Vec2::new(180.0, 320.0)),
        DoubleClickOutcome::EditConnector {
            node_id: "conn-labeled".to_owned()
        }
    );
    assert_eq!(
        engine.resolve_double_click_at(Vec2::new(400.0, 180.0)),
        DoubleClickOutcome::ActivateWidget {
            node_id: widget_id.0
        }
    );
    assert_eq!(
        engine.resolve_double_click_at(Vec2::new(410.0, 320.0)),
        DoubleClickOutcome::EditConnector {
            node_id: "conn-plain".to_owned()
        }
    );

    match engine.resolve_double_click_at(Vec2::new(140.0, 170.0)) {
        DoubleClickOutcome::EditCard { session } => assert_eq!(session.node_id, card_id.0),
        other => panic!("expected EditCard, got {other:?}"),
    }
    engine.end_editing();

    engine.set_read_only(true);
    assert_eq!(
        engine.resolve_double_click_at(Vec2::new(140.0, 170.0)),
        DoubleClickOutcome::None
    );

    engine.set_read_only(false);
    engine.set_tool_mode(ToolMode::Ink);
    assert_eq!(
        engine.resolve_double_click_at(Vec2::new(140.0, 170.0)),
        DoubleClickOutcome::None
    );
}

#[test]
fn read_only_action_context_filters_palette_and_allows_view_actions() {
    let mut engine = CanvasEngine::new(BoardId("ro-palette".to_owned()));
    engine.set_read_only(true);
    engine.set_tool_mode(ToolMode::Hand);

    let palette_ids: Vec<String> = engine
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
            "ui.command_palette",
            "view.zoom_selection",
        ]
    );

    let zoom_in =
        engine.execute_action_with_source(ActionId::ZoomIn, VP, InvocationSource::Shortcut);
    assert!(zoom_in.handled);
    assert!(!zoom_in.prefs_changed);
    assert_eq!(zoom_in.toast, None);
}

#[test]
fn offscreen_content_detection_and_zoom_fit_restore_visibility() {
    let mut engine = CanvasEngine::new(BoardId("nav-offscreen".to_owned()));
    let _ = engine.prepare_frame(VP);
    assert!(
        !engine.is_content_offscreen(),
        "empty board is never offscreen"
    );

    // Place content far from origin (like an imported board).
    let id = engine
        .create_card(Rect::new(20_000.0, 12_000.0, 320.0, 180.0), "Far note")
        .expect("create card");
    let _ = engine.prepare_frame(VP);
    assert!(
        engine.is_content_offscreen(),
        "content far from origin is offscreen"
    );

    // Shift+1 / ZoomFit brings content cleanly back into the viewport.
    let fit = engine.execute_action_with_source(ActionId::ZoomFit, VP, InvocationSource::Shortcut);
    assert!(fit.handled);
    let _ = engine.prepare_frame(VP);
    assert!(
        !engine.is_content_offscreen(),
        "content is visible after ZoomFit"
    );

    // Zoom out and reset to 100%: Mod+0 preserves viewport center instead of jumping to (0, 0).
    let _ = engine.execute_action_with_source(ActionId::ZoomOut, VP, InvocationSource::Shortcut);
    let before_center = Vec2::new(
        engine.camera.origin.x + (VP.x * 0.5) / engine.camera.zoom,
        engine.camera.origin.y + (VP.y * 0.5) / engine.camera.zoom,
    );
    let _ = engine.execute_action_with_source(ActionId::ZoomReset, VP, InvocationSource::Shortcut);
    assert!((engine.camera.zoom - 1.0).abs() < 1e-9);
    let after_center = Vec2::new(
        engine.camera.origin.x + VP.x * 0.5,
        engine.camera.origin.y + VP.y * 0.5,
    );
    assert!((before_center.x - after_center.x).abs() < 1e-5);
    assert!((before_center.y - after_center.y).abs() < 1e-5);

    // Selection fit focuses selected node cleanly.
    engine.selection.insert(id);
    assert!(engine.set_camera(-50_000.0, -50_000.0, 0.5));
    let _ = engine.prepare_frame(VP);
    assert!(engine.is_content_offscreen());
    let sel_fit =
        engine.execute_action_with_source(ActionId::ZoomSelection, VP, InvocationSource::Shortcut);
    assert!(sel_fit.handled);
    let _ = engine.prepare_frame(VP);
    assert!(!engine.is_content_offscreen());
}

#[test]
fn read_only_action_context_blocks_mutating_shortcuts_with_view_only_toast() {
    let mut engine = CanvasEngine::new(BoardId("ro-shortcuts".to_owned()));
    engine.set_read_only(true);
    engine.set_tool_mode(ToolMode::Hand);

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
        let out = engine.handle_key_down(
            &KeyPress {
                key,
                code,
                mods,
                now_ms,
            },
            VP,
        );
        assert!(!out.handled);
        assert_eq!(out.toast, view_only_toast);
    }
    assert_eq!(engine.tool_mode, ToolMode::Hand);

    let esc = engine.handle_key_down(
        &KeyPress {
            key: "Escape",
            code: "Escape",
            mods: 0,
            now_ms: 160,
        },
        VP,
    );
    assert!(!esc.handled);
    assert_eq!(esc.toast, None);
}

#[test]
fn action_outcomes_report_exact_prefs_changed_flag() {
    let mut engine = CanvasEngine::new(BoardId("prefs-action".to_owned()));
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
        let out = engine.execute_action_with_source(action, VP, source);
        assert!(out.handled);
        assert_eq!(out.prefs_changed, expected_prefs_changed);
    }
}

#[test]
fn key_outcomes_propagate_prefs_changed_flag() {
    let mut engine = CanvasEngine::new(BoardId("prefs-key".to_owned()));
    let eraser_mode = engine.handle_key_down(
        &KeyPress {
            key: "E",
            code: "KeyE",
            mods: MOD_SHIFT,
            now_ms: 200,
        },
        VP,
    );
    assert!(eraser_mode.handled);
    assert!(eraser_mode.prefs_changed);
}
