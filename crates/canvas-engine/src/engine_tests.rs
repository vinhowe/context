use super::*;
use crate::test_kit::{
    TestBoard, TestPair, VP, assert_rect_approx as assert_rect_tol, make_media, make_section,
    sample, sample_p, take_presence,
};
use canvas_schema::{CardChrome, ConnectorEndpoint, MediaSource, TextAlign, TextSizing};
use canvas_sync::TextCrdt;
use std::collections::BTreeMap;

fn assert_rect_approx(actual: Rect, expected: Rect) {
    assert_rect_tol(actual, expected, 1e-4);
}

#[test]
fn dispatch_undo_redo_and_invariants_round_trip() {
    let mut b = TestBoard::new("demo");
    let id = b.add_card(Rect::new(10.0, 20.0, 200.0, 120.0), "Card 1");
    assert!(b.check_invariants().is_ok());

    b.dispatch(&Command::TranslateNodes {
        ids: vec![id.clone()],
        delta: Vec2::new(50.0, -10.0),
        agent_turn: None,
    })
    .unwrap();
    assert!((b.bounds(&id).x - 60.0).abs() < 1e-9);

    assert!(b.undo());
    assert!((b.bounds(&id).x - 10.0).abs() < 1e-9);
    assert!(b.redo());
    assert!((b.bounds(&id).x - 60.0).abs() < 1e-9);

    let frame = b.prepare_frame(Vec2::new(1280.0, 720.0));
    assert_eq!(frame.rect_count(), 1);
}

#[test]
fn ink_stroke_commits_on_up_and_discards_on_palm_cancel() {
    let mut b = TestBoard::new("ink-test");
    b.set_tool_mode(ToolMode::Ink);

    b.handle_input(&InputEvent::PointerDown(sample(10.0, 10.0, 100)));
    b.handle_input(&InputEvent::PointerMove(vec![
        sample(25.0, 20.0, 108),
        sample(40.0, 35.0, 116),
    ]));
    assert!(b.prepare_frame(Vec2::new(800.0, 600.0)).ink_segment_count() >= 1);
    b.handle_input(&InputEvent::PointerCancel);
    assert!(b.doc().nodes.is_empty());

    b.draw_stroke(&[(10.0, 10.0, 200), (50.0, 50.0, 208), (80.0, 60.0, 216)]);
    assert_eq!(b.doc().nodes.len(), 1);
    assert!(b.check_invariants().is_ok());
    assert!(b.undo());
    assert!(b.doc().nodes.is_empty());
}

#[test]
fn vector_split_eraser_splits_stroke_and_undoes_atomically() {
    let mut b = TestBoard::new("erase-test");
    draw_horizontal_ink(&mut b, 50.0, 10);
    assert_eq!(b.doc().nodes.len(), 1);

    assert_eq!(b.toggle_previous_tool(), ToolMode::Eraser);
    b.draw_stroke(&[(60.0, 20.0, 200), (60.0, 80.0, 216), (60.0, 80.0, 224)]);
    assert_eq!(b.doc().nodes.len(), 2);
    assert!(b.check_invariants().is_ok());

    assert!(b.undo());
    assert_eq!(b.doc().nodes.len(), 1);
    assert!(b.redo());
    assert_eq!(b.doc().nodes.len(), 2);
}

#[test]
fn whole_stroke_eraser_removes_entire_continuous_stroke() {
    let mut b = TestBoard::new("whole-erase");
    draw_horizontal_ink(&mut b, 50.0, 10);
    assert_eq!(b.doc().nodes.len(), 1);

    b.prefs.eraser_mode = canvas_schema::EraserMode::WholeStroke;
    b.set_tool_mode(ToolMode::Eraser);
    b.handle_input(&InputEvent::PointerDown(sample(60.0, 50.0, 200)));

    assert_eq!(b.doc().nodes.len(), 1);
    let preview = b.prepare_frame(Vec2::new(800.0, 600.0));
    assert!((preview.ink_floats[7] - 1.0).abs() < 0.01);
    assert_eq!(preview.draw_op_count(), 1);
    assert!((preview.draw_ops[0] - DRAW_OP_INK).abs() < 0.01);
    assert!(preview.draw_ops[3] < 0.35);

    b.handle_input(&InputEvent::PointerUp(sample(60.0, 50.0, 210)));
    assert!(b.doc().nodes.is_empty());
    assert!(b.undo());
    assert_eq!(b.doc().nodes.len(), 1);
}

#[test]
fn dimmed_stroke_preserves_z_order_between_opaque_strokes() {
    let mut b = TestBoard::new("z-order");
    b.set_tool_mode(ToolMode::Ink);
    for &(y, t) in &[(40.0, 10_i64), (200.0, 100), (40.0, 200)] {
        b.draw_stroke(&[(0.0, y, t), (100.0, y, t + 10), (100.0, y, t + 20)]);
    }
    b.prefs.eraser_mode = canvas_schema::EraserMode::WholeStroke;
    b.set_tool_mode(ToolMode::Eraser);
    b.handle_input(&InputEvent::PointerDown(sample(50.0, 200.0, 300)));

    let frame = b.prepare_frame(Vec2::new(800.0, 600.0));
    assert_eq!(frame.draw_op_count(), 3);
    assert!((frame.draw_ops[3] - 1.0).abs() < 0.01);
    assert!(frame.draw_ops[DRAW_OP_FLOATS + 3] < 0.35);
    assert!((frame.draw_ops[DRAW_OP_FLOATS * 2 + 3] - 1.0).abs() < 0.01);
}

#[test]
fn draw_ops_interleave_cards_and_ink_in_exact_z_order_and_respect_theme() {
    let mut b = TestBoard::new("z-interleave");
    b.add_card(Rect::new(40.0, 40.0, 220.0, 120.0), "Bottom Card");
    b.draw_ink(&[(60.0, 60.0, 10), (180.0, 120.0, 20), (180.0, 120.0, 30)]);
    b.add_card(Rect::new(120.0, 80.0, 220.0, 120.0), "Top Card");

    b.set_theme_dark(false);
    let frame = b.prepare_frame(Vec2::new(800.0, 600.0));
    let (r, g, i) = (DRAW_OP_RECT, DRAW_OP_GLYPH, DRAW_OP_INK);
    assert!(
        frame
            .draw_ops
            .chunks_exact(DRAW_OP_FLOATS)
            .map(|c| c[0])
            .eq([r, g, i, r, g])
    );
    assert_eq!(frame.rect_count(), 2);
    // Light mode card surface is bright white (linear RGB ~ 1.0).
    assert!(frame.rect_floats[4] > 0.95);

    assert!(b.register_font("sans-regular".to_owned(), vec![1, 2, 3, 4]));
    assert!(!b.register_font("sans-regular".to_owned(), vec![1, 2, 3, 4]));
    assert_eq!(b.fonts().count(), 1);
}

#[test]
fn keymap_handles_spring_loaded_eraser_and_user_overrides() {
    let mut b = TestBoard::new("keys");
    let vp = Vec2::new(1000.0, 700.0);
    b.set_tool_mode(ToolMode::Ink);

    assert!(b.press_key("e", "KeyE", 0, 1_000, vp).handled);
    assert_eq!(b.tool_mode, ToolMode::Eraser);
    assert!(b.handle_key_up("KeyE", 1_260).handled);
    assert_eq!(b.tool_mode, ToolMode::Ink);

    let _ = b.press_key("e", "KeyE", 0, 2_000, vp);
    assert!(!b.handle_key_up("KeyE", 2_050).handled);
    assert_eq!(b.tool_mode, ToolMode::Eraser);

    b.prefs
        .keybind_overrides
        .insert("tool.ink".to_owned(), "M".to_owned());
    assert!(b.press_key("m", "KeyM", 0, 3_000, vp).handled);
    assert_eq!(b.tool_mode, ToolMode::Ink);

    let results = b.search_actions("rub", true);
    assert_eq!(results.first().map(|a| a.id.as_str()), Some("tool.eraser"));
    let all = b.search_actions("", true);
    let undo = all.iter().find(|a| a.id == "edit.undo");
    assert!(undo.is_some_and(|a| !a.enabled && a.shortcut.as_deref() == Some("⌘Z")));
}

#[test]
fn two_engines_sync_strokes_and_erases_via_server() {
    let mut pair = TestPair::named("sync-e2e", "web-1", "Web", "ipad-1", "iPad");
    pair.a.draw_ink(&[(0.0, 0.0, 10), (50.0, 50.0, 20)]);
    pair.b.draw_ink(&[(100.0, 100.0, 10), (150.0, 150.0, 20)]);
    pair.sync_both();

    assert_eq!(pair.a.doc().nodes.len(), 2);
    assert_eq!(pair.b.doc().nodes.len(), 2);
    assert_eq!(pair.a.doc().canonical_hash(), pair.b.doc().canonical_hash());
}

#[test]
fn reloaded_client_even_with_same_id_never_collides_or_drops_strokes() {
    let board = BoardId("reload-test".to_owned());
    let mut server = canvas_sync::SyncServerState::new(board.clone());

    // Session 1 draws a stroke and syncs it to the server.
    let mut s1 = TestBoard::from_engine(CanvasEngine::with_client(
        board.clone(),
        ClientId("tab-1".to_owned()),
        "Web".to_owned(),
        false,
    ));
    s1.sync_connected();
    s1.draw_ink(&[(10.0, 10.0, 10), (60.0, 60.0, 20)]);
    for msg in s1.drain_sync_outbox() {
        if let SyncClientMsg::PushPatch { op_id, patch } = msg {
            let _ = server.handle_push(op_id, patch);
        }
    }
    assert_eq!(server.doc.nodes.len(), 1);

    // Session 2 starts fresh after reload (same ClientId), receives snapshot, and draws a second stroke.
    let mut s2 = TestBoard::from_engine(CanvasEngine::with_client(
        board,
        ClientId("tab-1".to_owned()),
        "Web".to_owned(),
        false,
    ));
    s2.sync_connected();
    let _ = s2.receive_sync_msg(server.snapshot_msg());
    let _ = s2.drain_sync_outbox();

    s2.draw_ink(&[(120.0, 120.0, 30), (180.0, 180.0, 40)]);
    assert_eq!(s2.doc().nodes.len(), 2);
    for msg in s2.drain_sync_outbox() {
        if let SyncClientMsg::PushPatch { op_id, patch } = msg {
            match server.handle_push(op_id, patch) {
                canvas_sync::PushOutcome::Broadcast(reply)
                | canvas_sync::PushOutcome::IdempotentAck(reply)
                | canvas_sync::PushOutcome::Rejected(reply) => {
                    let _ = s2.receive_sync_msg(reply);
                }
            }
        }
    }
    assert_eq!(server.doc.nodes.len(), 2);
    assert_eq!(s2.doc().nodes.len(), 2);
}

#[test]
fn remote_ephemeral_wet_ink_renders_mid_draw_and_clears_on_cancel() {
    let mut pair = TestPair::named("wet-ink-live", "drawer", "Drawer", "viewer", "Viewer");
    pair.a.set_tool_mode(ToolMode::Ink);
    pair.a
        .handle_input(&InputEvent::PointerDown(sample(10.0, 10.0, 10)));
    pair.a.handle_input(&InputEvent::PointerMove(vec![
        sample(30.0, 20.0, 20),
        sample(55.0, 45.0, 30),
    ]));
    pair.a.queue_presence_screen(Some(Vec2::new(55.0, 45.0)));

    let wet_msg = take_presence(&mut pair.a);
    assert!(matches!(
        wet_msg.ephemeral.as_ref().and_then(|e| e.draft.as_ref()),
        Some(canvas_schema::EphemeralDraft::WetInk { .. })
    ));

    let _ = pair.b.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![wet_msg],
    });
    assert!(pair.b.doc().nodes.is_empty());
    for _ in 0..30 {
        let _ = pair.b.step_presence(1.0 / 60.0);
    }
    assert!(
        pair.b
            .prepare_frame(Vec2::new(800.0, 600.0))
            .ink_segment_count()
            >= 2
    );

    pair.a.handle_input(&InputEvent::PointerCancel);
    let clear_msg = take_presence(&mut pair.a);
    assert!(clear_msg.ephemeral.is_none());
    let _ = pair.b.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![clear_msg],
    });
    assert_eq!(
        pair.b
            .prepare_frame(Vec2::new(800.0, 600.0))
            .ink_segment_count(),
        0
    );
}

#[test]
fn focus_swap_editing_syncs_loro_text_and_projects_semantic_math() {
    let mut pair = TestPair::named("focus-swap", "peer-a", "A", "peer-b", "B");
    let id = pair
        .a
        .add_card(Rect::new(20.0, 20.0, 300.0, 140.0), "# Math\n\n$x^2$");
    let session = pair.a.begin_editing_at(Vec2::new(40.0, 35.0)).unwrap();
    assert_eq!(session.node_id, id.0);
    assert!(!session.use_upright_lens);

    let _ = pair.sync_a_to_b();
    let tree = pair.b.semantic_tree();
    assert_eq!(tree.reading_order.len(), 1);
    assert_eq!(tree.reading_order[0].heading_level, Some(1));
    assert!(tree.reading_order[0].label.contains("x squared"));
    assert!(
        tree.reading_order[0]
            .math_ml
            .as_deref()
            .is_some_and(|m| m.contains("<msup>"))
    );
}

#[test]
fn select_marquee_drag_snap_and_duplicate_work_atomically() {
    let mut b = TestBoard::new("select-3a");
    let vp = Vec2::new(800.0, 600.0);
    let a = b.add_card(Rect::new(40.0, 40.0, 120.0, 80.0), "Card A");
    let c = b.add_card(Rect::new(240.0, 40.0, 120.0, 80.0), "Card B");

    b.set_tool_mode(ToolMode::Select);
    b.select_pointer_down(Vec2::new(10.0, 10.0), false);
    b.select_pointer_move(Vec2::new(380.0, 140.0), false);
    b.select_pointer_up(Vec2::new(380.0, 140.0));
    assert_eq!(b.selection.len(), 2);

    let _ = b.run_action(ActionId::NudgeRight, vp);
    assert!((b.bounds(&a).x - 41.0).abs() < 1e-6);
    assert!((b.bounds(&c).x - 241.0).abs() < 1e-6);
    assert!(b.undo());
    assert!((b.bounds(&a).x - 40.0).abs() < 1e-6);

    let _ = b.run_action(ActionId::ClearSelection, vp);
    b.select_pointer_down(Vec2::new(80.0, 70.0), false);
    b.select_pointer_move(Vec2::new(80.0, 73.0), false);
    assert!(!b.selection_overlay().snap_guides.is_empty());
    b.select_pointer_up(Vec2::new(80.0, 73.0));
    assert!((b.bounds(&a).y - 40.0).abs() < 1e-6);

    let _ = b.run_action(ActionId::DuplicateSelection, vp);
    assert_eq!(b.doc().nodes.len(), 3);
    let dup_id = b.selection.iter().next().unwrap().clone();
    assert_ne!(dup_id, a);
    assert_eq!(b.sync.text.get_text(&dup_id.0), "Card A");
}

#[test]
fn loose_text_click_auto_width_drag_auto_height_and_empty_auto_delete() {
    let mut b = TestBoard::new("loose-text");
    b.set_tool_mode(ToolMode::Text);
    b.select_pointer_down(Vec2::new(100.0, 100.0), false);
    b.select_pointer_up(Vec2::new(100.0, 100.0));
    let session = b.active_edit_session().unwrap();
    assert_eq!(session.style.chrome, CardChrome::Loose);
    assert_eq!(session.style.sizing, TextSizing::AutoWidth);
    assert_eq!(b.tool_mode, ToolMode::Select);

    b.end_editing();
    assert!(b.doc().nodes.is_empty());

    b.set_tool_mode(ToolMode::Text);
    b.select_pointer_down(Vec2::new(50.0, 50.0), false);
    b.select_pointer_move(Vec2::new(260.0, 90.0), false);
    b.select_pointer_up(Vec2::new(260.0, 90.0));
    let session2 = b.active_edit_session().unwrap();
    assert_eq!(session2.style.sizing, TextSizing::AutoHeight);
    let node_id = NodeId(session2.node_id);
    let _ = b.splice_text(&node_id, 0, 0, "IBM Plex Mono note", 18);
    b.end_editing();
    assert_eq!(b.doc().nodes.len(), 1);

    b.set_selection_font(TextFont::Mono);
    b.set_selection_align(TextAlign::Center);
    b.adjust_selection_font_size(4.0);
    let style = b.selection_overlay().active_text_style.unwrap();
    assert_eq!(style.font, PropertyState::Same(TextFont::Mono));
    assert_eq!(style.align, PropertyState::Same(TextAlign::Center));
    assert!((style.base_font_size.as_same().copied().unwrap() - 20.0).abs() < 1e-6);
}

#[test]
fn text_tool_clicks_existing_loose_text_into_edit_mode_without_hijacking_cards() {
    let mut b = TestBoard::new("text-tool-click-existing");
    b.set_tool_mode(ToolMode::Text);
    b.select_pointer_down(Vec2::new(100.0, 100.0), false);
    b.select_pointer_up(Vec2::new(100.0, 100.0));
    let loose_id = NodeId(b.active_edit_session().unwrap().node_id);
    let _ = b.splice_text(&loose_id, 0, 0, "Label", 5);
    b.end_editing();

    let hit = geometry::rect_center(b.bounds(&loose_id));
    b.set_tool_mode(ToolMode::Text);
    b.select_pointer_down(hit, false);
    b.select_pointer_up(hit);
    assert_eq!(b.active_edit_session().unwrap().node_id, loose_id.0);
    assert_eq!(b.tool_mode, ToolMode::Select);
    b.end_editing();

    let card_id = b.add_card(Rect::new(300.0, 100.0, 200.0, 140.0), "Framed");
    b.set_tool_mode(ToolMode::Text);
    b.select_pointer_down(Vec2::new(360.0, 150.0), false);
    b.select_pointer_up(Vec2::new(360.0, 150.0));
    let created = b.active_edit_session().unwrap();
    assert_ne!(created.node_id, card_id.0);
    assert_eq!(created.style.chrome, CardChrome::Loose);
}

fn card_layout(
    engine: &CanvasEngine,
    id: &NodeId,
) -> (Rect, std::sync::Arc<canvas_layout::CardLayout>) {
    let n = engine.doc().nodes.get(id).unwrap();
    let NodeKind::Card {
        text_key, style, ..
    } = &n.kind
    else {
        panic!("expected card");
    };
    let text = engine.sync.text.get_text(text_key);
    let eff = engine
        .effective_scene()
        .effective_node_bounds(&engine.sync.text, n);
    (eff, engine.layout_card(&text, n.bounds.width, style))
}

fn assert_selection_matches_card(
    engine: &CanvasEngine,
    id: &NodeId,
) -> (ScreenBox, std::sync::Arc<canvas_layout::CardLayout>) {
    let sb = engine.selection_overlay().selection_box.unwrap();
    let (eff, layout) = card_layout(engine, id);
    let z = Camera::clamped_zoom(engine.camera.zoom);
    assert!((sb.width - eff.width * z).abs() < 1e-4 && (sb.height - eff.height * z).abs() < 1e-4);
    (sb, layout)
}

fn stroke_endpoint(stroke: &canvas_schema::InkStroke) -> Vec2 {
    stroke.points.iter().fold(stroke.origin, |cur, pt| {
        Vec2::new(cur.x + f64::from(pt.dx), cur.y + f64::from(pt.dy))
    })
}

#[test]
fn auto_height_card_resize_clamps_to_rendered_content() {
    let mut b = TestBoard::new("card-resize-clamp");
    let id = b.add_card(
        Rect::new(100.0, 100.0, 300.0, 150.0),
        "# Card 18\n\nWrite Markdown or $E = mc^2$",
    );
    b.set_tool_mode(ToolMode::Select);
    b.select(&[&id]);

    let se = b.handle_pos(ResizeHandle::Se);
    b.select_pointer_down(se, false);
    b.select_pointer_move(Vec2::new(160.0, 160.0), false);

    let (mid_box, mid_layout) = assert_selection_matches_card(&b, &id);
    assert!(mid_box.width >= 120.0 - 1e-4);
    assert!((mid_box.height - mid_layout.size_height).abs() < 1e-4);

    b.select_pointer_up(Vec2::new(160.0, 160.0));
    let persisted = b.bounds(&id);
    let (final_box, _) = assert_selection_matches_card(&b, &id);
    assert!((persisted.width - final_box.width).abs() < 1e-4);
    assert!((persisted.height - final_box.height).abs() < 1e-4);
}

#[test]
fn legacy_undersized_card_selection_and_hit_test_match_rendered_card() {
    let mut b = TestBoard::new("legacy-card");
    let legacy_id = b.add_card(
        Rect::new(400.0, 100.0, 70.0, 80.0),
        "# Card 18\n\nWrite Markdown or $E = mc^2$",
    );
    b.set_tool_mode(ToolMode::Select);
    b.select(&[&legacy_id]);
    let (leg_box, _) = assert_selection_matches_card(&b, &legacy_id);
    assert!(leg_box.width >= 120.0 - 1e-4);
    assert!(leg_box.height > 80.0);

    b.selection.clear();
    let bottom_pt = Vec2::new(450.0, 100.0 + leg_box.height - 10.0);
    b.select_pointer_down(bottom_pt, false);
    b.select_pointer_up(bottom_pt);
    assert!(b.selection.contains(&legacy_id));
}

#[test]
fn group_rotation_rotates_ink_rigidly_with_cards_and_undoes_cleanly() {
    let mut b = TestBoard::new("ink-rotate");
    let ink_id = b.draw_ink(&[
        (100.0, 100.0, 10),
        (150.0, 100.0, 20),
        (200.0, 100.0, 30),
        (200.0, 100.0, 40),
    ]);
    let card_id = b.add_card(Rect::new(260.0, 80.0, 140.0, 120.0), "Note");

    b.set_tool_mode(ToolMode::Select);
    b.set_input_modality(InputModality::Coarse);
    b.select(&[&ink_id, &card_id]);

    let orig_ink = b.node(&ink_id).clone();
    let overlay = b.selection_overlay();
    let rot_handle = overlay.rotate_handle.unwrap();
    let sb = overlay.selection_box.as_ref().unwrap();
    let pivot = Vec2::new(sb.x + sb.width * 0.5, sb.y + sb.height * 0.5);

    // Generous rotate touch target: grabbing 18px off-center starts rotation.
    let grab_pt = Vec2::new(rot_handle.x + 18.0, rot_handle.y);
    b.select_pointer_down(grab_pt, false);
    assert!(matches!(b.tool, ToolState::Rotating(_)));

    let start_vec = grab_pt - pivot;
    let target_pt = Vec2::new(pivot.x - start_vec.y, pivot.y + start_vec.x);
    b.select_pointer_move(target_pt, false);
    b.select_pointer_up(target_pt);

    assert!((b.node(&card_id).rotation_rad - core::f64::consts::FRAC_PI_2).abs() < 0.02);
    let rotated_ink = b.node(&ink_id);
    assert!(rotated_ink.rotation_rad.abs() < 1e-9);
    let (NodeKind::Ink(rot_stroke), NodeKind::Ink(orig_stroke)) =
        (&rotated_ink.kind, &orig_ink.kind)
    else {
        panic!("expected ink nodes");
    };
    let rot_vec = stroke_endpoint(rot_stroke) - rot_stroke.origin;
    assert!(rot_vec.x.abs() < 1.0 && (rot_vec.y - 100.0).abs() < 1.0);
    let exp = Vec2::new(
        pivot.x - (orig_stroke.origin.y - pivot.y),
        pivot.y + (orig_stroke.origin.x - pivot.x),
    );
    assert!((rot_stroke.origin - exp).length_sq() < 1.0);

    assert!(b.undo());
    assert_eq!(b.node(&ink_id), &orig_ink);
}

#[test]
fn unified_pointer_routes_hand_pan_and_ink() {
    let mut b = TestBoard::new("unified-pointer");
    b.set_tool_mode(ToolMode::Hand);
    b.pointer_down_unified(sample(100.0, 100.0, 10), 0, false);
    b.pointer_move_unified(&[sample(140.0, 120.0, 18)], 0);
    assert_eq!(b.selection_overlay().hover_cursor, "grabbing");
    b.pointer_up_unified(sample(140.0, 120.0, 24));
    assert!((b.camera.origin.x + 40.0).abs() < 1e-6);
    assert!((b.camera.origin.y + 20.0).abs() < 1e-6);
    b.reset_camera();

    b.set_tool_mode(ToolMode::Ink);
    b.pointer_down_unified(sample(100.0, 100.0, 30), 0, false);
    b.pointer_move_unified(&[sample(160.0, 100.0, 38)], 0);
    b.pointer_up_unified(sample(200.0, 100.0, 46));
    assert_eq!(b.doc().nodes.len(), 1);
}

#[test]
fn ink_selection_style_and_context_menu_project_from_rust() {
    let mut b = TestBoard::new("unified-context");
    b.set_tool_mode(ToolMode::Ink);
    b.pointer_down_unified(sample(100.0, 100.0, 30), 0, false);
    b.pointer_move_unified(&[sample(160.0, 100.0, 38)], 0);
    b.pointer_up_unified(sample(200.0, 100.0, 46));
    let ink_id = b.doc().nodes.keys().next().unwrap().clone();

    let ink_menu = b.prepare_context_menu_at(Vec2::new(150.0, 100.0), true);
    assert!(b.selection.contains(&ink_id));
    assert!(
        ink_menu
            .iter()
            .any(|a| a.id == "edit.delete_selection" && a.destructive)
    );
    assert!(ink_menu.iter().any(|a| a.id == "edit.duplicate_selection"));

    let initial_width = b
        .selection_overlay()
        .active_ink_style
        .unwrap()
        .base_width
        .as_same()
        .copied()
        .unwrap();
    b.set_selection_ink_color(Oklch::new(0.62, 0.21, 25.0, 1.0));
    b.adjust_selection_ink_width(3.0);
    let updated = b.selection_overlay().active_ink_style.unwrap();
    assert!((updated.color.as_same().unwrap().h - 25.0).abs() < 1e-4);
    assert!((updated.base_width.as_same().copied().unwrap() - (initial_width + 3.0)).abs() < 1e-4);
    assert!(b.undo());
    let reverted = b.selection_overlay().active_ink_style.unwrap();
    assert!((reverted.base_width.as_same().copied().unwrap() - initial_width).abs() < 1e-4);

    let empty_menu = b.prepare_context_menu_at(Vec2::new(700.0, 500.0), false);
    assert!(b.selection.is_empty());
    assert!(empty_menu.iter().any(|a| a.id == "tool.card"));
}

#[test]
fn freehand_lasso_selects_cards_and_ink_and_hands_off_to_select() {
    let mut b = TestBoard::new("lasso-3b");
    let card_in = b.add_card(Rect::new(100.0, 100.0, 120.0, 80.0), "Inside");
    let card_out = b.add_card(Rect::new(500.0, 500.0, 120.0, 80.0), "Outside");
    b.set_tool_mode(ToolMode::Ink);
    b.drag_unified((140.0, 220.0), (190.0, 220.0), 10, 0);
    let ink_in = b
        .doc()
        .nodes
        .keys()
        .find(|id| id.0.starts_with("ink-"))
        .unwrap()
        .clone();

    let vp = Vec2::new(1000.0, 700.0);
    assert!(b.press_key("l", "KeyL", 0, 50, vp).handled);
    assert_eq!(b.tool_mode, ToolMode::Lasso);

    b.pointer_down_unified(sample(60.0, 60.0, 60), 0, false);
    b.pointer_move_unified(
        &[
            sample(280.0, 60.0, 70),
            sample(280.0, 280.0, 80),
            sample(60.0, 280.0, 90),
        ],
        0,
    );
    assert!(b.selection_overlay().lasso_polygon.len() >= 4);
    b.pointer_up_unified(sample(60.0, 60.0, 100));

    assert_eq!(b.tool_mode, ToolMode::Select);
    assert!(b.selection.contains(&card_in));
    assert!(b.selection.contains(&ink_in));
    assert!(!b.selection.contains(&card_out));
}

fn setup_grouped_cards() -> (TestBoard, NodeId, NodeId, NodeId) {
    let mut b = TestBoard::new("groups-3b");
    let vp = Vec2::new(1000.0, 700.0);
    let a = b.add_card(Rect::new(80.0, 80.0, 120.0, 80.0), "Alpha");
    let c = b.add_card(Rect::new(260.0, 80.0, 120.0, 80.0), "Beta");
    b.select(&[&a, &c]);
    assert!(b.press_key("g", "KeyG", MOD_PRIMARY, 100, vp).handled);
    let group_id = b.selection.iter().next().unwrap().clone();
    (b, group_id, a, c)
}

#[test]
fn groups_bundle_move_and_drill_in_on_double_click() {
    let (mut b, group_id, a, c) = setup_grouped_cards();
    assert!(matches!(b.node(&group_id).kind, NodeKind::Group));
    assert_eq!(b.node(&a).parent, Some(group_id.clone()));

    b.selection.clear();
    b.pointer_down_unified(sample(110.0, 110.0, 110), 0, false);
    assert!(b.selection.contains(&group_id));
    b.pointer_move_unified(&[sample(160.0, 140.0, 120)], 0);
    b.pointer_up_unified(sample(160.0, 140.0, 130));
    assert!((b.bounds(&a).x - 130.0).abs() < 1e-4);
    assert!((b.bounds(&c).x - 310.0).abs() < 1e-4);

    assert!(b.begin_editing_at(Vec2::new(150.0, 130.0)).is_none());
    assert_eq!(b.entered_group, Some(group_id));
    assert!(b.selection.contains(&a));
    assert!(b.begin_editing_at(Vec2::new(150.0, 130.0)).is_some());
    b.end_editing();
}

#[test]
fn groups_project_semantic_children_and_ungroup_atomically() {
    let (mut b, group_id, a, _) = setup_grouped_cards();
    let vp = Vec2::new(1000.0, 700.0);
    let tree = b.semantic_tree();
    let g_sem = tree
        .reading_order
        .iter()
        .find(|n| n.id == group_id)
        .unwrap();
    assert_eq!(g_sem.children.len(), 2);

    assert!(
        b.press_key("g", "KeyG", MOD_PRIMARY | MOD_SHIFT, 200, vp)
            .handled
    );
    assert!(!b.doc().nodes.contains_key(&group_id));
    assert_eq!(b.node(&a).parent, None);
    assert!(b.undo());
    assert!(b.doc().nodes.contains_key(&group_id));
    assert_eq!(b.node(&a).parent, Some(group_id));
}

fn setup_section_with_card() -> (TestBoard, NodeId, NodeId) {
    let mut b = TestBoard::new("sections-3b");
    let vp = Vec2::new(1200.0, 800.0);
    let card = b.add_card(Rect::new(50.0, 50.0, 120.0, 80.0), "Loose card");
    assert!(b.press_key("S", "KeyS", MOD_SHIFT, 10, vp).handled);
    b.drag_unified((300.0, 100.0), (700.0, 400.0), 20, 0);
    let sec_id = b.selection.iter().next().unwrap().clone();

    b.selection.clear();
    b.drag_unified((80.0, 80.0), (420.0, 220.0), 50, 0);
    (b, sec_id, card)
}

#[test]
fn sections_auto_reparent_and_move_children_together() {
    let (mut b, sec_id, card) = setup_section_with_card();
    let vp = Vec2::new(1200.0, 800.0);
    assert_eq!(b.visible_sections(vp).len(), 1);
    assert!(b.prepare_frame(vp).rect_count() >= 1);
    assert_eq!(b.node(&card).parent, Some(sec_id.clone()));

    let card_before = b.bounds(&card);
    let hdr = &b.visible_sections(vp)[0];
    let hdr_pt = Vec2::new(hdr.header_x + 15.0, hdr.header_y + 10.0);
    b.selection.clear();
    b.pointer_down_unified(sample(hdr_pt.x, hdr_pt.y, 80), 0, false);
    assert!(b.selection.contains(&sec_id));
    b.pointer_move_unified(&[sample(hdr_pt.x + 40.0, hdr_pt.y + 30.0, 90)], 0);
    b.pointer_up_unified(sample(hdr_pt.x + 40.0, hdr_pt.y + 30.0, 100));
    let card_after = b.bounds(&card);
    assert!((card_after.x - (card_before.x + 40.0)).abs() < 1.0);
    assert!((card_after.y - (card_before.y + 30.0)).abs() < 1.0);
}

#[test]
fn sections_resize_without_squishing_children() {
    let (mut b, sec_id, card) = setup_section_with_card();
    let card_before = b.bounds(&card);
    b.select(&[&sec_id]);
    let se = b.handle_pos(ResizeHandle::Se);
    b.drag_unified((se.x, se.y), (se.x + 120.0, se.y + 80.0), 110, 0);
    assert_eq!(b.bounds(&card), card_before);
    assert!(b.bounds(&sec_id).width > 480.0);
    assert!(b.check_invariants().is_ok());
}

#[test]
fn marquee_inside_populated_section_selects_children_not_section() {
    let (mut b, sec_id, card) = setup_section_with_card();
    let card_b = b.bounds(&card);
    let sec_b = b.bounds(&sec_id);

    b.selection.clear();
    b.drag_unified(
        (sec_b.x + 20.0, sec_b.y + 20.0),
        (
            card_b.x + card_b.width + 20.0,
            card_b.y + card_b.height + 20.0,
        ),
        200,
        0,
    );
    assert!(b.selection.contains(&card));
    assert!(!b.selection.contains(&sec_id));

    b.selection.clear();
    b.click_unified(sec_b.x + sec_b.width, sec_b.y + 80.0, 230, 0);
    assert!(b.selection.contains(&sec_id));
}

fn setup_bound_connector() -> (TestBoard, NodeId, NodeId, NodeId) {
    let mut b = TestBoard::new("connectors-3b");
    let vp = Vec2::new(1200.0, 800.0);
    let a = b.add_card(Rect::new(80.0, 120.0, 140.0, 100.0), "Source");
    let c = b.add_card(Rect::new(400.0, 260.0, 140.0, 100.0), "Target");
    assert!(b.press_key("a", "KeyA", 0, 10, vp).handled);
    b.pointer_down_unified(sample(220.0, 170.0, 20), 0, false);
    b.pointer_move_unified(&[sample(400.0, 310.0, 30)], 0);
    assert!(b.selection_overlay().connector_snap_point.is_some());
    assert!(b.prepare_frame(vp).ink_segment_count() >= 3);
    b.pointer_up_unified(sample(400.0, 310.0, 40));
    let conn_id = b.selection.iter().next().unwrap().clone();
    (b, conn_id, a, c)
}

#[test]
fn elbow_connectors_bind_render_and_project_semantic_edges() {
    let (mut b, conn_id, a, c) = setup_bound_connector();
    let vp = Vec2::new(1200.0, 800.0);
    assert_connector_endpoints_bound(&b, &conn_id, &a, &c);
    assert!(b.prepare_frame(vp).ink_segment_count() >= 3);

    let tree = b.semantic_tree();
    let c_sem = tree.reading_order.iter().find(|n| n.id == conn_id).unwrap();
    assert_eq!(c_sem.source_id, Some(a));
    assert_eq!(c_sem.target_id, Some(c));
}

#[test]
fn elbow_connectors_detach_on_target_delete_and_restore_on_undo() {
    let (mut b, conn_id, a, c) = setup_bound_connector();
    let vp = Vec2::new(1200.0, 800.0);
    b.select(&[&c]);
    let _ = b.run_action(ActionId::DeleteSelection, vp);
    assert!(b.check_invariants().is_ok());

    let NodeKind::Connector { start, end, .. } = &b.node(&conn_id).kind else {
        panic!("expected connector");
    };
    assert_eq!(start.bound_node_id(), Some(&a));
    assert!(matches!(end, ConnectorEndpoint::Free { .. }));

    assert!(b.undo());
    assert!(b.check_invariants().is_ok());
    assert_connector_endpoints_bound(&b, &conn_id, &a, &c);
}

#[test]
fn grouping_excludes_connectors_bound_to_external_nodes() {
    let (mut b, conn_id, a, target) = setup_bound_connector();
    let vp = Vec2::new(1200.0, 800.0);
    let c = b.add_card(Rect::new(80.0, 260.0, 140.0, 80.0), "Peer");
    b.select(&[&a, &c, &conn_id]);
    assert!(b.selection_overlay().can_group);
    let _ = b.run_action(ActionId::GroupSelection, vp);

    let group_id = b.selection.iter().next().unwrap().clone();
    assert_eq!(b.node(&a).parent, Some(group_id.clone()));
    assert_eq!(b.node(&c).parent, Some(group_id));
    assert_eq!(b.node(&conn_id).parent, None);
    assert_eq!(b.node(&target).parent, None);

    b.select(&[&a, &conn_id]);
    assert!(!b.selection_overlay().can_group);
}

#[test]
fn deep_select_and_shift_toggle_inside_group() {
    let (mut b, group_id, a, c) = setup_grouped_cards();
    b.selection.clear();

    b.click_unified(120.0, 110.0, 150, MOD_PRIMARY);
    assert_eq!(b.entered_group, Some(group_id.clone()));
    assert_eq!(b.selection.len(), 1);
    assert!(b.selection.contains(&a));
    assert!(!b.selection.contains(&group_id));

    b.click_unified(300.0, 110.0, 170, MOD_PRIMARY | MOD_SHIFT);
    assert_eq!(b.selection.len(), 2);
    assert!(b.selection.contains(&a) && b.selection.contains(&c));

    b.click_unified(300.0, 110.0, 190, MOD_PRIMARY | MOD_SHIFT);
    assert_eq!(b.selection.len(), 1);
    assert!(b.selection.contains(&a) && !b.selection.contains(&c));
}

#[test]
fn alt_drag_duplicates_and_alt_resize_from_center() {
    let mut b = TestBoard::new("alt-matrix");
    let card = b.add_card(Rect::new(100.0, 100.0, 160.0, 100.0), "Original");
    let orig_bounds = b.bounds(&card);

    b.pointer_down_unified(sample(150.0, 140.0, 10), MOD_ALT, false);
    b.pointer_move_unified(&[sample(250.0, 180.0, 20)], MOD_ALT);
    assert_eq!(b.doc().nodes.len(), 2);
    b.pointer_up_unified(sample(250.0, 180.0, 30));
    assert_eq!(b.doc().nodes.len(), 2);
    assert_eq!(b.bounds(&card), orig_bounds);
    let clone_id = b.selection.iter().next().unwrap().clone();
    assert_ne!(clone_id, card);
    assert_eq!(b.sync.text.get_text(&clone_id.0), "Original");
    assert!((b.bounds(&clone_id).x - 200.0).abs() < 1e-4);

    assert!(b.undo());
    assert_eq!(b.doc().nodes.len(), 1);

    b.select(&[&card]);
    let before_center = geometry::rect_center(orig_bounds);
    let se = b.handle_pos(ResizeHandle::Se);
    b.drag_unified((se.x, se.y), (se.x + 40.0, se.y + 30.0), 40, MOD_ALT);
    let resized = b.bounds(&card);
    let after_center = geometry::rect_center(resized);
    assert!((after_center.x - before_center.x).abs() < 1e-4);
    assert!((after_center.y - before_center.y).abs() < 1e-4);
    assert!((resized.width - (orig_bounds.width + 80.0)).abs() < 1e-4);
}

#[test]
fn cmd_drag_suspends_snap_and_shift_locks_axis_resize_aspect_rotate_15deg() {
    let mut b = TestBoard::new("mod-matrix");
    let a = b.add_card(Rect::new(40.0, 40.0, 160.0, 80.0), "A");
    let _c = b.add_card(Rect::new(300.0, 40.0, 160.0, 80.0), "B");

    // Cmd/Ctrl+Drag suspends smart snapping even within snap threshold (dy = 3px).
    b.pointer_down_unified(sample(80.0, 70.0, 10), MOD_PRIMARY, false);
    b.pointer_move_unified(&[sample(80.0, 73.0, 20)], MOD_PRIMARY);
    assert!(b.selection_overlay().snap_guides.is_empty());
    b.pointer_up_unified(sample(80.0, 73.0, 30));
    assert!((b.bounds(&a).y - 43.0).abs() < 1e-4);

    // Shift+Drag axis-locks dominant direction (dx=100, dy=12 -> pure horizontal).
    let before_a = b.bounds(&a);
    b.pointer_down_unified(sample(80.0, 73.0, 40), 0, false);
    b.pointer_move_unified(&[sample(180.0, 85.0, 50)], MOD_SHIFT);
    b.pointer_up_unified(sample(180.0, 85.0, 60));
    let after_a = b.bounds(&a);
    assert!((after_a.x - (before_a.x + 100.0)).abs() < 1e-4);
    assert!((after_a.y - before_a.y).abs() < 1e-4);

    // Shift+Resize preserves aspect ratio (2:1).
    let se = b.handle_pos(ResizeHandle::Se);
    b.drag_unified((se.x, se.y), (se.x + 80.0, se.y + 10.0), 70, MOD_SHIFT);
    let asp = b.bounds(&a);
    assert!((asp.width / asp.height - 2.0).abs() < 0.02);

    // Shift+Rotate snaps delta to 15-degree increments (pi / 12).
    b.set_input_modality(InputModality::Coarse);
    let overlay = b.selection_overlay();
    let rh = overlay.rotate_handle.unwrap();
    let sb = overlay.selection_box.unwrap();
    let pivot = Vec2::new(sb.x + sb.width * 0.5, sb.y + sb.height * 0.5);
    let target_ang = (rh.y - pivot.y).atan2(rh.x - pivot.x) + 20.0_f64.to_radians();
    let tgt = Vec2::new(
        pivot.x + 80.0 * target_ang.cos(),
        pivot.y + 80.0 * target_ang.sin(),
    );
    b.drag_unified((rh.x, rh.y), (tgt.x, tgt.y), 100, MOD_SHIFT);
    assert!((b.node(&a).rotation_rad - 15.0_f64.to_radians()).abs() < 1e-4);
}

fn press_handled(b: &mut TestBoard, key: &str, code: &str, mods: u8, vp: Vec2) {
    assert!(
        b.press_key(key, code, mods, 200, vp).handled,
        "expected {key} ({code}) to be handled"
    );
}

#[test]
fn keyboard_hierarchy_enter_and_tab_navigation() {
    let (mut b, group_id, a, c) = setup_grouped_cards();
    let vp = Vec2::new(1000.0, 700.0);

    assert_eq!(b.selection.iter().next(), Some(&group_id));
    press_handled(&mut b, "Enter", "Enter", 0, vp);
    assert_eq!(b.entered_group.as_ref(), Some(&group_id));
    assert_eq!(b.selection.iter().next(), Some(&a));

    press_handled(&mut b, "Tab", "Tab", 0, vp);
    assert_eq!(b.selection.iter().next(), Some(&c));
    press_handled(&mut b, "Tab", "Tab", MOD_SHIFT, vp);
    assert_eq!(b.selection.iter().next(), Some(&a));
}

#[test]
fn keyboard_hierarchy_esc_cascade() {
    let (mut b, group_id, _, _) = setup_grouped_cards();
    let vp = Vec2::new(1000.0, 700.0);
    press_handled(&mut b, "Enter", "Enter", 0, vp);
    press_handled(&mut b, "Enter", "Enter", 0, vp);
    assert!(matches!(b.tool, ToolState::EditingText { .. }));

    press_handled(&mut b, "Escape", "Escape", 0, vp);
    assert!(matches!(b.tool, ToolState::Idle));
    assert_eq!(b.entered_group.as_ref(), Some(&group_id));

    press_handled(&mut b, "Escape", "Escape", 0, vp);
    assert_eq!(b.entered_group, None);
    assert_eq!(b.selection.iter().next(), Some(&group_id));

    press_handled(&mut b, "Escape", "Escape", 0, vp);
    assert!(b.selection.is_empty());
}

fn make_fixed_conn(
    id: &str,
    parent: Option<NodeId>,
    bounds: Rect,
    start: NodeId,
    end: NodeId,
    z_order: &str,
    label: Option<&str>,
) -> Node {
    let node = Node::new(
        NodeId(id.to_owned()),
        bounds,
        z_order,
        NodeKind::Connector {
            start: ConnectorEndpoint::bound_fixed(start, Vec2::new(1.0, 0.5)),
            end: ConnectorEndpoint::bound_fixed(end, Vec2::new(0.0, 0.5)),
            color: Oklch::new(0.54, 0.0, 0.0, 1.0),
            width: 2.5,
            start_cap: canvas_schema::ConnectorCap::None,
            end_cap: canvas_schema::ConnectorCap::Arrow,
            routing: canvas_schema::ConnectorRouting::Elbow,
            label: label.map(str::to_owned),
        },
    );
    if let Some(p) = parent {
        node.with_parent(p)
    } else {
        node
    }
}

#[test]
fn structural_clipboard_preserves_internal_and_detaches_external() {
    let (mut b, group_id, a, c) = setup_grouped_cards();
    let vp = Vec2::new(1200.0, 800.0);
    let outside = b.add_card(Rect::new(500.0, 80.0, 120.0, 80.0), "Outside");
    let conn_rect = Rect::new(200.0, 100.0, 60.0, 40.0);
    let conn_int = make_fixed_conn(
        "conn-int",
        Some(group_id.clone()),
        conn_rect,
        a.clone(),
        c,
        "a00090",
        Some("internal"),
    );
    let conn_ext = make_fixed_conn(
        "conn-ext",
        Some(group_id.clone()),
        conn_rect,
        a,
        outside,
        "a00090",
        None,
    );
    b.dispatch(&Command::replace(Vec::new(), vec![conn_int, conn_ext]))
        .unwrap();

    b.select(&[&group_id]);
    press_handled(&mut b, "x", "KeyX", MOD_PRIMARY, vp);
    assert!(!b.doc().nodes.contains_key(&group_id));
    press_handled(&mut b, "v", "KeyV", MOD_PRIMARY, vp);

    let pasted_group = b.selection.iter().next().unwrap().clone();
    let pasted_cards: Vec<&Node> = b
        .doc()
        .nodes
        .values()
        .filter(|n| {
            n.parent.as_ref() == Some(&pasted_group) && matches!(n.kind, NodeKind::Card { .. })
        })
        .collect();
    assert_eq!(pasted_cards.len(), 2);
    assert!(
        pasted_cards
            .iter()
            .any(|n| b.sync.text.get_text(&n.id.0) == "Alpha")
    );

    let int_c = b
        .doc()
        .nodes
        .values()
        .find(|n| {
            n.parent.as_ref() == Some(&pasted_group)
                && matches!(&n.kind, NodeKind::Connector { label: Some(l), .. } if l == "internal")
        })
        .unwrap();
    assert!(matches!(
        &int_c.kind,
        NodeKind::Connector { start, end, .. } if start.bound_node_id().is_some() && end.bound_node_id().is_some()
    ));

    let ext_c = b
        .doc()
        .nodes
        .values()
        .find(|n| {
            n.parent.as_ref() == Some(&pasted_group)
                && matches!(&n.kind, NodeKind::Connector { label: None, .. })
        })
        .unwrap();
    assert!(matches!(
        &ext_c.kind,
        NodeKind::Connector {
            end: ConnectorEndpoint::Free { .. },
            ..
        }
    ));
}

#[test]
fn smart_duplicate_repeats_nudge_and_alt_drag_offset() {
    let mut b = TestBoard::new("smart-dup");
    let vp = Vec2::new(1200.0, 800.0);
    let s0 = b.add_card(Rect::new(40.0, 300.0, 100.0, 60.0), "S0");
    b.select(&[&s0]);
    let _ = b.run_action(ActionId::DuplicateSelection, vp);
    let s1 = b.selection.iter().next().unwrap().clone();
    for _ in 0..5 {
        let _ = b.run_action(ActionId::NudgeRightFast, vp);
    }
    let s1_x = b.bounds(&s1).x;
    let _ = b.run_action(ActionId::DuplicateSelection, vp);
    let s2 = b.selection.iter().next().unwrap().clone();
    let s2_bounds = b.bounds(&s2);
    let s2_cy = s2_bounds.y + s2_bounds.height * 0.5;
    assert!((s2_bounds.x - (s1_x + 50.0)).abs() < 1e-4);

    b.drag_unified(
        (s2_bounds.x + 20.0, s2_cy),
        (s2_bounds.x + 120.0, s2_cy),
        10,
        MOD_ALT,
    );
    let s3 = b.selection.iter().next().unwrap().clone();
    let s3_x = b.bounds(&s3).x;
    let _ = b.run_action(ActionId::DuplicateSelection, vp);
    let s4 = b.selection.iter().next().unwrap().clone();
    assert!((b.bounds(&s4).x - (s3_x + 100.0)).abs() < 1e-4);
}

#[test]
fn multi_select_align_and_distribute_work_atomically_across_groups_and_ink() {
    let mut b = TestBoard::new("align-3c");
    let vp = Vec2::new(1200.0, 800.0);
    let c1 = b.add_card(Rect::new(40.0, 40.0, 100.0, 60.0), "C1");
    let c2 = b.add_card(Rect::new(220.0, 120.0, 100.0, 60.0), "C2");
    b.set_tool_mode(ToolMode::Ink);
    b.drag_unified((400.0, 200.0), (460.0, 200.0), 10, 0);
    let ink_id = b
        .doc()
        .nodes
        .keys()
        .find(|id| id.0.starts_with("ink-"))
        .unwrap()
        .clone();

    b.set_tool_mode(ToolMode::Select);
    b.select(&[&c1, &c2, &ink_id]);

    let _ = b.run_action(ActionId::DistributeHorizontal, vp);
    let (b1, b2, bi) = (b.bounds(&c1), b.bounds(&c2), b.bounds(&ink_id));
    assert!(((b2.x - (b1.x + b1.width)) - (bi.x - (b2.x + b2.width))).abs() < 1.0);

    let _ = b.run_action(ActionId::AlignLeft, vp);
    assert!((b.bounds(&c2).x - 40.0).abs() < 1e-4);
    let NodeKind::Ink(stroke) = &b.node(&ink_id).kind else {
        panic!("expected ink node");
    };
    assert!((stroke.origin.x - 40.0).abs() < 6.0);
    assert!(b.undo());
    assert!((b.bounds(&c2).x - b2.x).abs() < 1e-4);
}

fn assert_connector_endpoints_bound(
    engine: &CanvasEngine,
    conn_id: &NodeId,
    a: &NodeId,
    b: &NodeId,
) {
    let NodeKind::Connector { start, end, .. } = &engine.doc().nodes.get(conn_id).unwrap().kind
    else {
        panic!("expected connector");
    };
    assert_eq!(start.bound_node_id(), Some(a));
    assert_eq!(end.bound_node_id(), Some(b));
}

#[test]
fn connector_label_and_body_drag_detach_and_semantic_projection() {
    let (mut b, conn_id, a, c) = setup_bound_connector();
    let vp = Vec2::new(1200.0, 800.0);

    assert!(b.set_connector_label(&conn_id, "depends on"));
    let vis = b.visible_connectors(vp);
    assert_eq!(vis.len(), 1);
    assert_eq!(vis[0].label.as_deref(), Some("depends on"));
    assert_eq!(
        b.hit_test_connector_at(Vec2::new(vis[0].mid_x, vis[0].mid_y))
            .as_ref(),
        Some(&conn_id)
    );
    let sem = b.semantic_tree();
    let c_sem = sem.reading_order.iter().find(|n| n.id == conn_id).unwrap();
    assert!(c_sem.label.contains("depends on"));
    assert_eq!(c_sem.source_id, Some(a.clone()));
    assert_eq!(c_sem.target_id, Some(c.clone()));

    let mid = Vec2::new(vis[0].mid_x, vis[0].mid_y);
    b.click_unified(mid.x, mid.y, 100, 0);
    assert_connector_endpoints_bound(&b, &conn_id, &a, &c);

    b.drag_unified((mid.x, mid.y), (mid.x + 60.0, mid.y + 40.0), 120, 0);
    assert!(matches!(
        &b.node(&conn_id).kind,
        NodeKind::Connector {
            start: ConnectorEndpoint::Free { .. },
            end: ConnectorEndpoint::Free { .. },
            ..
        }
    ));

    assert!(b.undo());
    assert_connector_endpoints_bound(&b, &conn_id, &a, &c);
}

fn drag_resize_handle(b: &mut TestBoard, kind: ResizeHandle, delta: Vec2, mods: u8) -> Rect {
    let h = b.handle_pos(kind);
    b.drag_unified((h.x, h.y), (h.x + delta.x, h.y + delta.y), 10, mods);
    let id = b.selection.iter().next().unwrap().clone();
    b.bounds(&id)
}

#[test]
fn shift_resize_shrink_media_preserves_aspect_ratio() {
    let mut b = TestBoard::new("aspect-shrink-media");
    let wide = b.add_media(
        "m-wide",
        Rect::new(100.0, 100.0, 400.0, 100.0),
        "a00099",
        false,
    );
    b.select(&[&wide]);
    assert_rect_approx(
        drag_resize_handle(
            &mut b,
            ResizeHandle::Se,
            Vec2::new(-370.0, -80.0),
            MOD_SHIFT,
        ),
        Rect::new(100.0, 100.0, 96.0, 24.0),
    );

    let tall = b.add_media(
        "m-tall",
        Rect::new(100.0, 300.0, 100.0, 400.0),
        "a00099",
        false,
    );
    b.select(&[&tall]);
    assert_rect_approx(
        drag_resize_handle(&mut b, ResizeHandle::Nw, Vec2::new(85.0, 385.0), MOD_SHIFT),
        Rect::new(176.0, 604.0, 24.0, 96.0),
    );
}

#[test]
fn shift_resize_shrink_card_preserves_aspect_ratio() {
    let mut b = TestBoard::new("aspect-shrink-card");
    let wide_card = b.add_card(
        Rect::new(600.0, 100.0, 400.0, 100.0),
        "Hello world wide card text",
    );
    b.select(&[&wide_card]);
    let bc = drag_resize_handle(
        &mut b,
        ResizeHandle::Se,
        Vec2::new(-300.0, -80.0),
        MOD_SHIFT,
    );
    assert!(bc.width >= 120.0 - 1e-4 && (bc.width / bc.height - 4.0).abs() < 1e-4);

    let wide_wrap = b.add_card(
        Rect::new(600.0, 300.0, 400.0, 100.0),
        "A somewhat longer line of card text that wraps when narrowed",
    );
    b.select(&[&wide_wrap]);
    let bw = drag_resize_handle(&mut b, ResizeHandle::Se, Vec2::new(0.0, -60.0), MOD_SHIFT);
    assert!(bw.width >= 120.0 - 1e-4 && (bw.width / bw.height - 4.0).abs() < 1e-4);

    let tall_card = b.add_card(Rect::new(1100.0, 100.0, 120.0, 480.0), "Tall");
    b.select(&[&tall_card]);
    assert_rect_approx(
        drag_resize_handle(
            &mut b,
            ResizeHandle::Se,
            Vec2::new(-60.0, -300.0),
            MOD_SHIFT,
        ),
        Rect::new(1100.0, 100.0, 120.0, 480.0),
    );
}

#[test]
fn shift_resize_single_axis_corner_drag_scales_proportionally() {
    let mut b = TestBoard::new("aspect-single-axis");
    let card = b.add_card(Rect::new(200.0, 200.0, 120.0, 120.0), "Sq");
    let media = b.add_media(
        "m-sq",
        Rect::new(500.0, 200.0, 100.0, 100.0),
        "a00099",
        false,
    );

    b.select(&[&card]);
    assert_rect_approx(
        drag_resize_handle(&mut b, ResizeHandle::Se, Vec2::new(0.0, 100.0), MOD_SHIFT),
        Rect::new(200.0, 200.0, 220.0, 220.0),
    );

    b.select(&[&media]);
    for (handle, delta, expected) in [
        (
            ResizeHandle::Nw,
            Vec2::new(0.0, -100.0),
            Rect::new(400.0, 100.0, 200.0, 200.0),
        ),
        (
            ResizeHandle::Ne,
            Vec2::new(100.0, 0.0),
            Rect::new(400.0, 0.0, 300.0, 300.0),
        ),
        (
            ResizeHandle::Sw,
            Vec2::new(0.0, 100.0),
            Rect::new(300.0, 0.0, 400.0, 400.0),
        ),
    ] {
        assert_rect_approx(
            drag_resize_handle(&mut b, handle, delta, MOD_SHIFT),
            expected,
        );
    }
}

#[test]
fn shift_alt_resize_single_axis_corner_drag_preserves_center() {
    let mut b = TestBoard::new("aspect-single-axis-center");
    let card = b.add_card(Rect::new(200.0, 200.0, 120.0, 120.0), "Sq");
    let media = b.add_media(
        "m-sq",
        Rect::new(500.0, 200.0, 100.0, 100.0),
        "a00099",
        false,
    );

    b.select(&[&card]);
    assert_rect_approx(
        drag_resize_handle(
            &mut b,
            ResizeHandle::Se,
            Vec2::new(0.0, 100.0),
            MOD_SHIFT | MOD_ALT,
        ),
        Rect::new(100.0, 100.0, 320.0, 320.0),
    );

    b.select(&[&media]);
    assert_rect_approx(
        drag_resize_handle(
            &mut b,
            ResizeHandle::Nw,
            Vec2::new(-50.0, 0.0),
            MOD_SHIFT | MOD_ALT,
        ),
        Rect::new(450.0, 150.0, 200.0, 200.0),
    );
}

#[test]
fn set_selection_font_mono_preserves_card_min_height_and_group_membership() {
    let mut b = TestBoard::new("font-min-h");
    let c1 = b.add_card(Rect::new(100.0, 100.0, 300.0, 150.0), "Group Leaf One");
    let c2 = b.add_card(Rect::new(450.0, 100.0, 300.0, 150.0), "Group Leaf Two");
    let group_id = b.group(&[&c1, &c2]);

    b.select(&[&c1]);
    b.set_selection_font(TextFont::Mono);

    let updated = b.node(&c1);
    assert_eq!(updated.parent.as_ref(), Some(&group_id));
    assert!(
        updated.bounds.height >= 130.0 - 1e-4,
        "expected CardChrome::Card min_h >= 130.0, got {}",
        updated.bounds.height
    );
}

#[test]
fn alt_resize_ew_handle_with_short_node_preserves_vertical_center() {
    let mut b = TestBoard::new("alt-ew-short");
    let media = b.add_media(
        "m-short",
        Rect::new(200.0, 200.0, 120.0, 10.0),
        "a00099",
        false,
    );
    b.select(&[&media]);
    let b_e = drag_resize_handle(&mut b, ResizeHandle::E, Vec2::new(40.0, 0.0), MOD_ALT);
    assert!(
        (b_e.y + b_e.height * 0.5 - 205.0).abs() < 1e-4,
        "E handle center Y shifted: {b_e:?}"
    );
    assert!(b_e.height >= 24.0 - 1e-4);

    let card = b.add_card(
        Rect::new(500.0, 200.0, 400.0, 60.0),
        "Word1 Word2 Word3 Word4 Word5 Word6 Word7 Word8",
    );
    b.select(&[&card]);
    let init_box = b.selection_overlay().selection_box.unwrap();
    let card_cy = init_box.y + init_box.height * 0.5;
    let b_w = drag_resize_handle(&mut b, ResizeHandle::W, Vec2::new(130.0, 0.0), MOD_ALT);
    assert!(b_w.height > init_box.height + 10.0);
    assert!(
        (b_w.y + b_w.height * 0.5 - card_cy).abs() < 1e-4,
        "W handle center Y shifted: {b_w:?}"
    );
}

#[test]
fn shift_resize_after_apply_text_splice_preserves_post_edit_aspect_ratio() {
    let mut b = TestBoard::new("shift-after-splice");
    let initial = "# Card 1\n\nWrite Markdown or $E = mc^2$";
    let card = b.add_card(Rect::new(100.0, 100.0, 300.0, 150.0), initial);
    let tall = "L1\n\nL2\n\nL3\n\nL4\n\nL5\n\nL6\n\nL7\n\nL8\n\nL9\n\nL10";
    assert!(b.splice_text(&card, 0, initial.encode_utf16().count(), tall, tall.len()));
    let post_edit = b.bounds(&card);
    assert!(
        post_edit.height > 150.0,
        "expected multi-line splice to grow framed card height above 150, got {post_edit:?}"
    );
    let post_ratio = post_edit.width / post_edit.height;

    b.select(&[&card]);
    let widened = drag_resize_handle(&mut b, ResizeHandle::Se, Vec2::new(90.0, 20.0), MOD_SHIFT);
    let widened_ratio = widened.width / widened.height;
    assert!(
        (widened_ratio - post_ratio).abs() < 1e-3,
        "ratio drifted: {post_ratio:.4} -> {widened_ratio:.4}"
    );
}

fn press_test_key(b: &mut TestBoard, key: &str, code: &str, mods: u8) -> bool {
    b.press_key(key, code, mods, 100, Vec2::new(1280.0, 720.0))
        .handled
}

#[test]
fn remote_delete_of_interacting_widget_resets_tool_to_idle_and_restores_shortcuts() {
    let mut b = TestBoard::new("h3-widget");
    let wid = b.add_widget(Rect::new(40.0, 40.0, 260.0, 180.0), "ai.timer", "{}");
    let c_other = b.add_card(Rect::new(400.0, 40.0, 200.0, 130.0), "Other");
    assert!(b.begin_widget_interaction(&wid).is_some());
    b.ack_as_snapshot("h3-widget", 2);

    b.remote_remove(3, wid);
    assert!(matches!(b.tool, ToolState::Idle));
    assert!(b.active_widget_session().is_none());

    b.set_tool_mode(ToolMode::Ink);
    assert!(press_test_key(&mut b, "v", "KeyV", 0));
    assert_eq!(b.tool_mode, ToolMode::Select);

    b.select(&[&c_other]);
    assert!(press_test_key(&mut b, "Backspace", "Backspace", 0));
    assert!(!b.doc().nodes.contains_key(&c_other));
    assert!(press_test_key(&mut b, "z", "KeyZ", MOD_PRIMARY));
    assert!(b.doc().nodes.contains_key(&c_other));
}

#[test]
fn remote_delete_of_edited_card_resets_tool_to_idle_via_snapshot_and_committed() {
    let mut b = TestBoard::new("h3-edit");
    let card = b.add_card(Rect::new(40.0, 40.0, 240.0, 140.0), "Editing");
    assert!(b.begin_editing_node(&card).is_some());

    b.sync_connected();
    let acked: Vec<_> = b
        .drain_sync_outbox()
        .into_iter()
        .filter_map(|out| match out {
            SyncClientMsg::PushPatch { op_id, .. } => Some(op_id),
            _ => None,
        })
        .collect();
    assert!(b.receive_sync_msg(SyncServerMsg::Snapshot {
        board_id: BoardId("h3-edit".to_owned()),
        server_seq: 5,
        nodes: vec![],
        text_snapshot_b64: None,
        acked_ops: acked,
    }));
    assert!(matches!(b.tool, ToolState::Idle));
    assert!(b.active_edit_session().is_none());
    assert!(press_test_key(&mut b, "p", "KeyP", 0));
    assert_eq!(b.tool_mode, ToolMode::Ink);
}

#[test]
fn locked_media_ignores_hit_test_marquee_and_lasso() {
    let mut b = TestBoard::new("m2-select");
    let locked = b.add_media(
        "m-lock",
        Rect::new(100.0, 100.0, 120.0, 80.0),
        "a00099",
        true,
    );
    let card = b.add_card(Rect::new(260.0, 100.0, 140.0, 130.0), "Unlocked");

    b.select_pointer_down(Vec2::new(150.0, 140.0), false);
    b.select_pointer_up(Vec2::new(150.0, 140.0));
    assert!(b.selection.is_empty());
    b.click_unified(150.0, 140.0, 10, MOD_PRIMARY);
    assert!(b.selection.is_empty());

    b.select_pointer_down(Vec2::new(50.0, 50.0), false);
    b.select_pointer_move(Vec2::new(450.0, 300.0), false);
    b.select_pointer_up(Vec2::new(450.0, 300.0));
    assert!(!b.selection.contains(&locked) && b.selection.contains(&card));

    b.selection.clear();
    b.set_tool_mode(ToolMode::Lasso);
    b.pointer_down_unified(sample(60.0, 60.0, 30), 0, false);
    b.pointer_move_unified(
        &[
            sample(440.0, 60.0, 40),
            sample(440.0, 280.0, 50),
            sample(60.0, 280.0, 60),
        ],
        0,
    );
    b.pointer_up_unified(sample(60.0, 280.0, 70));
    assert!(!b.selection.contains(&locked) && b.selection.contains(&card));

    b.selection.clear();
    let _ = b.run_action(ActionId::SelectAll, Vec2::new(1280.0, 720.0));
    assert!(!b.selection.contains(&locked) && b.selection.contains(&card));
}

#[test]
fn locked_media_ignores_translate_resize_rotate_and_delete() {
    let mut b = TestBoard::new("m2-mutate");
    let orig = Rect::new(100.0, 100.0, 160.0, 100.0);
    let locked = b.add_media("m-lock2", orig, "a00099", true);
    let vp = Vec2::new(1280.0, 720.0);

    let card = b.add_card(Rect::new(400.0, 300.0, 140.0, 130.0), "Peer");
    b.select(&[&locked]);
    let ov = b.selection_overlay();
    assert!(ov.selection_box.is_none() && ov.handles.is_empty() && ov.rotate_handle.is_none());

    for (sx, sy, dx, dy) in [
        (150.0, 150.0, 80.0, 60.0),
        (260.0, 200.0, 50.0, 50.0),
        (180.0, 64.0, 40.0, 40.0),
    ] {
        b.select_pointer_down(Vec2::new(sx, sy), false);
        b.select_pointer_move(Vec2::new(sx + dx, sy + dy), false);
        b.select_pointer_up(Vec2::new(sx + dx, sy + dy));
    }

    b.select(&[&locked, &card]);
    let _ = b.run_action(ActionId::AlignLeft, vp);
    b.select(&[&locked]);
    for act in [
        ActionId::NudgeRightFast,
        ActionId::DeleteSelection,
        ActionId::CutSelection,
    ] {
        let _ = b.run_action(act, vp);
    }

    let after = b.doc().nodes.get(&locked).expect("locked media deleted");
    assert_rect_approx(after.bounds, orig);
    assert!(after.rotation_rad.abs() < 1e-9);
}

fn plain_card_node(id: &str, parent: Option<NodeId>, bounds: Rect, z_order: &str) -> Node {
    let node = Node::new(
        NodeId(id.to_owned()),
        bounds,
        z_order,
        NodeKind::Card {
            text_key: id.to_owned(),
            fill: Oklch::new(0.205, 0.0, 0.0, 1.0),
            style: CardStyle::default(),
        },
    );
    if let Some(p) = parent {
        node.with_parent(p)
    } else {
        node
    }
}

#[test]
fn pasting_section_while_inside_entered_group_keeps_section_unparented() {
    let mut b = TestBoard::new("m3-paste-section");
    let vp = Vec2::new(1280.0, 720.0);

    let g1 = b.add_card(Rect::new(40.0, 40.0, 140.0, 130.0), "G1");
    let g2 = b.add_card(Rect::new(200.0, 40.0, 140.0, 130.0), "G2");
    let group_id = b.group(&[&g1, &g2]);

    let sec_id = NodeId("sec-orig".to_owned());
    b.dispatch(&Command::replace(
        Vec::new(),
        vec![
            make_section("sec-orig", Rect::new(500.0, 40.0, 320.0, 220.0), "0a"),
            plain_card_node(
                "sec-child",
                Some(sec_id.clone()),
                Rect::new(520.0, 70.0, 140.0, 130.0),
                "a10",
            ),
        ],
    ))
    .unwrap();

    b.select(&[&sec_id]);
    let _ = b.run_action(ActionId::CopySelection, vp);
    b.select(&[&group_id]);
    let _ = b.run_action(ActionId::EnterSelection, vp);
    assert_eq!(b.entered_group.as_ref(), Some(&group_id));

    let _ = b.run_action(ActionId::PasteSelection, vp);
    let pasted_sec = b
        .doc()
        .nodes
        .values()
        .find(|n| n.id != sec_id && matches!(n.kind, NodeKind::Section { .. }))
        .expect("pasted section missing");
    assert_eq!(pasted_sec.parent, None);
    let pasted_child = b
        .doc()
        .nodes
        .values()
        .find(|n| n.parent.as_ref() == Some(&pasted_sec.id))
        .expect("pasted section child missing");
    assert_eq!(pasted_child.parent.as_ref(), Some(&pasted_sec.id));
    assert!(b.check_invariants().is_ok());
}

#[test]
fn deleting_or_cutting_last_child_prunes_empty_group_ancestors_and_resets_entered_group() {
    let mut b = TestBoard::new("m3-prune-groups");
    let vp = Vec2::new(1280.0, 720.0);

    let c1 = b.add_card(Rect::new(40.0, 40.0, 140.0, 130.0), "C1");
    let c2 = b.add_card(Rect::new(200.0, 40.0, 140.0, 130.0), "C2");
    let inner_group = b.group(&[&c1, &c2]);
    let c3 = b.add_card(Rect::new(400.0, 40.0, 140.0, 130.0), "C3");
    let outer_group = b.group(&[&inner_group, &c3]);

    b.entered_group = Some(inner_group.clone());
    b.select(&[&c1]);
    let _ = b.run_action(ActionId::DeleteSelection, vp);
    assert!(b.doc().nodes.contains_key(&inner_group));
    assert_eq!(b.entered_group.as_ref(), Some(&inner_group));

    b.select(&[&c2]);
    let _ = b.run_action(ActionId::CutSelection, vp);
    assert!(!b.doc().nodes.contains_key(&inner_group));
    assert!(b.doc().nodes.contains_key(&outer_group));
    assert_eq!(b.entered_group, None);

    b.select(&[&c3]);
    let _ = b.run_action(ActionId::DeleteSelection, vp);
    assert!(b.doc().nodes.is_empty());

    assert!(b.undo());
    assert!(b.doc().nodes.contains_key(&outer_group));
    assert!(b.doc().nodes.contains_key(&c3));
    assert!(b.check_invariants().is_ok());
}

#[test]
fn undo_delete_of_active_widget_resets_tool_to_idle() {
    let mut b = TestBoard::new("g2-widget-undo");
    let wid = b.add_widget(Rect::new(40.0, 40.0, 260.0, 180.0), "ai.timer", "{}");
    assert!(b.begin_widget_interaction(&wid).is_some());
    assert!(b.undo());
    assert!(!b.doc().nodes.contains_key(&wid));
    assert!(matches!(b.tool, ToolState::Idle));
    assert!(b.active_widget_session().is_none());
    assert!(press_test_key(&mut b, "v", "KeyV", 0));
}

#[test]
fn undo_delete_of_active_card_resets_tool_to_idle() {
    let mut b = TestBoard::new("g2-card-undo");
    let cid = b.add_card(Rect::new(40.0, 40.0, 240.0, 140.0), "Hello");
    assert!(b.begin_editing_node(&cid).is_some());
    assert!(b.undo());
    assert!(!b.doc().nodes.contains_key(&cid));
    assert!(matches!(b.tool, ToolState::Idle));
    assert!(b.active_edit_session().is_none());
    assert!(press_test_key(&mut b, "v", "KeyV", 0));
}

#[test]
fn redo_delete_of_active_card_resets_tool_to_idle() {
    let mut b = TestBoard::new("g2-card-redo");
    let cid = b.add_card(Rect::new(40.0, 40.0, 240.0, 140.0), "Hello");
    b.select(&[&cid]);
    let _ = b.run_action(ActionId::DeleteSelection, Vec2::new(1280.0, 720.0));
    assert!(b.undo());
    assert!(b.begin_editing_node(&cid).is_some());
    assert!(b.redo());
    assert!(!b.doc().nodes.contains_key(&cid));
    assert!(matches!(b.tool, ToolState::Idle));
    assert!(b.active_edit_session().is_none());
    assert!(press_test_key(&mut b, "p", "KeyP", 0));
    assert_eq!(b.tool_mode, ToolMode::Ink);
}

#[test]
fn undo_agent_turn_delete_of_active_card_resets_tool_to_idle() {
    let mut b = TestBoard::new("g2-agent-undo");
    let turn = AgentTurnId("turn-g2".to_owned());
    let agent_card_id = NodeId("card-agent-g2".to_owned());
    b.dispatch(
        &Command::create(plain_card_node(
            "card-agent-g2",
            None,
            Rect::new(50.0, 50.0, 220.0, 140.0),
            "a00001",
        ))
        .with_agent_turn(Some(turn.clone())),
    )
    .unwrap();
    assert!(b.begin_editing_node(&agent_card_id).is_some());
    assert!(b.undo_agent_turn(&turn));
    assert!(!b.doc().nodes.contains_key(&agent_card_id));
    assert!(matches!(b.tool, ToolState::Idle));
    assert!(b.active_edit_session().is_none());
    assert!(press_test_key(&mut b, "v", "KeyV", 0));
}

#[test]
fn remote_delete_mid_drag_single_node_does_not_resurrect() {
    let mut b = TestBoard::new("g2-mid-drag-1");
    let c1 = b.add_card(Rect::new(100.0, 100.0, 200.0, 140.0), "Dragged");
    b.ack_as_snapshot("g2-mid-drag-1", 1);

    b.pointer_down_unified(sample(150.0, 150.0, 10), 0, false);
    b.pointer_move_unified(&[sample(210.0, 190.0, 20)], 0);
    assert!(matches!(b.tool, ToolState::Dragging(_)));

    b.remote_remove(2, c1.clone());
    assert!(!b.doc().nodes.contains_key(&c1));
    assert!(matches!(b.tool, ToolState::Idle));

    b.pointer_up_unified(sample(210.0, 190.0, 30));
    assert!(!b.doc().nodes.contains_key(&c1));
    assert!(matches!(b.tool, ToolState::Idle));
    assert!(b.check_invariants().is_ok());
}

#[test]
fn remote_delete_mid_drag_partial_selection_preserves_survivor() {
    let mut b = TestBoard::new("g2-mid-drag-2");
    let c2 = b.add_card(Rect::new(400.0, 100.0, 200.0, 140.0), "Survivor");
    let c3 = b.add_card(Rect::new(100.0, 320.0, 200.0, 140.0), "Peer");
    b.ack_as_snapshot("g2-mid-drag-2", 2);

    b.select(&[&c2, &c3]);
    b.pointer_down_unified(sample(450.0, 150.0, 40), 0, false);
    b.pointer_move_unified(&[sample(510.0, 180.0, 50)], 0);

    b.remote_remove(3, c3.clone());
    assert!(!b.doc().nodes.contains_key(&c3));
    assert!(matches!(b.tool, ToolState::Dragging(_)));

    b.pointer_up_unified(sample(510.0, 180.0, 60));
    assert!(!b.doc().nodes.contains_key(&c3));
    assert!(b.bounds(&c2).x > 420.0);
    assert!(matches!(b.tool, ToolState::Idle));
    assert!(b.check_invariants().is_ok());
}

fn insert_group_with_locked_media(
    b: &mut TestBoard,
    group_id: &str,
    media_id: &str,
    card_bounds: Rect,
    media_bounds: Rect,
) -> (NodeId, NodeId, NodeId) {
    let gid = NodeId(group_id.to_owned());
    let mid = NodeId(media_id.to_owned());
    let cid = NodeId(format!("{group_id}-card"));
    b.dispatch(&Command::replace(
        Vec::new(),
        vec![
            Node::new(gid.clone(), card_bounds, "a00001", NodeKind::Group),
            make_media(media_id, media_bounds, "a00002", true).with_parent(gid.clone()),
            plain_card_node(&cid.0, Some(gid.clone()), card_bounds, "a00003"),
        ],
    ))
    .unwrap();
    (gid, mid, cid)
}

#[test]
fn group_delete_preserves_locked_media_and_reparents_cleanly() {
    let vp = Vec2::new(1280.0, 720.0);
    let mut b = TestBoard::new("g3-group-del");
    let (gid, mid, cid) = insert_group_with_locked_media(
        &mut b,
        "g-del",
        "m-del",
        Rect::new(100.0, 100.0, 140.0, 130.0),
        Rect::new(260.0, 100.0, 120.0, 80.0),
    );
    b.select(&[&gid]);
    let _ = b.run_action(ActionId::DeleteSelection, vp);
    assert!(!b.doc().nodes.contains_key(&gid) && !b.doc().nodes.contains_key(&cid));
    assert_eq!(b.node(&mid).parent, None);
    assert!(b.check_invariants().is_ok());

    assert!(b.undo());
    assert!(b.doc().nodes.contains_key(&gid));
    assert_eq!(b.node(&mid).parent, Some(gid));
    assert!(b.check_invariants().is_ok());
}

#[test]
fn group_cut_and_paste_preserves_locked_media() {
    let vp = Vec2::new(1280.0, 720.0);
    let mut b = TestBoard::new("g3-group-cut");
    let (g_cut, m_cut, c_cut) = insert_group_with_locked_media(
        &mut b,
        "g-cut",
        "m-cut",
        Rect::new(100.0, 100.0, 140.0, 130.0),
        Rect::new(260.0, 100.0, 120.0, 80.0),
    );
    b.select(&[&g_cut]);
    let _ = b.run_action(ActionId::CutSelection, vp);
    assert!(!b.doc().nodes.contains_key(&g_cut) && !b.doc().nodes.contains_key(&c_cut));
    assert_eq!(b.node(&m_cut).parent, None);
    assert!(b.check_invariants().is_ok());

    let _ = b.run_action(ActionId::PasteSelection, vp);
    assert_eq!(b.doc().nodes.values().filter(|n| n.is_locked()).count(), 1);
    assert!(b.check_invariants().is_ok());
}

#[test]
fn section_delete_preserves_locked_media_and_undoes_cleanly() {
    let mut b = TestBoard::new("g3-sec-del");
    let vp = Vec2::new(1280.0, 720.0);
    let sid = NodeId("sec-lock".to_owned());
    let mid = NodeId("m-in-sec".to_owned());
    let cid = NodeId("c-in-sec".to_owned());
    b.dispatch(&Command::replace(
        Vec::new(),
        vec![
            make_section("sec-lock", Rect::new(50.0, 50.0, 400.0, 300.0), "0a"),
            make_media(
                "m-in-sec",
                Rect::new(80.0, 80.0, 120.0, 80.0),
                "a00001",
                true,
            )
            .with_parent(sid.clone()),
            plain_card_node(
                "c-in-sec",
                Some(sid.clone()),
                Rect::new(220.0, 80.0, 140.0, 130.0),
                "a00002",
            ),
        ],
    ))
    .unwrap();

    b.select(&[&sid]);
    let _ = b.run_action(ActionId::DeleteSelection, vp);
    assert!(!b.doc().nodes.contains_key(&sid) && !b.doc().nodes.contains_key(&cid));
    assert_eq!(b.node(&mid).parent, None);
    assert!(b.check_invariants().is_ok());

    assert!(b.undo());
    assert!(b.doc().nodes.contains_key(&sid));
    assert_eq!(b.node(&mid).parent, Some(sid));
    assert!(b.check_invariants().is_ok());
}

#[test]
fn group_align_left_and_enter_selection_ignore_locked_media() {
    let mut b = TestBoard::new("g3-align-enter");
    let vp = Vec2::new(1280.0, 720.0);
    let anchor_card = b.add_card(Rect::new(100.0, 100.0, 140.0, 130.0), "Anchor");
    let media_orig = Rect::new(650.0, 100.0, 120.0, 80.0);
    let (gid, mid, cid) = insert_group_with_locked_media(
        &mut b,
        "g-align",
        "m-align",
        Rect::new(650.0, 200.0, 140.0, 130.0),
        media_orig,
    );

    b.select(&[&anchor_card, &gid]);
    let _ = b.run_action(ActionId::AlignLeft, vp);
    assert_rect_approx(b.bounds(&mid), media_orig);
    assert!((b.bounds(&cid).x - 100.0).abs() < 1e-4);

    b.select(&[&gid]);
    let _ = b.run_action(ActionId::EnterSelection, vp);
    assert_eq!(b.selection, BTreeSet::from([cid]));

    let locked_group = NodeId("g-lock-only".to_owned());
    b.dispatch(&Command::replace(
        Vec::new(),
        vec![
            Node::new(
                locked_group.clone(),
                Rect::new(50.0, 400.0, 120.0, 80.0),
                "a00010",
                NodeKind::Group,
            ),
            make_media(
                "m-lock-only",
                Rect::new(50.0, 400.0, 120.0, 80.0),
                "a00011",
                true,
            )
            .with_parent(locked_group.clone()),
        ],
    ))
    .unwrap();
    b.entered_group = None;
    b.select(&[&locked_group]);
    let _ = b.run_action(ActionId::EnterSelection, vp);
    assert!(b.selection.is_empty());
}

fn setup_g5_bound_connector(b: &mut TestBoard, board_id: &str) -> (NodeId, NodeId, NodeId) {
    let card1 = b.add_card(Rect::new(40.0, 40.0, 140.0, 100.0), "Start");
    let card_other = b.add_card(Rect::new(340.0, 40.0, 140.0, 100.0), "Target");
    let conn1 = b.insert(make_fixed_conn(
        "conn-g5",
        None,
        Rect::new(172.0, 82.0, 176.0, 16.0),
        card1.clone(),
        card_other.clone(),
        "a00099",
        None,
    ));
    b.ack_as_snapshot(board_id, 1);
    (card1, card_other, conn1)
}

#[test]
fn g5_dragging_connector_end_with_remote_target_delete_escapes() {
    let mut b = TestBoard::new("g5-conn-end-esc");
    let (card1, card_other, conn1) = setup_g5_bound_connector(&mut b, "g5-conn-end-esc");

    b.select(&[&conn1]);
    let handles = b.selection_overlay().connector_handles.unwrap();
    b.pointer_down_unified(sample(handles.start.x, handles.start.y, 10), 0, false);
    b.pointer_move_unified(&[sample(150.0, 160.0, 20)], 0);
    assert!(matches!(b.tool, ToolState::DraggingConnectorEnd(_)));

    b.remote_remove(2, card_other);
    assert!(matches!(b.tool, ToolState::DraggingConnectorEnd(_)));
    assert!(press_test_key(&mut b, "Escape", "Escape", 0));
    assert!(matches!(b.tool, ToolState::Idle));
    assert!(b.doc().check_invariants().is_ok());

    assert!(matches!(
        &b.node(&conn1).kind,
        NodeKind::Connector {
            start: ConnectorEndpoint::Bound { node_id, .. },
            end: ConnectorEndpoint::Free { .. },
            ..
        } if *node_id == card1
    ));
}

#[test]
fn g5_dragging_connector_end_with_remote_target_delete_commits() {
    let mut b = TestBoard::new("g5-conn-end-up");
    let (_card1, card_other, conn1) = setup_g5_bound_connector(&mut b, "g5-conn-end-up");

    b.select(&[&conn1]);
    let handles = b.selection_overlay().connector_handles.unwrap();
    b.pointer_down_unified(sample(handles.start.x, handles.start.y, 10), 0, false);
    b.pointer_move_unified(&[sample(150.0, 160.0, 20)], 0);
    b.remote_remove(2, card_other);
    b.pointer_up_unified(sample(150.0, 160.0, 30));
    assert!(matches!(b.tool, ToolState::Idle));
    assert!(b.doc().check_invariants().is_ok());
}

#[test]
fn g5_dragging_connector_body_with_remote_target_delete_escapes_cleanly() {
    let mut b = TestBoard::new("g5-conn-body");
    let (_card1, card_other, conn1) = setup_g5_bound_connector(&mut b, "g5-conn-body");

    b.select(&[&conn1]);
    b.pointer_down_unified(sample(260.0, 90.0, 10), 0, false);
    b.pointer_move_unified(&[sample(280.0, 130.0, 20)], 0);
    assert!(matches!(b.tool, ToolState::Dragging(_)));

    b.remote_remove(2, card_other);
    assert!(matches!(b.tool, ToolState::Dragging(_)));
    assert!(press_test_key(&mut b, "Escape", "Escape", 0));
    assert!(matches!(b.tool, ToolState::Idle));
    assert!(b.doc().check_invariants().is_ok());
}

fn setup_grouped_cards_g5(board_id: &str) -> (TestBoard, NodeId, NodeId, NodeId) {
    let mut b = TestBoard::new(board_id);
    let c1 = b.add_card(Rect::new(100.0, 100.0, 140.0, 100.0), "Child 1");
    let c2 = b.add_card(Rect::new(300.0, 100.0, 140.0, 100.0), "Child 2");
    let g1 = b.group(&[&c1, &c2]);
    b.ack_as_snapshot(board_id, 1);
    (b, g1, c1, c2)
}

fn send_remote_ungroup_g5(b: &mut TestBoard, seq: u64, g1: &NodeId, c1: &NodeId, c2: &NodeId) {
    let mut n1 = b.node(c1).clone();
    let mut n2 = b.node(c2).clone();
    n1.parent = None;
    n2.parent = None;
    assert!(b.receive_sync_msg(SyncServerMsg::Committed {
        server_seq: seq,
        op_id: canvas_schema::OpId {
            client: ClientId("remote".to_owned()),
            seq,
        },
        ops: vec![
            canvas_schema::NodeOp::Remove(g1.clone()),
            canvas_schema::NodeOp::Upsert(n1),
            canvas_schema::NodeOp::Upsert(n2),
        ],
        agent_turn: None,
    }));
}

#[test]
fn g5_child_drag_with_remote_ungroup_keeps_invariants() {
    let vp = Vec2::new(1280.0, 720.0);
    for (board_id, end_by_escape) in [("g5-ungroup-drag-esc", true), ("g5-ungroup-drag-up", false)]
    {
        let (mut b, g1, c1, c2) = setup_grouped_cards_g5(board_id);
        b.select(&[&g1]);
        let _ = b.run_action(ActionId::EnterSelection, vp);
        b.pointer_down_unified(sample(170.0, 150.0, 10), 0, false);
        b.pointer_move_unified(&[sample(200.0, 175.0, 20)], 0);
        assert!(matches!(b.tool, ToolState::Dragging(_)));
        send_remote_ungroup_g5(&mut b, 2, &g1, &c1, &c2);
        if end_by_escape {
            assert!(press_test_key(&mut b, "Escape", "Escape", 0));
        } else {
            b.pointer_up_unified(sample(200.0, 175.0, 30));
        }
        assert_eq!(b.node(&c1).parent, None);
        assert!(b.doc().check_invariants().is_ok());
    }
}

#[test]
fn g5_child_resize_with_remote_ungroup_keeps_invariants() {
    for (board_id, end_by_escape) in [("g5-ungroup-res-esc", true), ("g5-ungroup-res-up", false)] {
        let (mut b, g1, c1, c2) = setup_grouped_cards_g5(board_id);
        b.select(&[&c1]);
        let se = b.handle_pos(ResizeHandle::Se);
        b.pointer_down_unified(sample(se.x, se.y, 10), 0, false);
        b.pointer_move_unified(&[sample(se.x + 30.0, se.y + 20.0, 20)], 0);
        assert!(matches!(b.tool, ToolState::Resizing(_)));
        send_remote_ungroup_g5(&mut b, 2, &g1, &c1, &c2);
        if end_by_escape {
            assert!(press_test_key(&mut b, "Escape", "Escape", 0));
        } else {
            b.pointer_up_unified(sample(se.x + 30.0, se.y + 20.0, 30));
        }
        assert_eq!(b.node(&c1).parent, None);
        assert!(b.doc().check_invariants().is_ok());
    }
}

#[test]
fn g5_child_rotate_with_remote_ungroup_keeps_invariants() {
    for (board_id, end_by_escape) in [("g5-ungroup-rot-esc", true), ("g5-ungroup-rot-up", false)] {
        let (mut b, g1, c1, c2) = setup_grouped_cards_g5(board_id);
        b.select(&[&c1]);
        b.set_input_modality(InputModality::Coarse);
        let rh = b.selection_overlay().rotate_handle.unwrap();
        b.pointer_down_unified(sample(rh.x, rh.y, 10), 0, false);
        b.pointer_move_unified(&[sample(rh.x + 40.0, rh.y + 20.0, 20)], 0);
        assert!(matches!(b.tool, ToolState::Rotating(_)));
        send_remote_ungroup_g5(&mut b, 2, &g1, &c1, &c2);
        if end_by_escape {
            assert!(press_test_key(&mut b, "Escape", "Escape", 0));
        } else {
            b.pointer_up_unified(sample(rh.x + 40.0, rh.y + 20.0, 30));
        }
        assert_eq!(b.node(&c1).parent, None);
        assert!(b.doc().check_invariants().is_ok());
    }
}

fn draw_horizontal_ink(b: &mut TestBoard, y: f64, base_ts: i64) -> NodeId {
    b.set_tool_mode(ToolMode::Ink);
    let before: BTreeSet<NodeId> = b.doc().nodes.keys().cloned().collect();
    b.handle_input(&InputEvent::PointerDown(sample(0.0, y, base_ts)));
    let pts: Vec<StylusSample> = (1..=12)
        .map(|i| sample(f64::from(i) * 10.0, y, base_ts + i64::from(i) * 8))
        .collect();
    b.handle_input(&InputEvent::PointerMove(pts));
    b.handle_input(&InputEvent::PointerUp(sample(120.0, y, base_ts + 110)));
    b.doc()
        .nodes
        .keys()
        .find(|id| !before.contains(*id))
        .unwrap()
        .clone()
}

#[test]
fn g5_erasing_vector_split_with_remote_delete_does_not_resurrect_on_cancel() {
    let mut b = TestBoard::new("g5-erase-cancel");
    let ink1 = draw_horizontal_ink(&mut b, 50.0, 10);
    let ink2 = draw_horizontal_ink(&mut b, 200.0, 200);
    b.ack_as_snapshot("g5-erase-cancel", 1);

    b.set_tool_mode(ToolMode::Eraser);
    b.handle_input(&InputEvent::PointerDown(sample(60.0, 20.0, 400)));
    b.handle_input(&InputEvent::PointerMove(vec![sample(60.0, 80.0, 410)]));
    assert!(matches!(b.tool, ToolState::Erasing(_)));
    assert!(!b.doc().nodes.contains_key(&ink1) && b.doc().nodes.len() >= 3);

    b.remote_remove(2, ink1.clone());
    b.handle_input(&InputEvent::PointerCancel);
    assert!(!b.doc().nodes.contains_key(&ink1) && b.doc().nodes.contains_key(&ink2));
    assert_eq!(b.doc().nodes.len(), 1);
    assert!(b.doc().check_invariants().is_ok());
}

#[test]
fn g5_erasing_vector_split_with_remote_delete_pointer_up_preserves_survivor() {
    let mut b = TestBoard::new("g5-erase-up");
    let ink1 = draw_horizontal_ink(&mut b, 50.0, 10);
    let ink2 = draw_horizontal_ink(&mut b, 200.0, 200);
    b.ack_as_snapshot("g5-erase-up", 1);

    b.set_tool_mode(ToolMode::Eraser);
    b.handle_input(&InputEvent::PointerDown(sample(60.0, 20.0, 400)));
    b.handle_input(&InputEvent::PointerMove(vec![
        sample(60.0, 80.0, 410),
        sample(60.0, 230.0, 420),
    ]));
    assert!(!b.doc().nodes.contains_key(&ink1) && !b.doc().nodes.contains_key(&ink2));

    b.remote_remove(2, ink1.clone());
    b.handle_input(&InputEvent::PointerUp(sample(60.0, 230.0, 430)));
    assert!(!b.doc().nodes.contains_key(&ink1) && !b.doc().nodes.contains_key(&ink2));
    assert_eq!(b.doc().nodes.len(), 2);
    assert!(b.doc().check_invariants().is_ok());
}

fn send_unrelated_remote_card(b: &mut TestBoard, seq: u64, id: &str) -> NodeId {
    let node = plain_card_node(
        id,
        None,
        Rect::new(
            800.0 + f64::from(u32::try_from(seq).unwrap_or(0)) * 20.0,
            600.0,
            120.0,
            80.0,
        ),
        &format!("z{seq:05}"),
    );
    let remote_id = node.id.clone();
    assert!(b.receive_sync_msg(SyncServerMsg::Committed {
        server_seq: seq,
        op_id: canvas_schema::OpId {
            client: ClientId("remote".to_owned()),
            seq,
        },
        ops: vec![canvas_schema::NodeOp::Upsert(node)],
        agent_turn: None,
    }));
    remote_id
}

fn assert_alt_clone_active(b: &TestBoard, clone_id: &NodeId) {
    assert!(matches!(&b.tool, ToolState::Dragging(d) if d.alt_clones.is_some()));
    assert_eq!(b.selection, BTreeSet::from([clone_id.clone()]));
}

#[test]
fn g6_alt_drag_survives_unrelated_sync_commit_and_clones_on_up() {
    let mut b = TestBoard::new("g6-alt-up");
    let orig_bounds = Rect::new(100.0, 100.0, 140.0, 100.0);
    let orig_id = b.add_card(orig_bounds, "Keep Me");
    b.ack_as_snapshot("g6-alt-up", 1);

    b.select(&[&orig_id]);
    b.pointer_down_unified(sample(170.0, 150.0, 10), 0, false);
    b.pointer_move_unified(&[sample(170.0, 150.0, 15)], MOD_ALT);
    let clone_id = b.selection.iter().next().unwrap().clone();
    assert_ne!(clone_id, orig_id);

    let remote_id = send_unrelated_remote_card(&mut b, 2, "remote-zero");
    assert_alt_clone_active(&b, &clone_id);

    b.pointer_move_unified(&[sample(270.0, 210.0, 20)], MOD_ALT);
    let remote_id2 = send_unrelated_remote_card(&mut b, 3, "remote-moved");
    assert_alt_clone_active(&b, &clone_id);

    b.pointer_up_unified(sample(270.0, 210.0, 30));
    assert!(matches!(b.tool, ToolState::Idle));
    assert_eq!(b.selection, BTreeSet::from([clone_id.clone()]));
    assert_eq!(b.doc().nodes.len(), 4);
    assert!(b.doc().nodes.contains_key(&remote_id) && b.doc().nodes.contains_key(&remote_id2));
    assert_rect_approx(b.bounds(&orig_id), orig_bounds);
    assert_rect_approx(b.bounds(&clone_id), Rect::new(200.0, 160.0, 140.0, 100.0));
    assert_eq!(b.sync.text.get_text(&clone_id.0), "Keep Me");
    assert!(b.doc().check_invariants().is_ok());
}

#[test]
fn g6_alt_drag_survives_unrelated_sync_commit_and_restores_selection_on_escape() {
    let mut b = TestBoard::new("g6-alt-esc");
    let orig_bounds = Rect::new(100.0, 100.0, 140.0, 100.0);
    let orig_id = b.add_card(orig_bounds, "Esc Me");
    b.ack_as_snapshot("g6-alt-esc", 1);

    b.select(&[&orig_id]);
    b.pointer_down_unified(sample(170.0, 150.0, 10), 0, false);
    b.pointer_move_unified(&[sample(250.0, 190.0, 20)], MOD_ALT);
    let clone_id = b.selection.iter().next().unwrap().clone();
    assert_ne!(clone_id, orig_id);

    let remote_id = send_unrelated_remote_card(&mut b, 2, "remote-esc");
    assert_alt_clone_active(&b, &clone_id);
    assert!(press_test_key(&mut b, "Escape", "Escape", 0));

    assert!(matches!(b.tool, ToolState::Idle));
    assert_eq!(b.selection, BTreeSet::from([orig_id.clone()]));
    assert!(!b.doc().nodes.contains_key(&clone_id) && b.doc().nodes.contains_key(&remote_id));
    assert_eq!(b.doc().nodes.len(), 2);
    assert_rect_approx(b.bounds(&orig_id), orig_bounds);
    assert!(b.doc().check_invariants().is_ok());
}

fn verify_g6_resize_survives_sync() {
    let mut b = TestBoard::new("g6-res");
    let card = b.add_card(Rect::new(100.0, 100.0, 140.0, 100.0), "Resize");
    b.ack_as_snapshot("g6-res", 1);
    b.select(&[&card]);
    let se = b.handle_pos(ResizeHandle::Se);
    b.pointer_down_unified(sample(se.x, se.y, 10), 0, false);
    b.pointer_move_unified(&[sample(se.x + 40.0, se.y + 30.0, 20)], 0);
    assert!(matches!(b.tool, ToolState::Resizing(_)));
    let _ = send_unrelated_remote_card(&mut b, 2, "remote-res");
    assert!(matches!(b.tool, ToolState::Resizing(_)));
    b.pointer_up_unified(sample(se.x + 40.0, se.y + 30.0, 30));
    let resized = b.bounds(&card);
    assert!((resized.width - 180.0).abs() < 1e-4 && (resized.height - 130.0).abs() < 1e-4);
    assert!(b.doc().check_invariants().is_ok());
}

fn verify_g6_rotate_survives_sync() {
    let mut b = TestBoard::new("g6-rot");
    let card = b.add_card(Rect::new(100.0, 100.0, 140.0, 100.0), "Rotate");
    b.ack_as_snapshot("g6-rot", 1);
    b.select(&[&card]);
    b.set_input_modality(InputModality::Coarse);
    let rh = b.selection_overlay().rotate_handle.unwrap();
    b.pointer_down_unified(sample(rh.x, rh.y, 10), 0, false);
    b.pointer_move_unified(&[sample(rh.x + 60.0, rh.y + 40.0, 20)], 0);
    assert!(matches!(b.tool, ToolState::Rotating(_)));
    let _ = send_unrelated_remote_card(&mut b, 2, "remote-rot");
    assert!(matches!(b.tool, ToolState::Rotating(_)));
    b.pointer_up_unified(sample(rh.x + 60.0, rh.y + 40.0, 30));
    assert!(b.node(&card).rotation_rad.abs() > 0.1);
    assert!(b.doc().check_invariants().is_ok());
}

fn verify_g6_connector_end_survives_sync() {
    let mut b = TestBoard::new("g6-conn");
    let (_card1, _card_other, conn1) = setup_g5_bound_connector(&mut b, "g6-conn");
    let card3 = b.add_card(Rect::new(40.0, 260.0, 140.0, 100.0), "Rebind");
    b.ack_as_snapshot("g6-conn", 2);

    b.select(&[&conn1]);
    let handles = b.selection_overlay().connector_handles.unwrap();
    b.pointer_down_unified(sample(handles.start.x, handles.start.y, 10), 0, false);
    b.pointer_move_unified(&[sample(20.0, 210.0, 20)], 0);
    let _ = send_unrelated_remote_card(&mut b, 3, "remote-conn-1");
    assert!(matches!(b.tool, ToolState::DraggingConnectorEnd(_)));
    b.pointer_up_unified(sample(20.0, 210.0, 30));
    assert!(matches!(
        &b.node(&conn1).kind,
        NodeKind::Connector {
            start: ConnectorEndpoint::Free { .. },
            ..
        }
    ));

    let handles2 = b.selection_overlay().connector_handles.unwrap();
    b.pointer_down_unified(sample(handles2.end.x, handles2.end.y, 40), 0, false);
    b.pointer_move_unified(&[sample(40.0, 310.0, 50)], 0);
    let _ = send_unrelated_remote_card(&mut b, 4, "remote-conn-2");
    assert!(matches!(b.tool, ToolState::DraggingConnectorEnd(_)));
    b.pointer_up_unified(sample(40.0, 310.0, 60));
    assert!(matches!(
        &b.node(&conn1).kind,
        NodeKind::Connector {
            start: ConnectorEndpoint::Free { .. },
            end: ConnectorEndpoint::Bound { node_id, .. },
            ..
        } if *node_id == card3
    ));
    assert!(b.doc().check_invariants().is_ok());
}

#[test]
fn g6_resize_rotate_and_connector_end_survive_unrelated_sync_commit_on_up() {
    verify_g6_resize_survives_sync();
    verify_g6_rotate_survives_sync();
    verify_g6_connector_end_survives_sync();
}

fn find_action(engine: &CanvasEngine, query: &str, id: &str) -> ActionDescriptor {
    engine
        .search_actions(query, true)
        .into_iter()
        .find(|a| a.id == id)
        .unwrap()
}

#[test]
fn command_palette_toggle_actions_report_live_checked_state() {
    let mut b = TestBoard::new("palette-toggles");
    let checkbox = |checked| {
        Some(ActionCheckState {
            kind: ActionCheckKind::Checkbox,
            checked,
            mixed: false,
        })
    };

    let vim_before = find_action(&b, "vim", "editor.toggle_vim_mode");
    assert_eq!(vim_before.fallback_title, "Vim mode");
    assert_eq!(vim_before.check, checkbox(false));
    assert!(
        b.search_actions("toggle", true)
            .iter()
            .any(|a| a.id == "editor.toggle_vim_mode")
    );

    let _ = b.run_action(ActionId::ToggleVimMode, VP);
    assert_eq!(
        find_action(&b, "vim", "editor.toggle_vim_mode").check,
        checkbox(true)
    );
    assert_eq!(find_action(&b, "undo", "edit.undo").check, None);
    assert_eq!(find_action(&b, "eraser", "eraser.toggle_mode").check, None);
}

#[test]
fn command_palette_radio_actions_are_mutually_exclusive() {
    let mut b = TestBoard::new("palette-radio");
    let radio = |checked| {
        Some(ActionCheckState {
            kind: ActionCheckKind::Radio,
            checked,
            mixed: false,
        })
    };

    assert_eq!(
        find_action(&b, "eraser", "eraser.mode_pixel").check,
        radio(true)
    );
    assert_eq!(
        find_action(&b, "eraser", "eraser.mode_stroke").check,
        radio(false)
    );

    let _ = b.run_action(ActionId::SetEraserModeStroke, VP);
    assert_eq!(
        find_action(&b, "eraser", "eraser.mode_pixel").check,
        radio(false)
    );
    assert_eq!(
        find_action(&b, "eraser", "eraser.mode_stroke").check,
        radio(true)
    );

    let _ = b.run_action(ActionId::ToggleEraserMode, VP);
    assert_eq!(
        find_action(&b, "eraser", "eraser.mode_pixel").check,
        radio(true)
    );
    assert_eq!(
        find_action(&b, "eraser", "eraser.mode_stroke").check,
        radio(false)
    );
}

#[test]
fn command_palette_clean_wording_and_separate_text_card_tools() {
    for meta in actions::ALL_ACTIONS {
        assert!(
            !meta.fallback_title.contains("Toggle "),
            "action {} still uses 'Toggle ' wording: {}",
            meta.key,
            meta.fallback_title
        );
        assert_ne!(meta.key, "editor.toggle_card_chrome");
        assert_ne!(meta.key, "board.create_card");
    }

    let mut b = TestBoard::new("palette-tools");
    let card_action = find_action(&b, "card", "tool.card");
    assert_eq!(card_action.fallback_title, "Card Tool");
    assert_eq!(card_action.shortcut.as_deref(), Some("S"));

    let _ = b.press_key("s", "KeyS", 0, 10, VP);
    assert_eq!(b.tool_mode, ToolMode::Card);
    assert_eq!(b.selection_overlay().hover_cursor, "crosshair");

    let _ = b.press_key("t", "KeyT", 0, 20, VP);
    assert_eq!(b.tool_mode, ToolMode::Text);
    assert_eq!(b.selection_overlay().hover_cursor, "text");

    let _ = b.press_key("S", "KeyS", keymap::MOD_SHIFT, 30, VP);
    assert_eq!(b.tool_mode, ToolMode::Section);
}

fn assert_session_rect(session: &EditSessionView, expected: Rect) {
    assert_rect_approx(
        Rect::new(
            session.screen_x,
            session.screen_y,
            session.screen_width,
            session.screen_height,
        ),
        expected,
    );
}

#[test]
fn card_tool_click_places_blank_300x150_card_in_edit_mode() {
    let mut b = TestBoard::new("blank-card-click");
    assert_eq!(b.run_action(ActionId::ToolCard, VP), ActionEffect::Handled);
    assert_eq!(b.tool_mode, ToolMode::Card);

    b.pointer_down_unified(sample(400.0, 300.0, 10), 0, false);
    assert!(b.selection_overlay().creating_card.is_none());
    b.pointer_up_unified(sample(402.0, 301.0, 20));

    assert_eq!(b.tool_mode, ToolMode::Select);
    let session = b.active_edit_session().unwrap();
    assert_eq!((session.text.as_str(), session.caret_utf16), ("", 0));
    assert_eq!(
        (session.style.chrome, session.style.sizing),
        (CardChrome::Card, TextSizing::AutoHeight)
    );
    assert_session_rect(&session, Rect::new(250.0, 225.0, 300.0, 150.0));
}

#[test]
fn blank_card_stays_visible_styled_and_reeditable_after_exit() {
    let mut b = TestBoard::new("blank-card-rest");
    b.set_tool_mode(ToolMode::Card);
    b.click_unified(400.0, 300.0, 10, 0);

    b.end_editing();
    assert_eq!(b.doc().nodes.len(), 1);
    assert!(b.prepare_frame(VP).rect_count() >= 1);
    let id = b.doc().nodes.keys().next().unwrap().clone();
    let (eff, layout) = card_layout(&b, &id);
    assert!(layout.runs.is_empty());
    assert!((eff.width - 300.0).abs() < 1e-4 && (eff.height - 150.0).abs() < 1e-4);

    b.set_selection_font(TextFont::Sans);
    let (styled, _) = card_layout(&b, &id);
    assert!(styled.height >= 130.0);

    let center = b.camera.world_to_screen(geometry::rect_center(styled));
    assert_eq!(b.begin_editing_at(center).unwrap().text, "");
}

#[test]
fn card_tool_drag_previews_and_places_custom_sized_card() {
    let mut b = TestBoard::new("blank-card-drag");
    b.set_tool_mode(ToolMode::Card);
    b.pointer_down_unified(sample(100.0, 120.0, 10), 0, false);
    b.pointer_move_unified(&[sample(520.0, 360.0, 20)], 0);
    let preview = b.selection_overlay().creating_card.unwrap();
    assert_rect_approx(
        Rect::new(preview.x, preview.y, preview.width, preview.height),
        Rect::new(100.0, 120.0, 420.0, 240.0),
    );

    b.pointer_up_unified(sample(520.0, 360.0, 30));
    assert_eq!(b.tool_mode, ToolMode::Select);
    assert!(b.selection_overlay().creating_card.is_none());

    let session = b.active_edit_session().unwrap();
    assert_eq!(session.style.chrome, CardChrome::Card);
    assert!(
        (session.screen_width - 420.0).abs() < 1e-4 && (session.screen_height - 240.0).abs() < 1e-4
    );

    b.end_editing();
    b.set_tool_mode(ToolMode::Card);
    b.drag_unified((600.0, 100.0), (640.0, 130.0), 40, 0);
    let clamped = b.active_edit_session().unwrap();
    assert!(
        (clamped.screen_width - 160.0).abs() < 1e-4 && (clamped.screen_height - 130.0).abs() < 1e-4
    );
}

#[test]
fn loose_text_selection_bounds_hug_text_across_edit_shrink_and_resize() {
    let mut b = TestBoard::new("tight-loose-bounds");
    b.set_tool_mode(ToolMode::Text);
    b.select_pointer_down(Vec2::new(100.0, 100.0), false);
    b.select_pointer_up(Vec2::new(100.0, 100.0));
    let id = NodeId(b.active_edit_session().unwrap().node_id);
    let _ = b.splice_text(&id, 0, 0, "Hello world", 11);
    b.end_editing();

    let (sb_long, layout_long) = assert_selection_matches_card(&b, &id);
    let max_right = layout_long
        .runs
        .iter()
        .map(|r| r.x + r.width)
        .fold(0.0_f64, f64::max);
    assert!((sb_long.width - (max_right + 2.0)).abs() < 1e-4);
    assert!(sb_long.height > 20.0 && sb_long.height < 23.0);

    let _ = b.begin_editing_node(&id);
    let _ = b.splice_text(&id, 0, 11, "Hi", 2);
    b.end_editing();
    let (sb_short, _) = assert_selection_matches_card(&b, &id);
    assert!(sb_short.width < sb_long.width * 0.4 && sb_short.width < 24.0);
    let persisted = b.bounds(&id);
    assert!(
        (persisted.width - sb_short.width).abs() < 1e-4
            && (persisted.height - sb_short.height).abs() < 1e-4
    );

    b.set_tool_mode(ToolMode::Text);
    b.select_pointer_down(Vec2::new(200.0, 200.0), false);
    b.select_pointer_move(Vec2::new(310.0, 290.0), false);
    b.select_pointer_up(Vec2::new(310.0, 290.0));
    let wrap_id = NodeId(b.active_edit_session().unwrap().node_id);
    let _ = b.splice_text(&wrap_id, 0, 0, "One two three four five six", 27);
    b.end_editing();
    let (sb_wrapped, _) = assert_selection_matches_card(&b, &wrap_id);
    assert!((sb_wrapped.width - 110.0).abs() < 1e-4 && sb_wrapped.height > sb_short.height * 1.8);

    let east_edge = Vec2::new(
        sb_wrapped.x + sb_wrapped.width,
        sb_wrapped.y + sb_wrapped.height * 0.5,
    );
    b.select_pointer_down(east_edge, false);
    b.select_pointer_move(Vec2::new(east_edge.x + 390.0, east_edge.y), false);
    b.select_pointer_up(Vec2::new(east_edge.x + 390.0, east_edge.y));
    let (sb_wide, _) = assert_selection_matches_card(&b, &wrap_id);
    assert!(
        (sb_wide.width - 500.0).abs() < 1e-4 && (sb_wide.height - sb_short.height).abs() < 1e-4
    );
}

#[test]
fn toggle_lock_hotkey_and_undo_redo() {
    let mut b = TestBoard::new("f0c-lock");
    let mid = b.add_media(
        "m-toggle",
        Rect::new(100.0, 120.0, 200.0, 160.0),
        "a00099",
        false,
    );
    assert!(
        b.search_actions("unlock", false)
            .iter()
            .all(|a| a.id != "arrange.unlock_all_media")
    );

    b.select_pointer_down(Vec2::new(150.0, 160.0), false);
    b.select_pointer_up(Vec2::new(150.0, 160.0));
    assert_eq!(
        b.selection_overlay().active_media_lock,
        Some(PropertyState::Same(false))
    );

    let lock_res = b.press_key("l", "KeyL", MOD_PRIMARY | MOD_SHIFT, 10, VP);
    assert!(lock_res.handled && lock_res.action_id == Some("arrange.toggle_lock"));
    assert!(b.node(&mid).is_locked() && b.selection.contains(&mid));
    assert!(b.selection_overlay().selection_box.is_none());

    assert!(b.undo());
    assert!(!b.node(&mid).is_locked());
    assert!(b.redo());
    assert!(b.node(&mid).is_locked());
}

#[test]
fn locked_media_context_menu_unlocks_and_omits_edit_actions() {
    let mut b = TestBoard::new("f0c-ctx");
    let mid = b.add_media(
        "m-ctx",
        Rect::new(100.0, 120.0, 200.0, 160.0),
        "a00099",
        true,
    );

    let menu = b.prepare_context_menu_at(Vec2::new(150.0, 160.0), false);
    assert!(b.selection.contains(&mid) && menu.len() == 1);
    assert_eq!(
        (menu[0].id.as_str(), menu[0].fallback_title.as_str()),
        ("arrange.toggle_lock", "Unlock")
    );

    let _ = b.run_action(ActionId::ToggleLock, VP);
    assert!(!b.node(&mid).is_locked());
}

#[test]
fn unlock_all_media_and_semantic_labels() {
    let mut b = TestBoard::new("f0c-unlock-all");
    let mid = b.add_media(
        "m-img",
        Rect::new(100.0, 120.0, 200.0, 160.0),
        "a00099",
        true,
    );
    let pdf_id = b.insert(Node::new(
        NodeId("m-pdf".to_owned()),
        Rect::new(360.0, 120.0, 180.0, 240.0),
        "a00100",
        NodeKind::media(
            MediaSource::PdfPage {
                blob: canvas_schema::BlobHash("c".repeat(64)),
                page_index: 0,
            },
            true,
        ),
    ));

    let labels: BTreeMap<String, String> = b
        .semantic_tree()
        .reading_order
        .into_iter()
        .map(|n| (n.id.0, n.label))
        .collect();
    assert_eq!(
        labels.get(&mid.0).map(String::as_str),
        Some("Image (PNG) (Locked)")
    );
    assert_eq!(
        labels.get(&pdf_id.0).map(String::as_str),
        Some("PDF page 1 (Locked)")
    );

    assert!(find_action(&b, "unlock", "arrange.unlock_all_media").enabled);
    let _ = b.run_action(ActionId::UnlockAllMedia, VP);
    assert!(!b.node(&mid).is_locked() && !b.node(&pdf_id).is_locked());
    assert!(b.selection.contains(&mid) && b.selection.contains(&pdf_id));
}

#[test]
fn prepare_frame_sanitizes_negative_and_nan_viewports_without_panic() {
    let mut b = TestBoard::new("vp-sanitize");
    let valid_vp = Vec2::new(1024.0, 768.0);
    let _ = b.prepare_frame(valid_vp);

    b.set_tool_mode(ToolMode::Ink);
    b.drag_unified((0.0, 10.0), (80.0, 40.0), 10, 0);

    b.set_tool_mode(ToolMode::Connector);
    b.pointer_down_unified(sample(20.0, 20.0, 40), 0, false);
    b.pointer_move_unified(&[sample(160.0, 120.0, 50)], 0);
    assert!(matches!(b.tool, ToolState::CreatingConnector(_)));

    for bad_vp in [
        Vec2::new(-10.0, 600.0),
        Vec2::new(f64::NAN, 600.0),
        Vec2::new(800.0, -50.0),
    ] {
        assert!(b.prepare_frame(bad_vp).draw_op_count() > 0);
        assert_eq!(b.viewport(), valid_vp);
    }
}

#[test]
fn locked_media_over_empty_section_right_click_unlocks() {
    let mut b = TestBoard::new("sec-media-ctx");
    let sec_id = b.add_section(
        "sec-empty",
        Rect::new(50.0, 50.0, 400.0, 400.0),
        "Empty Section",
        "00",
    );
    let media_id = b.add_media(
        "m-over-sec",
        Rect::new(100.0, 100.0, 200.0, 200.0),
        "a00099",
        true,
    );

    let menu = b.prepare_context_menu_at(Vec2::new(150.0, 150.0), false);
    assert_eq!(b.selection, BTreeSet::from([media_id.clone()]));
    assert_eq!(menu.len(), 1);
    assert_eq!(
        (menu[0].id.as_str(), menu[0].fallback_title.as_str()),
        ("arrange.toggle_lock", "Unlock")
    );

    let header_menu = b.prepare_context_menu_at(Vec2::new(70.0, 30.0), false);
    assert_eq!(b.selection, BTreeSet::from([sec_id]));
    assert!(header_menu.iter().any(|a| a.id == "edit.delete_selection"));

    let _ = b.prepare_context_menu_at(Vec2::new(150.0, 150.0), false);
    assert_eq!(
        b.run_action(ActionId::ToggleLock, VP),
        ActionEffect::Handled
    );
    assert!(!b.node(&media_id).is_locked());
}

#[test]
fn transform_nodes_rejects_zero_sized_media_and_widget() {
    let mut b = TestBoard::new("transform-valid");
    let mid = b.add_media(
        "m-zero",
        Rect::new(10.0, 10.0, 120.0, 80.0),
        "a00099",
        false,
    );
    let wid = b.add_widget(Rect::new(200.0, 10.0, 160.0, 100.0), "ai.zero", "{}");

    for (id, rect) in [
        (mid, Rect::new(10.0, 10.0, 0.0, 80.0)),
        (wid, Rect::new(200.0, 10.0, 160.0, 0.0)),
    ] {
        let err = b
            .dispatch(&Command::TransformNodes {
                updates: vec![canvas_schema::NodeTransform {
                    id,
                    bounds: rect,
                    rotation_rad: 0.0,
                }],
                agent_turn: None,
            })
            .unwrap_err();
        assert_eq!(err, canvas_schema::Rejection::NonFiniteGeometry);
    }
    assert!(b.check_invariants().is_ok());
}

#[test]
fn nudge_locked_only_selection_is_disabled_and_ignored() {
    let mut b = TestBoard::new("nudge-locked");
    let orig = Rect::new(100.0, 120.0, 200.0, 160.0);
    let mid = b.add_media("m-nudge-lock", orig, "a00099", true);

    let _ = b.prepare_context_menu_at(Vec2::new(150.0, 160.0), false);
    assert_eq!(b.selection, BTreeSet::from([mid.clone()]));
    for act in [ActionId::NudgeLeft, ActionId::NudgeRightFast] {
        assert_eq!(
            actions::action_availability(&b, act),
            actions::ActionAvailability::Disabled("action.reason_locked")
        );
        assert_eq!(b.run_action(act, VP), ActionEffect::Ignored);
    }
    assert_eq!(b.bounds(&mid), orig);
}

#[test]
fn context_menu_unlocked_card_beats_locked_media_in_both_z_orders() {
    let mut b = TestBoard::new("ctx-card-vs-media");
    let card_above = b.add_card(Rect::new(120.0, 120.0, 140.0, 90.0), "Above");
    let m_below = b.add_media(
        "m-below",
        Rect::new(80.0, 80.0, 260.0, 220.0),
        "000010",
        true,
    );
    let overlap_menu = b.prepare_context_menu_at(Vec2::new(160.0, 160.0), false);
    assert_eq!(b.selection, BTreeSet::from([card_above]));
    assert!(overlap_menu.iter().all(|a| a.id != "arrange.toggle_lock"));

    let exposed_menu = b.prepare_context_menu_at(Vec2::new(90.0, 90.0), false);
    assert_eq!(b.selection, BTreeSet::from([m_below]));
    assert_eq!(exposed_menu.len(), 1);
    assert_eq!(
        (
            exposed_menu[0].id.as_str(),
            exposed_menu[0].fallback_title.as_str()
        ),
        ("arrange.toggle_lock", "Unlock")
    );

    let card_below = b.add_card(Rect::new(420.0, 120.0, 140.0, 90.0), "Below");
    let m_above = b.add_media(
        "m-above",
        Rect::new(380.0, 80.0, 260.0, 220.0),
        "zzzzzz",
        true,
    );
    let overlap_menu2 = b.prepare_context_menu_at(Vec2::new(460.0, 160.0), false);
    assert_eq!(b.selection, BTreeSet::from([card_below]));
    assert!(overlap_menu2.iter().all(|a| a.id != "arrange.toggle_lock"));

    let exposed_menu2 = b.prepare_context_menu_at(Vec2::new(390.0, 90.0), false);
    assert_eq!(b.selection, BTreeSet::from([m_above]));
    assert_eq!(exposed_menu2.len(), 1);
    assert_eq!(exposed_menu2[0].id, "arrange.toggle_lock");
}

#[test]
fn context_menu_section_header_and_border_beat_locked_media() {
    let mut b = TestBoard::new("ctx-sec-edge-vs-media");
    let sec_id = b.add_section(
        "sec",
        Rect::new(100.0, 100.0, 400.0, 300.0),
        "Section",
        "a00010",
    );
    let mid = b.add_media(
        "m-edge",
        Rect::new(80.0, 60.0, 300.0, 250.0),
        "zzzzzz",
        true,
    );

    let _ = b.prepare_context_menu_at(Vec2::new(120.0, 82.0), false);
    assert_eq!(b.selection, BTreeSet::from([sec_id.clone()]));
    let _ = b.prepare_context_menu_at(Vec2::new(100.0, 200.0), false);
    assert_eq!(b.selection, BTreeSet::from([sec_id]));

    let interior_menu = b.prepare_context_menu_at(Vec2::new(200.0, 200.0), false);
    assert_eq!(b.selection, BTreeSet::from([mid]));
    assert_eq!(interior_menu[0].id, "arrange.toggle_lock");
}

#[test]
fn context_menu_locked_media_beats_empty_section_across_z_orders() {
    let mut b = TestBoard::new("ctx-empty-sec-media");
    let sec_id = b.add_section(
        "sec-1",
        Rect::new(50.0, 50.0, 500.0, 400.0),
        "Section",
        "a00050",
    );
    let mid = b.add_media(
        "m-sb",
        Rect::new(120.0, 120.0, 160.0, 140.0),
        "a00080",
        false,
    );

    b.select(&[&mid]);
    let _ = b.run_action(ActionId::SendBackward, VP);
    let _ = b.run_action(ActionId::ToggleLock, VP);
    assert!(b.node(&mid).is_locked() && b.node(&mid).z_order < b.node(&sec_id).z_order);

    let menu = b.prepare_context_menu_at(Vec2::new(180.0, 180.0), false);
    assert_eq!(b.selection, BTreeSet::from([mid.clone()]));
    assert_eq!(
        (menu[0].id.as_str(), menu[0].fallback_title.as_str()),
        ("arrange.toggle_lock", "Unlock")
    );
    assert_eq!(
        b.run_action(ActionId::ToggleLock, VP),
        ActionEffect::Handled
    );
    assert!(!b.node(&mid).is_locked());

    b.select(&[&sec_id]);
    let _ = b.run_action(ActionId::BringForward, VP);
    b.select(&[&mid]);
    let _ = b.run_action(ActionId::ToggleLock, VP);
    let menu_bf = b.prepare_context_menu_at(Vec2::new(180.0, 180.0), false);
    assert_eq!(b.selection, BTreeSet::from([mid]));
    assert_eq!(menu_bf[0].id, "arrange.toggle_lock");

    let _ = b.prepare_context_menu_at(Vec2::new(450.0, 350.0), false);
    assert_eq!(b.selection, BTreeSet::from([sec_id]));
}

#[test]
fn context_menu_locked_media_parented_to_section_still_selectable() {
    let mut b = TestBoard::new("ctx-sec-parent-media");
    let sec_id = b.add_section(
        "sec-parent",
        Rect::new(50.0, 50.0, 500.0, 400.0),
        "Section",
        "a00050",
    );
    let child_mid = b.insert(
        make_media(
            "m-child",
            Rect::new(320.0, 120.0, 120.0, 120.0),
            "000001",
            true,
        )
        .with_parent(sec_id),
    );
    let menu_child = b.prepare_context_menu_at(Vec2::new(360.0, 180.0), false);
    assert_eq!(b.selection, BTreeSet::from([child_mid]));
    assert_eq!(menu_child[0].id, "arrange.toggle_lock");
}

#[test]
fn context_menu_selected_section_and_multiselect_gap_prefer_locked_media() {
    let mut b = TestBoard::new("ctx-sel-box-media");
    let sec_id = b.add_section(
        "sec-pop",
        Rect::new(50.0, 50.0, 500.0, 400.0),
        "Section",
        "a00010",
    );
    let card_in_sec = b.add_card(Rect::new(80.0, 80.0, 120.0, 80.0), "Child");
    let mut reparented = b.node(&card_in_sec).clone();
    reparented.parent = Some(sec_id.clone());
    b.dispatch(&Command::update(vec![reparented])).unwrap();

    let locked_in_sec = b.add_media(
        "m-in-sel-sec",
        Rect::new(260.0, 180.0, 140.0, 120.0),
        "a00005",
        true,
    );
    b.select(&[&sec_id]);
    let menu = b.prepare_context_menu_at(Vec2::new(320.0, 230.0), false);
    assert_eq!(b.selection, BTreeSet::from([locked_in_sec]));
    assert_eq!(
        (menu[0].id.as_str(), menu[0].fallback_title.as_str()),
        ("arrange.toggle_lock", "Unlock")
    );

    let c1 = b.add_card(Rect::new(700.0, 100.0, 100.0, 80.0), "C1");
    let c2 = b.add_card(Rect::new(1000.0, 300.0, 100.0, 80.0), "C2");
    let locked_in_gap = b.add_media(
        "m-in-gap",
        Rect::new(840.0, 180.0, 120.0, 100.0),
        "a00006",
        true,
    );
    b.select(&[&c1, &c2]);
    let gap_menu = b.prepare_context_menu_at(Vec2::new(890.0, 220.0), false);
    assert_eq!(b.selection, BTreeSet::from([locked_in_gap]));
    assert_eq!(gap_menu[0].id, "arrange.toggle_lock");
}

#[test]
fn context_menu_locked_media_overlapping_and_inside_group() {
    let mut b = TestBoard::new("ctx-group-media");
    let c1 = b.add_card(Rect::new(100.0, 100.0, 100.0, 80.0), "G1");
    let c2 = b.add_card(Rect::new(320.0, 100.0, 100.0, 80.0), "G2");
    let group_a = b.group(&[&c1, &c2]);
    let ext_media = b.add_media(
        "m-ext-grp",
        Rect::new(220.0, 90.0, 80.0, 100.0),
        "zzzzzz",
        true,
    );

    let _ = b.prepare_context_menu_at(Vec2::new(140.0, 140.0), false);
    assert_eq!(b.selection, BTreeSet::from([group_a]));
    let ext_menu = b.prepare_context_menu_at(Vec2::new(260.0, 140.0), false);
    assert_eq!(b.selection, BTreeSet::from([ext_media]));
    assert_eq!(ext_menu[0].id, "arrange.toggle_lock");

    let c3 = b.add_card(Rect::new(600.0, 100.0, 100.0, 80.0), "G3");
    let m_in_grp = b.add_media(
        "m-in-grp",
        Rect::new(740.0, 100.0, 120.0, 80.0),
        "a00020",
        false,
    );
    let group_b = b.group(&[&c3, &m_in_grp]);

    let mut locked_child = b.node(&m_in_grp).clone();
    locked_child.kind = make_media(
        "m-in-grp",
        Rect::new(740.0, 100.0, 120.0, 80.0),
        "a00020",
        true,
    )
    .kind;
    b.dispatch(&Command::update(vec![locked_child])).unwrap();

    let _ = b.prepare_context_menu_at(Vec2::new(640.0, 140.0), false);
    assert_eq!(b.selection, BTreeSet::from([group_b]));
    let in_grp_menu = b.prepare_context_menu_at(Vec2::new(790.0, 140.0), false);
    assert_eq!(b.selection, BTreeSet::from([m_in_grp]));
    assert_eq!(in_grp_menu[0].id, "arrange.toggle_lock");
}

#[test]
fn context_menu_multiselect_empty_gap_preserves_selection() {
    let mut b = TestBoard::new("ctx-gap-preserve");
    let c1 = b.add_card(Rect::new(100.0, 100.0, 100.0, 80.0), "One");
    let c2 = b.add_card(Rect::new(340.0, 240.0, 100.0, 80.0), "Two");
    b.select(&[&c1, &c2]);

    let menu = b.prepare_context_menu_at(Vec2::new(260.0, 200.0), false);
    assert_eq!(b.selection, BTreeSet::from([c1, c2]));
    for id in [
        "arrange.group",
        "edit.duplicate_selection",
        "edit.delete_selection",
    ] {
        assert!(menu.iter().any(|a| a.id == id));
    }
}

#[test]
fn camera_zoom_center_guards_non_finite_and_extreme_viewport() {
    let mut b = TestBoard::new("cam-guard");
    for bad_vp in [
        Vec2::new(f64::NAN, 800.0),
        Vec2::new(f64::INFINITY, -10.0),
        Vec2::new(-10.0, 600.0),
        Vec2::new(f64::MAX, f64::MAX),
    ] {
        for act in [ActionId::ZoomIn, ActionId::ZoomOut] {
            let _ = b.run_action(act, bad_vp);
            assert!(
                b.camera.origin.is_finite() && b.camera.zoom.is_finite() && b.camera.zoom > 0.0
            );
        }
    }
}

#[test]
fn camera_pan_and_zoom_guard_overflow_at_min_zoom() {
    let mut b = TestBoard::new("cam-overflow-guard");
    for _ in 0..30 {
        let _ = b.run_action(ActionId::ZoomOut, VP);
    }
    assert!((b.camera.zoom - Camera::MIN_ZOOM).abs() < 1e-9);

    b.handle_input(&InputEvent::Pan {
        delta: Vec2::new(1e308, 1e308),
    });
    assert!(b.camera.origin.is_finite());

    b.handle_input(&InputEvent::Zoom {
        screen_anchor: Vec2::new(1e308, 1e308),
        factor: 1.25,
    });
    assert!(b.camera.origin.is_finite() && b.camera.zoom.is_finite() && b.camera.zoom > 0.0);

    let inspected: serde_json::Value =
        serde_json::from_str(&serde_json::to_string(&b.inspect_viewport_with(VP, 1.0)).unwrap())
            .unwrap();
    assert!(
        inspected["camera"]["x"].is_f64()
            && inspected["camera"]["y"].is_f64()
            && inspected["camera"]["zoom"].is_f64()
    );
}

#[test]
fn selection_style_and_visible_projections_guard_non_finite_and_overflow() {
    let mut b = TestBoard::new("style-vp-guard");
    let card = b.add_card(Rect::new(40.0, 40.0, 140.0, 90.0), "Hi");
    b.select(&[&card]);
    b.adjust_selection_font_size(f64::NAN);
    b.set_selection_ink_color(Oklch::new(f32::NAN, f32::INFINITY, 0.0, 1.0));
    b.set_selection_section_fill(Oklch::new(0.5, f32::INFINITY, 0.0, 0.16));
    b.set_selection_connector_color(Oklch::new(0.5, 0.1, f32::NAN, 1.0));
    b.adjust_selection_ink_width(f32::NAN);
    b.adjust_selection_connector_width(f32::INFINITY);

    assert!(
        b.visible_sections(Vec2::new(f64::NAN, f64::INFINITY))
            .is_empty()
    );
    assert!(
        b.visible_connectors(Vec2::new(-10.0, f64::INFINITY))
            .is_empty()
    );
    assert!(
        b.visible_widgets(Vec2::new(f64::INFINITY, f64::NAN))
            .is_empty()
    );

    let frame = b.prepare_frame(Vec2::new(f64::MAX, f64::MAX));
    assert!(frame.rect_floats.iter().all(|v| v.is_finite()));
    assert!(frame.draw_ops.iter().all(|v| v.is_finite()));
}

#[test]
fn regression_extreme_oklch_chroma_and_hue_produce_finite_gpu_buffers() {
    let mut b = TestBoard::new("reg-oklch");
    let idx = b.prefs.add_color(Oklch::new(-10.0, 1e30, 1e38, 1.0));
    let active = b.prefs.active_color();
    assert_eq!(idx, b.prefs.active_color_index);
    assert!(
        (0.0..=1.0).contains(&active.l)
            && (0.0..=1.0).contains(&active.c)
            && (0.0..=360.0).contains(&active.h)
    );
    let rgb = active.to_linear_srgb();
    assert!(rgb.r.is_finite() && rgb.g.is_finite() && rgb.b.is_finite() && rgb.a.is_finite());

    b.set_tool_mode(ToolMode::Ink);
    b.handle_input(&InputEvent::PointerDown(sample_p(100.0, 100.0, 1, 0.5)));
    b.handle_input(&InputEvent::PointerMove(vec![sample_p(
        180.0, 160.0, 2, 0.6,
    )]));
    b.handle_input(&InputEvent::PointerUp(sample_p(220.0, 190.0, 3, 0.5)));

    let ink_id = b
        .doc()
        .nodes
        .keys()
        .next()
        .expect("ink stroke created")
        .clone();
    b.select(&[&ink_id]);
    b.set_selection_ink_color(Oklch::new(0.5, 1e30, 1e38, 1.0));

    b.handle_input(&InputEvent::PointerDown(sample_p(20.0, 20.0, 10, 0.5)));
    let frame = b.prepare_frame(VP);
    assert!(!frame.ink_floats.is_empty());
    assert!(
        frame.ink_floats.iter().all(|v| v.is_finite())
            && frame.draw_ops.iter().all(|v| v.is_finite())
    );
}

#[test]
fn regression_drawing_ink_with_max_viewport_emits_finite_draw_ops() {
    let mut b = TestBoard::new("reg-wet-max-vp");
    b.set_tool_mode(ToolMode::Ink);
    b.handle_input(&InputEvent::PointerDown(sample_p(50.0, 50.0, 1, 0.5)));
    assert!(matches!(b.tool, ToolState::DrawingInk(_)));

    let frame = b.prepare_frame(Vec2::new(f64::MAX, f64::MAX));
    assert!(!frame.draw_ops.is_empty());
    assert!(
        frame.draw_ops.iter().all(|v| v.is_finite())
            && frame.ink_floats.iter().all(|v| v.is_finite())
    );
}

#[test]
fn regression_ink_at_half_zoom_with_extreme_screen_coords_keeps_ink_floats_finite() {
    let mut b = TestBoard::new("reg-ink-zoom");
    b.camera.zoom = 0.5;
    b.set_tool_mode(ToolMode::Ink);
    b.handle_input(&InputEvent::PointerDown(sample_p(1e308, 1e308, 1, 0.5)));
    let frame = b.prepare_frame(VP);
    assert!(
        frame.ink_floats.iter().all(|v| v.is_finite())
            && frame.draw_ops.iter().all(|v| v.is_finite())
    );
}

fn assert_selection_json_finite(inspected: &serde_json::Value) {
    assert!(
        inspected["camera"]["x"].is_f64()
            && inspected["camera"]["y"].is_f64()
            && inspected["camera"]["zoom"].is_f64()
    );
    assert!(
        inspected["selection"]["box"]["left"].is_f64()
            && inspected["selection"]["box"]["top"].is_f64()
    );
    let handles = inspected["selection"]["handles"]
        .as_array()
        .expect("selection handles");
    assert_eq!(handles.len(), 4);
    for h in handles {
        assert!(h["x"].is_f64() && h["y"].is_f64());
    }
}

#[test]
fn regression_extreme_zoom_in_and_pan_keep_inspect_and_rect_floats_finite() {
    let mut b = TestBoard::new("reg-cam-bounds");
    let card = b.add_card(Rect::new(0.0, 0.0, 200.0, 120.0), "Origin Card");
    b.select(&[&card]);

    for _ in 0..5 {
        let _ = b.run_action(ActionId::ZoomIn, Vec2::new(f64::MAX, f64::MAX));
    }
    assert!(
        b.camera.origin.x.abs() <= MAX_CAMERA_ORIGIN
            && b.camera.origin.y.abs() <= MAX_CAMERA_ORIGIN
    );
    assert_selection_json_finite(&serde_json::to_value(b.inspect_viewport_with(VP, 1.0)).unwrap());

    b.handle_input(&InputEvent::Pan {
        delta: Vec2::new(1e307, 0.0),
    });
    assert!(b.camera.origin.x.abs() <= MAX_CAMERA_ORIGIN);
    let frame = b.prepare_frame(Vec2::new(f64::MAX, f64::MAX));
    assert!(!frame.rect_floats.is_empty());
    assert!(
        frame.rect_floats.iter().all(|v| v.is_finite())
            && frame.draw_ops.iter().all(|v| v.is_finite())
    );
}

#[test]
fn alloc_foreground_z_order_preserves_media_background_and_beats_brought_forward_nodes() {
    let mut b = TestBoard::new("z-alloc");
    b.add_media(
        "bg-media",
        Rect::new(40.0, 40.0, 200.0, 200.0),
        "a000000z1764490123456000000",
        false,
    );
    let fg_z = b.alloc_foreground_z_order();
    assert_eq!(fg_z, "a000001");
    assert!(fg_z.as_str() > "a000000z1764490123456000000");

    b.add_media(
        "high-media",
        Rect::new(80.0, 80.0, 200.0, 200.0),
        "z1z000001",
        false,
    );
    let above_high = b.alloc_foreground_z_order();
    assert!(
        above_high.as_str() > "z1z000001",
        "expected {above_high} > z1z000001"
    );
}

#[test]
fn drawing_ink_after_bring_forward_emits_ink_after_image_in_draw_ops() {
    let mut b = TestBoard::new("z-ink-after-bring-forward");
    let img_id = b.add_media("z-img", Rect::new(140.0, 150.0, 240.0, 180.0), "z1", false);

    b.select(&[&img_id]);
    assert_eq!(
        b.run_action(ActionId::BringForward, VP),
        ActionEffect::Handled
    );
    let brought_z = b.node(&img_id).z_order.clone();
    assert!(brought_z.as_str() > "z1", "expected {brought_z} > z1");

    b.selection.clear();
    b.draw_ink(&[(170.0, 190.0, 10), (240.0, 210.0, 20), (300.0, 230.0, 30)]);

    let frame = b.prepare_frame(VP);
    let ops: Vec<(f32, usize)> = frame
        .draw_ops
        .chunks_exact(frame::DRAW_OP_FLOATS)
        .enumerate()
        .map(|(idx, c)| (c[0], idx))
        .collect();
    let img_idx = ops
        .iter()
        .find(|(k, _)| (*k - frame::DRAW_OP_IMAGE).abs() < 0.5)
        .map(|(_, i)| *i)
        .expect("DRAW_OP_IMAGE op");
    let ink_idx = ops
        .iter()
        .rfind(|(k, _)| (*k - frame::DRAW_OP_INK).abs() < 0.5)
        .map(|(_, i)| *i)
        .expect("DRAW_OP_INK op");
    assert!(
        ink_idx > img_idx,
        "expected ink op ({ink_idx}) after image op ({img_idx}), ops={ops:?}"
    );
}
