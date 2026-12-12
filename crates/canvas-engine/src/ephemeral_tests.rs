use crate::connector::route_connector_in_scene;
use crate::test_kit::{TestBoard, TestPair, sample, take_presence};
use crate::{CanvasEngine, DRAW_OP_FLOATS, DRAW_OP_INK, INK_FLOATS_PER_SEGMENT, ToolMode};
use canvas_math::{Rect, Vec2};
use canvas_schema::{
    ClientId, ClientKind, ConnectorEndpoint, DraftRectKind, EphemeralDraft, EphemeralScene,
    EraserMode, InputEvent, LiveNodePose, NodeId, NodeKind, PeerPresence, SyncServerMsg,
};

fn card_screen_origin(engine: &CanvasEngine, id: &NodeId) -> Vec2 {
    let node = engine.doc().nodes.get(id).unwrap();
    let b = engine
        .effective_scene()
        .effective_node_bounds(&engine.sync.text, node);
    engine.camera.world_to_screen(Vec2::new(b.x, b.y))
}

fn first_card_screen_x(engine: &CanvasEngine) -> f64 {
    let node = engine
        .doc()
        .nodes
        .values()
        .find(|n| matches!(n.kind, NodeKind::Card { .. }))
        .unwrap();
    card_screen_origin(engine, &node.id).x
}

fn seed_card_ink_connector(pair: &mut TestPair) -> (NodeId, NodeId, NodeId) {
    let card_id = pair
        .a
        .add_card(Rect::new(100.0, 100.0, 200.0, 120.0), "Card");
    let ink_id = pair
        .a
        .draw_ink(&[(400.0, 100.0, 10), (480.0, 140.0, 20), (480.0, 140.0, 30)]);
    let conn_id = pair.a.add_connector(
        "conn-1",
        ConnectorEndpoint::bound_fixed(card_id.clone(), Vec2::new(1.0, 0.5)),
        ConnectorEndpoint::free(Vec2::new(400.0, 160.0)),
        "z0001",
        None,
    );
    let _ = pair.sync_a_to_b();
    (card_id, ink_id, conn_id)
}

#[test]
fn pose_extraction_covers_drag_and_resize() {
    let mut pair = TestPair::new("extract-drag-resize");
    let (card_id, ink_id, _) = seed_card_ink_connector(&mut pair);

    // 1. Dragging a card + ink stroke
    pair.a.set_tool_mode(ToolMode::Select);
    pair.a.selection.clear();
    pair.a.selection.insert(card_id.clone());
    pair.a.selection.insert(ink_id.clone());
    pair.a.select_pointer_down(Vec2::new(150.0, 150.0), false);
    pair.a.select_pointer_move(Vec2::new(220.0, 190.0), false);
    pair.a.queue_presence_screen(Some(Vec2::new(220.0, 190.0)));
    let drag_p = take_presence(&mut pair.a);
    let drag_eph = drag_p.ephemeral.as_ref().unwrap();
    assert!(drag_eph.gesture_id > 0);
    assert_eq!(drag_eph.poses.len(), 2);
    let xf = drag_eph
        .poses
        .iter()
        .find(|p| p.node_id == ink_id)
        .unwrap()
        .ink_transform
        .unwrap();
    assert!((xf.dx - 70.0).abs() < 1e-6);
    assert!((xf.dy - 40.0).abs() < 1e-6);
    pair.a.handle_input(&InputEvent::PointerCancel);
    let _ = pair.a.drain_sync_outbox();

    // 2. Resizing the card (SE handle at 300, 220)
    pair.a.selection.clear();
    pair.a.selection.insert(card_id.clone());
    pair.a.select_pointer_down(Vec2::new(300.0, 220.0), false);
    pair.a.select_pointer_move(Vec2::new(360.0, 270.0), false);
    pair.a.queue_presence_screen(Some(Vec2::new(360.0, 270.0)));
    let res_pose = &take_presence(&mut pair.a).ephemeral.unwrap().poses[0];
    assert_eq!(res_pose.node_id, card_id);
    assert!((res_pose.bounds.width - 260.0).abs() < 1.0);
    assert!((res_pose.bounds.height - 170.0).abs() < 1.0);
}

#[test]
fn pose_extraction_covers_rotate_and_connector_end() {
    let mut pair = TestPair::new("extract-rotate-conn");
    let (card_id, _, conn_id) = seed_card_ink_connector(&mut pair);

    // 1. Rotating the card via NE outer-corner rotate zone (card at 100..300 x 100..220)
    pair.a.set_tool_mode(ToolMode::Select);
    pair.a.selection.clear();
    pair.a.selection.insert(card_id);
    pair.a.select_pointer_down(Vec2::new(315.0, 85.0), false);
    pair.a.select_pointer_move(Vec2::new(340.0, 220.0), false);
    pair.a.queue_presence_screen(Some(Vec2::new(340.0, 220.0)));
    let rot_pose = &take_presence(&mut pair.a).ephemeral.unwrap().poses[0];
    assert!(rot_pose.rotation_rad.abs() > 0.2);
    pair.a.handle_input(&InputEvent::PointerCancel);
    let _ = pair.a.drain_sync_outbox();

    // 2. DraggingConnectorEnd (free end at 400, 160)
    pair.a.selection.clear();
    pair.a.selection.insert(conn_id.clone());
    pair.a.select_pointer_down(Vec2::new(400.0, 160.0), false);
    pair.a.select_pointer_move(Vec2::new(470.0, 210.0), false);
    pair.a.queue_presence_screen(Some(Vec2::new(470.0, 210.0)));
    let end_pose = &take_presence(&mut pair.a).ephemeral.unwrap().poses[0];
    assert_eq!(end_pose.node_id, conn_id);
    assert!(matches!(
        end_pose.connector_endpoints,
        Some((_, ConnectorEndpoint::Free { pos })) if (pos.x - 470.0).abs() < 1.0
    ));
}

#[test]
fn pose_extraction_covers_creation_drafts_and_whole_stroke_erasing() {
    let mut pair = TestPair::new("extract-drafts");
    let (_, ink_id, _) = seed_card_ink_connector(&mut pair);

    for (mode, expected) in [
        (ToolMode::Card, DraftRectKind::Card),
        (ToolMode::Text, DraftRectKind::Text),
        (ToolMode::Section, DraftRectKind::Section),
    ] {
        pair.a.set_tool_mode(mode);
        pair.a.select_pointer_down(Vec2::new(50.0, 50.0), false);
        pair.a.select_pointer_move(Vec2::new(210.0, 170.0), false);
        pair.a.queue_presence_screen(Some(Vec2::new(210.0, 170.0)));
        let p = take_presence(&mut pair.a);
        assert!(matches!(
            p.ephemeral.as_ref().and_then(|e| e.draft.as_ref()),
            Some(EphemeralDraft::RectPreview { rect_kind, .. }) if *rect_kind == expected
        ));
        let _ = pair
            .b
            .receive_sync_msg(SyncServerMsg::PeerPresence { peers: vec![p] });
        assert!(pair.b.prepare_frame(Vec2::new(800.0, 600.0)).rect_count() >= 1);
        pair.a.handle_input(&InputEvent::PointerCancel);
        let _ = pair.a.drain_sync_outbox();
    }

    pair.a.set_tool_mode(ToolMode::Connector);
    pair.a.select_pointer_down(Vec2::new(10.0, 10.0), false);
    pair.a.select_pointer_move(Vec2::new(90.0, 90.0), false);
    pair.a.queue_presence_screen(Some(Vec2::new(90.0, 90.0)));
    let conn_draft = take_presence(&mut pair.a);
    assert!(matches!(
        conn_draft.ephemeral.as_ref().and_then(|e| e.draft.as_ref()),
        Some(EphemeralDraft::ConnectorPreview { .. })
    ));
    pair.a.handle_input(&InputEvent::PointerCancel);
    let _ = pair.a.drain_sync_outbox();

    pair.a.prefs.eraser_mode = EraserMode::WholeStroke;
    pair.a.set_tool_mode(ToolMode::Eraser);
    pair.a
        .handle_input(&InputEvent::PointerDown(sample(440.0, 120.0, 100)));
    pair.a.queue_presence_screen(Some(Vec2::new(440.0, 120.0)));
    let erase_p = take_presence(&mut pair.a);
    assert_eq!(erase_p.ephemeral.as_ref().unwrap().dimmed, vec![ink_id]);
    let _ = pair.b.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![erase_p],
    });
    let frame = pair.b.prepare_frame(Vec2::new(800.0, 600.0));
    assert!(
        frame
            .draw_ops
            .chunks_exact(DRAW_OP_FLOATS)
            .any(|b| (b[0] - DRAW_OP_INK).abs() < 0.5 && b[3] < 0.35),
        "remote whole-stroke erase should dim ink"
    );
}

#[test]
fn pose_spring_converges_monotonically_without_overshoot_and_is_framerate_independent() {
    let make_viewer = || {
        let mut board = TestBoard::from_engine(CanvasEngine::with_client(
            canvas_schema::BoardId("spring-pose".to_owned()),
            ClientId("viewer".to_owned()),
            "Viewer".to_owned(),
            false,
        ));
        let id = board.add_card(Rect::new(100.0, 100.0, 200.0, 120.0), "Hi");
        let mut p1 = PeerPresence::resting(
            ClientId("p1".to_owned()),
            "P1".to_owned(),
            ClientKind::Web,
            180.0,
        );
        p1.cursor = Some(Vec2::new(150.0, 150.0));
        let _ = board.receive_sync_msg(SyncServerMsg::PeerPresence {
            peers: vec![p1.clone()],
        });
        p1.cursor = Some(Vec2::new(350.0, 150.0));
        p1.ephemeral = Some(EphemeralScene {
            gesture_id: 1,
            poses: vec![LiveNodePose::new(
                id,
                Rect::new(300.0, 100.0, 200.0, 120.0),
                0.0,
            )],
            ..EphemeralScene::default()
        });
        let _ = board.receive_sync_msg(SyncServerMsg::PeerPresence { peers: vec![p1] });
        board
    };

    let (mut v60, mut v120) = (make_viewer(), make_viewer());

    let mut prev_x = 100.0;
    for _ in 0..12 {
        assert!(v120.step_presence(1.0 / 120.0).scene_moved);
        let x = first_card_screen_x(&v120);
        assert!(x >= prev_x - 1e-9, "pose moved backwards: {x} < {prev_x}");
        assert!(x <= 300.0 + 1e-6, "pose overshot target: {x}");
        prev_x = x;
    }
    for _ in 0..6 {
        let _ = v60.step_presence(1.0 / 60.0);
    }
    let (x60, x120) = (first_card_screen_x(&v60), first_card_screen_x(&v120));
    assert!(
        (x60 - x120).abs() < 1e-6,
        "60Hz ({x60}) and 120Hz ({x120}) must match analytically"
    );

    for _ in 0..80 {
        let _ = v120.step_presence(1.0 / 120.0);
    }
    assert!((first_card_screen_x(&v120) - 300.0).abs() < 0.15);
    assert!(!v120.step_presence(1.0 / 120.0).scene_moved);
}

#[test]
fn local_authority_wins_over_remote_ephemeral_pose_on_same_node() {
    let mut pair = TestPair::new("local-auth");
    let card_a = pair.a.add_card(Rect::new(50.0, 50.0, 160.0, 100.0), "A");
    let card_b = pair.a.add_card(Rect::new(300.0, 50.0, 160.0, 100.0), "B");
    let _ = pair.sync_a_to_b();

    // Local viewer drags card_a down (+0, +100).
    pair.b.set_tool_mode(ToolMode::Select);
    pair.b.select_pointer_down(Vec2::new(100.0, 80.0), false);
    pair.b.select_pointer_move(Vec2::new(100.0, 180.0), false);

    let mut remote = PeerPresence::resting(
        ClientId("actor".to_owned()),
        "Actor".to_owned(),
        ClientKind::Web,
        120.0,
    );
    remote.cursor = Some(Vec2::new(500.0, 50.0));
    remote.ephemeral = Some(EphemeralScene {
        gesture_id: 1,
        poses: vec![
            LiveNodePose::new(card_a.clone(), Rect::new(500.0, 50.0, 160.0, 100.0), 0.0),
            LiveNodePose::new(card_b.clone(), Rect::new(520.0, 220.0, 160.0, 100.0), 0.0),
        ],
        ..EphemeralScene::default()
    });
    let _ = pair.b.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![remote],
    });
    for _ in 0..40 {
        let _ = pair.b.step_presence(1.0 / 60.0);
    }

    let view_a = card_screen_origin(&pair.b, &card_a);
    let view_b = card_screen_origin(&pair.b, &card_b);
    assert!((view_a.x - 50.0).abs() < 1e-6 && (view_a.y - 150.0).abs() < 1e-6);
    assert!((view_b.x - 520.0).abs() < 0.2 && (view_b.y - 220.0).abs() < 0.2);
}

#[test]
fn attached_elbow_connector_reroutes_live_during_remote_card_drag() {
    let mut pair = TestPair::new("live-connector");
    let card_id = pair
        .a
        .add_card(Rect::new(100.0, 100.0, 160.0, 100.0), "Source");
    let conn_id = pair.a.add_connector(
        "conn-live",
        ConnectorEndpoint::bound_fixed(card_id.clone(), Vec2::new(1.0, 0.5)),
        ConnectorEndpoint::free(Vec2::new(500.0, 150.0)),
        "z0001",
        None,
    );
    let _ = pair.sync_a_to_b();

    pair.a.set_tool_mode(ToolMode::Select);
    pair.a.select_pointer_down(Vec2::new(150.0, 150.0), false);
    pair.a.select_pointer_move(Vec2::new(150.0, 330.0), false);
    pair.a.queue_presence_screen(Some(Vec2::new(150.0, 330.0)));
    let presence = take_presence(&mut pair.a);
    assert_eq!(presence.ephemeral.as_ref().unwrap().poses.len(), 1);

    let _ = pair.b.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![presence],
    });
    for _ in 0..40 {
        let _ = pair.b.step_presence(1.0 / 60.0);
    }

    assert!((pair.b.bounds(&card_id).y - 100.0).abs() < 1e-9);
    let conn_node = pair.b.node(&conn_id);
    let route =
        route_connector_in_scene(&pair.b.effective_scene(), &pair.b.sync.text, conn_node).unwrap();
    assert!((route.start_pos.x - 260.0).abs() < 0.25 && (route.start_pos.y - 330.0).abs() < 0.25);
    assert!((route.end_pos.x - 500.0).abs() < 0.25 && (route.end_pos.y - 150.0).abs() < 0.25);
}

#[test]
fn commit_handoff_avoids_snapback_and_ink_double_jump_even_with_stale_presence() {
    let mut pair = TestPair::new("handoff");
    let ink_id = pair
        .a
        .draw_ink(&[(100.0, 100.0, 10), (160.0, 100.0, 20), (160.0, 100.0, 30)]);
    let _ = pair.sync_a_to_b();

    pair.a.set_tool_mode(ToolMode::Select);
    pair.a.select_pointer_down(Vec2::new(130.0, 100.0), false);
    pair.a.select_pointer_move(Vec2::new(330.0, 100.0), false);
    pair.a.queue_presence_screen(Some(Vec2::new(330.0, 100.0)));
    let in_flight = take_presence(&mut pair.a);

    let _ = pair.b.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![in_flight.clone()],
    });
    for _ in 0..40 {
        let _ = pair.b.step_presence(1.0 / 60.0);
    }
    let pre_commit_x = {
        let f = pair.b.prepare_frame(Vec2::new(1000.0, 600.0));
        assert!(f.ink_segment_count() > 0);
        f64::from(f.ink_floats[0])
    };
    assert!((pre_commit_x - 300.0).abs() < 1.0);

    pair.a.select_pointer_up(Vec2::new(330.0, 100.0));
    let _ = pair.sync_a_to_b();

    let _ = pair.b.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![in_flight],
    });
    let _ = pair.b.step_presence(1.0 / 60.0);
    let post_commit_x = {
        let f = pair.b.prepare_frame(Vec2::new(1000.0, 600.0));
        assert!(f.ink_floats.len() >= INK_FLOATS_PER_SEGMENT);
        f64::from(f.ink_floats[0])
    };
    assert!(
        (post_commit_x - 300.0).abs() < 1.0,
        "ink double-jumped or snapped back: x={post_commit_x}"
    );
    assert!((pair.b.bounds(&ink_id).x - 296.0).abs() < 2.0);
    assert!(pair.a.undo());
    assert!((pair.a.bounds(&ink_id).x - 96.0).abs() < 2.0);
}

#[test]
fn pointer_cancel_and_peer_disconnect_clean_overlays_without_mutating_doc() {
    let mut pair = TestPair::new("cancel-disconnect");
    let card_id = pair.a.add_card(Rect::new(80.0, 80.0, 160.0, 100.0), "Doc");
    let _ = pair.sync_a_to_b();
    let initial_hash = pair.b.doc().canonical_hash();

    pair.a.set_tool_mode(ToolMode::Select);
    pair.a.select_pointer_down(Vec2::new(120.0, 120.0), false);
    pair.a.select_pointer_move(Vec2::new(320.0, 260.0), false);
    pair.a.queue_presence_screen(Some(Vec2::new(320.0, 260.0)));
    let moving = take_presence(&mut pair.a);

    let _ = pair.b.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![moving.clone()],
    });
    for _ in 0..40 {
        let _ = pair.b.step_presence(1.0 / 60.0);
    }
    assert!((first_card_screen_x(&pair.b) - 280.0).abs() < 0.5);

    pair.a.handle_input(&InputEvent::PointerCancel);
    let cleared = take_presence(&mut pair.a);
    assert!(cleared.ephemeral.is_none());
    let _ = pair.b.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![cleared],
    });
    assert!((first_card_screen_x(&pair.b) - 80.0).abs() < 1e-6);
    assert_eq!(pair.b.doc().canonical_hash(), initial_hash);

    let _ = pair.b.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![moving],
    });
    for _ in 0..40 {
        let _ = pair.b.step_presence(1.0 / 60.0);
    }
    assert!((first_card_screen_x(&pair.b) - 280.0).abs() < 0.5);
    let _ = pair
        .b
        .receive_sync_msg(SyncServerMsg::PeerPresence { peers: Vec::new() });
    assert!((first_card_screen_x(&pair.b) - 80.0).abs() < 1e-6);
    assert_eq!(pair.b.doc().canonical_hash(), initial_hash);
    assert!(pair.b.doc().nodes.contains_key(&card_id));
}

fn start_peer_card_drag(pair: &mut TestPair, card_id: &NodeId, target_screen: Vec2) {
    pair.a.queue_presence_screen(Some(Vec2::new(150.0, 150.0)));
    let init_presence = take_presence(&mut pair.a);
    let _ = pair.b.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![init_presence],
    });
    pair.a.set_tool_mode(ToolMode::Select);
    pair.a.selection.clear();
    pair.a.selection.insert(card_id.clone());
    pair.a.select_pointer_down(Vec2::new(150.0, 150.0), false);
    pair.a.select_pointer_move(target_screen, false);
    pair.a.queue_presence_screen(Some(target_screen));
    let drag_presence = take_presence(&mut pair.a);
    assert_eq!(drag_presence.ephemeral.as_ref().unwrap().poses.len(), 1);
    assert!(pair.b.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![drag_presence],
    }));
}

fn assert_edit_tracks_drag_monotonically(viewer: &mut CanvasEngine, expected_caret: usize) {
    let mut prev_x = 100.0;
    let mut saw_intermediate = false;
    for _ in 0..45 {
        let step = viewer.step_presence(1.0 / 60.0);
        let edit = viewer.active_edit_session().unwrap();
        assert!(edit.screen_x >= prev_x - 1e-6 && edit.screen_x <= 320.0 + 1e-6);
        if edit.screen_x > 110.0 && edit.screen_x < 310.0 {
            saw_intermediate = true;
            assert!(step.scene_moved);
        }
        assert_eq!(edit.caret_utf16, expected_caret);
        prev_x = edit.screen_x;
    }
    assert!(
        saw_intermediate,
        "edit session should animate across frames"
    );
}

#[test]
fn active_edit_session_tracks_remote_peer_live_drag_and_durable_commit() {
    let mut pair = TestPair::new("edit-tracks-peer-drag");
    let card_id = pair
        .a
        .add_card(Rect::new(100.0, 100.0, 200.0, 120.0), "Hello");
    let _ = pair.sync_a_to_b();

    let initial = pair.b.begin_editing_node(&card_id).unwrap();
    assert!((initial.screen_x - 100.0).abs() < 1e-6);
    assert_eq!(initial.caret_utf16, 5);

    start_peer_card_drag(&mut pair, &card_id, Vec2::new(370.0, 290.0));
    assert_edit_tracks_drag_monotonically(&mut pair.b, 5);

    let settled = pair.b.active_edit_session().unwrap();
    let card_origin = card_screen_origin(&pair.b, &card_id);
    assert!((settled.screen_x - 320.0).abs() < 0.25 && (settled.screen_y - 240.0).abs() < 0.25);
    assert!((settled.screen_x - card_origin.x).abs() < 1e-6);

    pair.a.select_pointer_up(Vec2::new(370.0, 290.0));
    let _ = pair.sync_a_to_b();
    let after_commit = pair.b.active_edit_session().unwrap();
    assert!(
        (after_commit.screen_x - 320.0).abs() < 0.25
            && (after_commit.screen_y - 240.0).abs() < 0.25
    );
    assert_eq!(after_commit.caret_utf16, 5);
}

#[test]
fn active_edit_session_tracks_concurrent_typing_and_remote_rotation() {
    let mut pair = TestPair::new("edit-typing-and-rot");
    let card_id = pair
        .a
        .add_card(Rect::new(100.0, 100.0, 200.0, 120.0), "Hello");
    let _ = pair.sync_a_to_b();

    let initial = pair.b.begin_editing_node(&card_id).unwrap();
    start_peer_card_drag(&mut pair, &card_id, Vec2::new(370.0, 290.0));
    for _ in 0..45 {
        let _ = pair.b.step_presence(1.0 / 60.0);
    }

    let extra = "\n\nLine 2\n\nLine 3\n\nLine 4\n\nLine 5\n\nLine 6";
    let next_caret = 5 + extra.encode_utf16().count();
    assert!(pair.b.apply_text_splice(
        &card_id,
        &canvas_sync::Utf16Splice {
            utf16_start: 5,
            utf16_delete_len: 0,
            insert_text: extra.to_owned(),
        },
        next_caret,
    ));
    let while_typing = pair.b.active_edit_session().unwrap();
    assert!((while_typing.screen_x - 320.0).abs() < 0.25);
    assert!(while_typing.screen_height > initial.screen_height);

    pair.a.select_pointer_up(Vec2::new(370.0, 290.0));
    let _ = pair.sync_a_to_b();
    let after_drop = pair.b.active_edit_session().unwrap();
    assert!((after_drop.screen_x - 320.0).abs() < 0.25);
    assert_eq!(after_drop.caret_utf16, next_caret);

    let mut rot_presence = PeerPresence::resting(
        ClientId("actor".to_owned()),
        "Actor".to_owned(),
        ClientKind::Web,
        210.0,
    );
    rot_presence.cursor = Some(Vec2::new(500.0, 240.0));
    rot_presence.ephemeral = Some(EphemeralScene {
        gesture_id: 99,
        poses: vec![LiveNodePose::new(
            card_id,
            Rect::new(320.0, 240.0, 200.0, 120.0),
            0.4,
        )],
        ..EphemeralScene::default()
    });
    let _ = pair.b.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![rot_presence],
    });
    for _ in 0..45 {
        let _ = pair.b.step_presence(1.0 / 60.0);
    }
    let rotated = pair.b.active_edit_session().unwrap();
    assert!((rotated.rotation_rad - 0.4).abs() < 0.02);
    assert!(rotated.use_upright_lens);
}
