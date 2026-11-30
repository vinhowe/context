use crate::connector::route_connector_in_scene;
use crate::{CanvasEngine, DRAW_OP_FLOATS, DRAW_OP_INK, INK_FLOATS_PER_SEGMENT, ToolMode};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    BoardId, ClientId, Command, ConnectorCap, ConnectorEndpoint, DraftRectKind, EphemeralDraft,
    EphemeralScene, EraserMode, InputEvent, LiveNodePose, Node, NodeId, NodeKind, PeerPresence,
    StylusSample, SyncClientMsg, SyncServerMsg,
};
use canvas_sync::{PushOutcome, SyncServerState};
use std::collections::BTreeMap;

fn sample(x: f64, y: f64, ts: i64) -> StylusSample {
    StylusSample {
        screen: Vec2::new(x, y),
        timestamp_ms: ts,
        pressure: 0.7,
        tilt_x: 0.0,
        tilt_y: 0.0,
        is_predicted: false,
    }
}

fn setup_pair(board_name: &str) -> (SyncServerState, CanvasEngine, CanvasEngine) {
    let board = BoardId(board_name.to_owned());
    let server = SyncServerState::new(board.clone());
    let mut actor = CanvasEngine::with_client(
        board.clone(),
        ClientId("actor".to_owned()),
        "Actor".to_owned(),
        false,
    );
    let mut viewer = CanvasEngine::with_client(
        board,
        ClientId("viewer".to_owned()),
        "Viewer".to_owned(),
        false,
    );
    actor.sync_connected();
    viewer.sync_connected();
    let _ = actor.drain_sync_outbox();
    let _ = viewer.drain_sync_outbox();
    (server, actor, viewer)
}

fn sync_all_commits(
    server: &mut SyncServerState,
    a: &mut CanvasEngine,
    b: &mut CanvasEngine,
) -> Option<PeerPresence> {
    let mut last_presence = None;
    for msg in a.drain_sync_outbox() {
        match msg {
            SyncClientMsg::PushPatch { op_id, patch } => {
                if let PushOutcome::Broadcast(bcast) = server.handle_push(op_id, patch) {
                    let _ = a.receive_sync_msg(bcast.clone());
                    let _ = b.receive_sync_msg(bcast);
                }
            }
            SyncClientMsg::Presence {
                cursor,
                tool,
                wet_ink,
                ephemeral,
            } => {
                last_presence = Some(PeerPresence {
                    client_id: a.sync.client_id.clone(),
                    display_name: a.sync.display_name.clone(),
                    is_agent: false,
                    client_kind: a.sync.client_kind,
                    cursor,
                    tool,
                    hue: 210.0,
                    wet_ink: wet_ink.map(|b| *b),
                    ephemeral: ephemeral.map(|b| *b),
                });
            }
            SyncClientMsg::TextUpdate {
                update_b64,
                agent_turn,
            } => {
                let _ = b.receive_sync_msg(SyncServerMsg::TextUpdate {
                    server_seq: 0,
                    client_id: a.sync.client_id.clone(),
                    update_b64,
                    agent_turn,
                });
            }
            SyncClientMsg::Hello { .. } => {}
        }
    }
    last_presence
}

fn take_presence(engine: &mut CanvasEngine) -> PeerPresence {
    engine
        .drain_sync_outbox()
        .into_iter()
        .rev()
        .find_map(|m| match m {
            SyncClientMsg::Presence {
                cursor,
                tool,
                wet_ink,
                ephemeral,
            } => Some(PeerPresence {
                client_id: engine.sync.client_id.clone(),
                display_name: engine.sync.display_name.clone(),
                is_agent: false,
                client_kind: engine.sync.client_kind,
                cursor,
                tool,
                hue: 210.0,
                wet_ink: wet_ink.map(|b| *b),
                ephemeral: ephemeral.map(|b| *b),
            }),
            _ => None,
        })
        .unwrap()
}

fn seed_card_ink_connector(
    server: &mut SyncServerState,
    actor: &mut CanvasEngine,
    viewer: &mut CanvasEngine,
) -> (NodeId, NodeId, NodeId) {
    let card_id = actor
        .create_card(Rect::new(100.0, 100.0, 200.0, 120.0), "Card")
        .unwrap();
    actor.set_tool_mode(ToolMode::Ink);
    actor.handle_input(&InputEvent::PointerDown(sample(400.0, 100.0, 10)));
    actor.handle_input(&InputEvent::PointerMove(vec![sample(480.0, 140.0, 20)]));
    actor.handle_input(&InputEvent::PointerUp(sample(480.0, 140.0, 30)));
    let ink_id = actor
        .doc()
        .nodes
        .values()
        .find(|n| matches!(n.kind, NodeKind::Ink(_)))
        .unwrap()
        .id
        .clone();
    let conn_id = NodeId("conn-1".to_owned());
    actor
        .dispatch(&Command::CreateNode {
            node: Node {
                id: conn_id.clone(),
                parent: None,
                bounds: Rect::new(300.0, 160.0, 100.0, 20.0),
                rotation_rad: 0.0,
                z_order: "z0001".to_owned(),
                kind: NodeKind::Connector {
                    start: ConnectorEndpoint::Bound {
                        node_id: card_id.clone(),
                        anchor: Vec2::new(1.0, 0.5),
                    },
                    end: ConnectorEndpoint::Free {
                        pos: Vec2::new(400.0, 160.0),
                    },
                    color: Oklch::new(0.5, 0.1, 220.0, 1.0),
                    width: 2.5,
                    start_cap: ConnectorCap::None,
                    end_cap: ConnectorCap::Arrow,
                    label: None,
                },
                extra: BTreeMap::new(),
            },
            agent_turn: None,
        })
        .unwrap();
    let _ = sync_all_commits(server, actor, viewer);
    (card_id, ink_id, conn_id)
}

#[test]
fn pose_extraction_covers_drag_and_resize() {
    let (mut server, mut actor, mut viewer) = setup_pair("extract-drag-resize");
    let (card_id, ink_id, _) = seed_card_ink_connector(&mut server, &mut actor, &mut viewer);

    // 1. Dragging a card + ink stroke
    actor.set_tool_mode(ToolMode::Select);
    actor.selection.clear();
    actor.selection.insert(card_id.clone());
    actor.selection.insert(ink_id.clone());
    actor.select_pointer_down(Vec2::new(150.0, 150.0), false);
    actor.select_pointer_move(Vec2::new(220.0, 190.0), false);
    actor.queue_presence_screen(Some(Vec2::new(220.0, 190.0)));
    let drag_p = take_presence(&mut actor);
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
    actor.handle_input(&InputEvent::PointerCancel);
    let _ = actor.drain_sync_outbox();

    // 2. Resizing the card (SE handle at 300, 220)
    actor.selection.clear();
    actor.selection.insert(card_id.clone());
    actor.select_pointer_down(Vec2::new(300.0, 220.0), false);
    actor.select_pointer_move(Vec2::new(360.0, 270.0), false);
    actor.queue_presence_screen(Some(Vec2::new(360.0, 270.0)));
    let res_pose = &take_presence(&mut actor).ephemeral.unwrap().poses[0];
    assert_eq!(res_pose.node_id, card_id);
    assert!((res_pose.bounds.width - 260.0).abs() < 1.0);
    assert!((res_pose.bounds.height - 170.0).abs() < 1.0);
}

#[test]
fn pose_extraction_covers_rotate_and_connector_end() {
    let (mut server, mut actor, mut viewer) = setup_pair("extract-rotate-conn");
    let (card_id, _, conn_id) = seed_card_ink_connector(&mut server, &mut actor, &mut viewer);

    // 1. Rotating the card via NE outer-corner rotate zone (card at 100..300 x 100..220)
    actor.set_tool_mode(ToolMode::Select);
    actor.selection.clear();
    actor.selection.insert(card_id);
    actor.select_pointer_down(Vec2::new(315.0, 85.0), false);
    actor.select_pointer_move(Vec2::new(340.0, 220.0), false);
    actor.queue_presence_screen(Some(Vec2::new(340.0, 220.0)));
    let rot_pose = &take_presence(&mut actor).ephemeral.unwrap().poses[0];
    assert!(rot_pose.rotation_rad.abs() > 0.2);
    actor.handle_input(&InputEvent::PointerCancel);
    let _ = actor.drain_sync_outbox();

    // 2. DraggingConnectorEnd (free end at 400, 160)
    actor.selection.clear();
    actor.selection.insert(conn_id.clone());
    actor.select_pointer_down(Vec2::new(400.0, 160.0), false);
    actor.select_pointer_move(Vec2::new(470.0, 210.0), false);
    actor.queue_presence_screen(Some(Vec2::new(470.0, 210.0)));
    let end_pose = &take_presence(&mut actor).ephemeral.unwrap().poses[0];
    assert_eq!(end_pose.node_id, conn_id);
    assert!(matches!(
        end_pose.connector_endpoints,
        Some((_, ConnectorEndpoint::Free { pos })) if (pos.x - 470.0).abs() < 1.0
    ));
}

#[test]
fn pose_extraction_covers_creation_drafts_and_whole_stroke_erasing() {
    let (mut server, mut actor, mut viewer) = setup_pair("extract-drafts");
    let (_, ink_id, _) = seed_card_ink_connector(&mut server, &mut actor, &mut viewer);

    for (mode, expected) in [
        (ToolMode::Card, DraftRectKind::Card),
        (ToolMode::Text, DraftRectKind::Text),
        (ToolMode::Section, DraftRectKind::Section),
    ] {
        actor.set_tool_mode(mode);
        actor.select_pointer_down(Vec2::new(50.0, 50.0), false);
        actor.select_pointer_move(Vec2::new(210.0, 170.0), false);
        actor.queue_presence_screen(Some(Vec2::new(210.0, 170.0)));
        let p = take_presence(&mut actor);
        assert!(matches!(
            p.ephemeral.as_ref().and_then(|e| e.draft.as_ref()),
            Some(EphemeralDraft::RectPreview { rect_kind, .. }) if *rect_kind == expected
        ));
        let _ = viewer.receive_sync_msg(SyncServerMsg::PeerPresence { peers: vec![p] });
        assert!(viewer.prepare_frame(Vec2::new(800.0, 600.0)).rect_count() >= 1);
        actor.handle_input(&InputEvent::PointerCancel);
        let _ = actor.drain_sync_outbox();
    }

    actor.set_tool_mode(ToolMode::Connector);
    actor.select_pointer_down(Vec2::new(10.0, 10.0), false);
    actor.select_pointer_move(Vec2::new(90.0, 90.0), false);
    actor.queue_presence_screen(Some(Vec2::new(90.0, 90.0)));
    let conn_draft = take_presence(&mut actor);
    assert!(matches!(
        conn_draft.ephemeral.as_ref().and_then(|e| e.draft.as_ref()),
        Some(EphemeralDraft::ConnectorPreview { .. })
    ));
    actor.handle_input(&InputEvent::PointerCancel);
    let _ = actor.drain_sync_outbox();

    actor.prefs.eraser_mode = EraserMode::WholeStroke;
    actor.set_tool_mode(ToolMode::Eraser);
    actor.handle_input(&InputEvent::PointerDown(sample(440.0, 120.0, 100)));
    actor.queue_presence_screen(Some(Vec2::new(440.0, 120.0)));
    let erase_p = take_presence(&mut actor);
    assert_eq!(erase_p.ephemeral.as_ref().unwrap().dimmed, vec![ink_id]);
    let _ = viewer.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![erase_p],
    });
    let frame = viewer.prepare_frame(Vec2::new(800.0, 600.0));
    let has_dimmed_batch = frame
        .draw_ops
        .chunks_exact(DRAW_OP_FLOATS)
        .any(|b| (b[0] - DRAW_OP_INK).abs() < 0.5 && b[3] < 0.35);
    assert!(has_dimmed_batch, "remote whole-stroke erase should dim ink");
}

#[test]
fn pose_spring_converges_monotonically_without_overshoot_and_is_framerate_independent() {
    let make_viewer = || {
        let mut engine = CanvasEngine::with_client(
            BoardId("spring-pose".to_owned()),
            ClientId("viewer".to_owned()),
            "Viewer".to_owned(),
            false,
        );
        let id = engine
            .create_card(Rect::new(100.0, 100.0, 200.0, 120.0), "Hi")
            .unwrap();
        // Register peer first so subsequent drag springs from durable resting position (100 -> 300).
        let _ = engine.receive_sync_msg(SyncServerMsg::PeerPresence {
            peers: vec![PeerPresence {
                client_id: ClientId("p1".to_owned()),
                display_name: "P1".to_owned(),
                is_agent: false,
                client_kind: canvas_schema::ClientKind::Web,
                cursor: Some(Vec2::new(150.0, 150.0)),
                tool: "select".to_owned(),
                hue: 180.0,
                wet_ink: None,
                ephemeral: None,
            }],
        });
        let drag = PeerPresence {
            client_id: ClientId("p1".to_owned()),
            display_name: "P1".to_owned(),
            is_agent: false,
            client_kind: canvas_schema::ClientKind::Web,
            cursor: Some(Vec2::new(350.0, 150.0)),
            tool: "select".to_owned(),
            hue: 180.0,
            wet_ink: None,
            ephemeral: Some(EphemeralScene {
                gesture_id: 1,
                poses: vec![LiveNodePose {
                    node_id: id,
                    bounds: Rect::new(300.0, 100.0, 200.0, 120.0),
                    rotation_rad: 0.0,
                    ink_transform: None,
                    connector_endpoints: None,
                }],
                draft: None,
                dimmed: Vec::new(),
            }),
        };
        let _ = engine.receive_sync_msg(SyncServerMsg::PeerPresence { peers: vec![drag] });
        engine
    };

    let mut v60 = make_viewer();
    let mut v120 = make_viewer();
    let vp = Vec2::new(1000.0, 800.0);

    let mut prev_x = 100.0;
    for _ in 0..12 {
        let step = v120.step_presence(1.0 / 120.0);
        assert!(step.scene_moved);
        let x = v120.visible_rendered_cards(vp)[0].screen_x;
        assert!(x >= prev_x - 1e-9, "pose moved backwards: {x} < {prev_x}");
        assert!(x <= 300.0 + 1e-6, "pose overshot target: {x}");
        prev_x = x;
    }
    for _ in 0..6 {
        let _ = v60.step_presence(1.0 / 60.0);
    }
    let x60 = v60.visible_rendered_cards(vp)[0].screen_x;
    let x120 = v120.visible_rendered_cards(vp)[0].screen_x;
    assert!(
        (x60 - x120).abs() < 1e-6,
        "60Hz ({x60}) and 120Hz ({x120}) must match analytically"
    );

    for _ in 0..80 {
        let _ = v120.step_presence(1.0 / 120.0);
    }
    let settled_x = v120.visible_rendered_cards(vp)[0].screen_x;
    assert!((settled_x - 300.0).abs() < 0.15);
    assert!(!v120.step_presence(1.0 / 120.0).scene_moved);
}

#[test]
fn local_authority_wins_over_remote_ephemeral_pose_on_same_node() {
    let (mut server, mut actor, mut viewer) = setup_pair("local-auth");
    let card_a = actor
        .create_card(Rect::new(50.0, 50.0, 160.0, 100.0), "A")
        .unwrap();
    let card_b = actor
        .create_card(Rect::new(300.0, 50.0, 160.0, 100.0), "B")
        .unwrap();
    let _ = sync_all_commits(&mut server, &mut actor, &mut viewer);

    // Local viewer drags card_a to the left (+0, +100).
    viewer.set_tool_mode(ToolMode::Select);
    viewer.select_pointer_down(Vec2::new(100.0, 80.0), false);
    viewer.select_pointer_move(Vec2::new(100.0, 180.0), false);

    // Remote actor concurrently sends ephemeral poses for BOTH card_a and card_b.
    let remote = PeerPresence {
        client_id: ClientId("actor".to_owned()),
        display_name: "Actor".to_owned(),
        is_agent: false,
        client_kind: canvas_schema::ClientKind::Web,
        cursor: Some(Vec2::new(500.0, 50.0)),
        tool: "select".to_owned(),
        hue: 120.0,
        wet_ink: None,
        ephemeral: Some(EphemeralScene {
            gesture_id: 1,
            poses: vec![
                LiveNodePose {
                    node_id: card_a.clone(),
                    bounds: Rect::new(500.0, 50.0, 160.0, 100.0),
                    rotation_rad: 0.0,
                    ink_transform: None,
                    connector_endpoints: None,
                },
                LiveNodePose {
                    node_id: card_b.clone(),
                    bounds: Rect::new(520.0, 220.0, 160.0, 100.0),
                    rotation_rad: 0.0,
                    ink_transform: None,
                    connector_endpoints: None,
                },
            ],
            draft: None,
            dimmed: Vec::new(),
        }),
    };
    let _ = viewer.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![remote],
    });
    for _ in 0..40 {
        let _ = viewer.step_presence(1.0 / 60.0);
    }

    let cards = viewer.visible_rendered_cards(Vec2::new(1200.0, 900.0));
    let view_a = cards.iter().find(|c| c.node_id == card_a.0).unwrap();
    let view_b = cards.iter().find(|c| c.node_id == card_b.0).unwrap();
    // card_a keeps local drag coordinates (50, 150), ignoring remote's (500, 50).
    assert!((view_a.screen_x - 50.0).abs() < 1e-6);
    assert!((view_a.screen_y - 150.0).abs() < 1e-6);
    // card_b (not locally touched) smoothly tracks remote's (520, 220).
    assert!((view_b.screen_x - 520.0).abs() < 0.2);
    assert!((view_b.screen_y - 220.0).abs() < 0.2);
}

#[test]
fn attached_elbow_connector_reroutes_live_during_remote_card_drag() {
    let (mut server, mut actor, mut viewer) = setup_pair("live-connector");
    let card_id = actor
        .create_card(Rect::new(100.0, 100.0, 160.0, 100.0), "Source")
        .unwrap();
    let conn_id = NodeId("conn-live".to_owned());
    actor
        .dispatch(&Command::CreateNode {
            node: Node {
                id: conn_id.clone(),
                parent: None,
                bounds: Rect::new(260.0, 150.0, 240.0, 10.0),
                rotation_rad: 0.0,
                z_order: "z0001".to_owned(),
                kind: NodeKind::Connector {
                    start: ConnectorEndpoint::Bound {
                        node_id: card_id.clone(),
                        anchor: Vec2::new(1.0, 0.5),
                    },
                    end: ConnectorEndpoint::Free {
                        pos: Vec2::new(500.0, 150.0),
                    },
                    color: Oklch::new(0.5, 0.1, 240.0, 1.0),
                    width: 2.5,
                    start_cap: ConnectorCap::None,
                    end_cap: ConnectorCap::Arrow,
                    label: None,
                },
                extra: BTreeMap::new(),
            },
            agent_turn: None,
        })
        .unwrap();
    let _ = sync_all_commits(&mut server, &mut actor, &mut viewer);

    // Actor drags the card down by +180px (without committing).
    actor.set_tool_mode(ToolMode::Select);
    actor.select_pointer_down(Vec2::new(150.0, 150.0), false);
    actor.select_pointer_move(Vec2::new(150.0, 330.0), false);
    actor.queue_presence_screen(Some(Vec2::new(150.0, 330.0)));
    let presence = take_presence(&mut actor);
    assert_eq!(presence.ephemeral.as_ref().unwrap().poses.len(), 1);

    let _ = viewer.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![presence],
    });
    for _ in 0..40 {
        let _ = viewer.step_presence(1.0 / 60.0);
    }

    // Durable doc on viewer is untouched, yet live routed connector starts at new card East anchor (260, 330).
    assert!((viewer.doc().nodes.get(&card_id).unwrap().bounds.y - 100.0).abs() < 1e-9);
    let conn_node = viewer.doc().nodes.get(&conn_id).unwrap();
    let route =
        route_connector_in_scene(&viewer.effective_scene(), &viewer.sync.text, conn_node).unwrap();
    assert!((route.start_pos.x - 260.0).abs() < 0.25);
    assert!((route.start_pos.y - 330.0).abs() < 0.25);
    assert!((route.end_pos.x - 500.0).abs() < 0.25);
    assert!((route.end_pos.y - 150.0).abs() < 0.25);
}

#[test]
fn commit_handoff_avoids_snapback_and_ink_double_jump_even_with_stale_presence() {
    let (mut server, mut actor, mut viewer) = setup_pair("handoff");
    actor.set_tool_mode(ToolMode::Ink);
    actor.handle_input(&InputEvent::PointerDown(sample(100.0, 100.0, 10)));
    actor.handle_input(&InputEvent::PointerMove(vec![sample(160.0, 100.0, 20)]));
    actor.handle_input(&InputEvent::PointerUp(sample(160.0, 100.0, 30)));
    let ink_id = actor.doc().nodes.keys().next().unwrap().clone();
    let _ = sync_all_commits(&mut server, &mut actor, &mut viewer);

    // Drag ink stroke right by +200px.
    actor.set_tool_mode(ToolMode::Select);
    actor.select_pointer_down(Vec2::new(130.0, 100.0), false);
    actor.select_pointer_move(Vec2::new(330.0, 100.0), false);
    actor.queue_presence_screen(Some(Vec2::new(330.0, 100.0)));
    let in_flight = take_presence(&mut actor);

    let _ = viewer.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![in_flight.clone()],
    });
    for _ in 0..40 {
        let _ = viewer.step_presence(1.0 / 60.0);
    }
    let pre_commit_x = {
        let f = viewer.prepare_frame(Vec2::new(1000.0, 600.0));
        assert!(f.ink_segment_count() > 0);
        f64::from(f.ink_floats[0])
    };
    assert!((pre_commit_x - 300.0).abs() < 1.0);

    // Drop commits atomically in 1 undo step.
    actor.select_pointer_up(Vec2::new(330.0, 100.0));
    let _ = sync_all_commits(&mut server, &mut actor, &mut viewer);

    // Even if a stale PeerPresence carrying the committed gesture_id arrives after Committed,
    // it must be suppressed so the ink stroke never double-jumps to x=500!
    let _ = viewer.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![in_flight],
    });
    let _ = viewer.step_presence(1.0 / 60.0);
    let post_commit_x = {
        let f = viewer.prepare_frame(Vec2::new(1000.0, 600.0));
        assert!(f.ink_floats.len() >= INK_FLOATS_PER_SEGMENT);
        f64::from(f.ink_floats[0])
    };
    assert!(
        (post_commit_x - 300.0).abs() < 1.0,
        "ink double-jumped or snapped back: x={post_commit_x}"
    );
    assert!((viewer.doc().nodes.get(&ink_id).unwrap().bounds.x - 296.0).abs() < 2.0);
    assert!(actor.undo());
    assert!((actor.doc().nodes.get(&ink_id).unwrap().bounds.x - 96.0).abs() < 2.0);
}

#[test]
fn pointer_cancel_and_peer_disconnect_clean_overlays_without_mutating_doc() {
    let (mut server, mut actor, mut viewer) = setup_pair("cancel-disconnect");
    let card_id = actor
        .create_card(Rect::new(80.0, 80.0, 160.0, 100.0), "Doc")
        .unwrap();
    let _ = sync_all_commits(&mut server, &mut actor, &mut viewer);
    let initial_hash = viewer.doc().canonical_hash();

    actor.set_tool_mode(ToolMode::Select);
    actor.select_pointer_down(Vec2::new(120.0, 120.0), false);
    actor.select_pointer_move(Vec2::new(320.0, 260.0), false);
    actor.queue_presence_screen(Some(Vec2::new(320.0, 260.0)));
    let moving = take_presence(&mut actor);

    let _ = viewer.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![moving.clone()],
    });
    for _ in 0..40 {
        let _ = viewer.step_presence(1.0 / 60.0);
    }
    let vp = Vec2::new(1000.0, 800.0);
    assert!((viewer.visible_rendered_cards(vp)[0].screen_x - 280.0).abs() < 0.5);

    // 1. PointerCancel emits clearing presence and restores viewer card cleanly.
    actor.handle_input(&InputEvent::PointerCancel);
    let cleared = take_presence(&mut actor);
    assert!(cleared.ephemeral.is_none());
    let _ = viewer.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![cleared],
    });
    assert!((viewer.visible_rendered_cards(vp)[0].screen_x - 80.0).abs() < 1e-6);
    assert_eq!(viewer.doc().canonical_hash(), initial_hash);

    // 2. Peer disconnect (empty peer list) clears active ephemeral overlay with zero doc mutation.
    let _ = viewer.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![moving],
    });
    for _ in 0..40 {
        let _ = viewer.step_presence(1.0 / 60.0);
    }
    assert!((viewer.visible_rendered_cards(vp)[0].screen_x - 280.0).abs() < 0.5);
    let _ = viewer.receive_sync_msg(SyncServerMsg::PeerPresence { peers: Vec::new() });
    assert!((viewer.visible_rendered_cards(vp)[0].screen_x - 80.0).abs() < 1e-6);
    assert_eq!(viewer.doc().canonical_hash(), initial_hash);
    assert!(viewer.doc().nodes.contains_key(&card_id));
}

#[test]
fn legacy_presence_json_without_ephemeral_field_still_renders_wet_ink() {
    let raw = r#"{"type":"peer_presence","peers":[{"client_id":"old-ipad","display_name":"iPad","is_agent":false,"cursor":{"x":40.0,"y":40.0},"tool":"ink","hue":210.0,"wet_ink":{"origin":{"x":10.0,"y":10.0},"created_at_ms":99,"color":{"l":0.5,"c":0.1,"h":240.0,"a":1.0},"base_width":4.0,"points":[{"dx":0.0,"dy":0.0,"dt_ms":0,"pressure":0.5,"tilt_x":0.0,"tilt_y":0.0},{"dx":30.0,"dy":20.0,"dt_ms":10,"pressure":0.5,"tilt_x":0.0,"tilt_y":0.0}]}}]}"#;
    let msg: SyncServerMsg = serde_json::from_str(raw).unwrap();
    let mut viewer = CanvasEngine::new(BoardId("legacy-compat".to_owned()));
    assert!(viewer.receive_sync_msg(msg));
    for _ in 0..30 {
        let _ = viewer.step_presence(1.0 / 60.0);
    }
    assert!(
        viewer
            .prepare_frame(Vec2::new(800.0, 600.0))
            .ink_segment_count()
            >= 1
    );
}

fn start_peer_card_drag(
    actor: &mut CanvasEngine,
    viewer: &mut CanvasEngine,
    card_id: &NodeId,
    target_screen: Vec2,
) {
    actor.queue_presence_screen(Some(Vec2::new(150.0, 150.0)));
    let init_presence = take_presence(actor);
    let _ = viewer.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![init_presence],
    });
    actor.set_tool_mode(ToolMode::Select);
    actor.selection.clear();
    actor.selection.insert(card_id.clone());
    actor.select_pointer_down(Vec2::new(150.0, 150.0), false);
    actor.select_pointer_move(target_screen, false);
    actor.queue_presence_screen(Some(target_screen));
    let drag_presence = take_presence(actor);
    assert_eq!(drag_presence.ephemeral.as_ref().unwrap().poses.len(), 1);
    assert!(viewer.receive_sync_msg(SyncServerMsg::PeerPresence {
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
    let (mut server, mut actor, mut viewer) = setup_pair("edit-tracks-peer-drag");
    let card_id = actor
        .create_card(Rect::new(100.0, 100.0, 200.0, 120.0), "Hello")
        .unwrap();
    let _ = sync_all_commits(&mut server, &mut actor, &mut viewer);

    let initial = viewer.begin_editing_node(&card_id).unwrap();
    assert!((initial.screen_x - 100.0).abs() < 1e-6);
    assert_eq!(initial.caret_utf16, 5);

    start_peer_card_drag(&mut actor, &mut viewer, &card_id, Vec2::new(370.0, 290.0));
    assert_edit_tracks_drag_monotonically(&mut viewer, 5);

    let settled = viewer.active_edit_session().unwrap();
    let card_view = viewer.visible_rendered_cards(Vec2::new(1200.0, 900.0));
    assert!((settled.screen_x - 320.0).abs() < 0.25);
    assert!((settled.screen_y - 240.0).abs() < 0.25);
    assert!((settled.screen_x - card_view[0].screen_x).abs() < 1e-6);

    actor.select_pointer_up(Vec2::new(370.0, 290.0));
    let _ = sync_all_commits(&mut server, &mut actor, &mut viewer);
    let after_commit = viewer.active_edit_session().unwrap();
    assert!((after_commit.screen_x - 320.0).abs() < 0.25);
    assert!((after_commit.screen_y - 240.0).abs() < 0.25);
    assert_eq!(after_commit.caret_utf16, 5);
}

#[test]
fn active_edit_session_tracks_concurrent_typing_and_remote_rotation() {
    let (mut server, mut actor, mut viewer) = setup_pair("edit-typing-and-rot");
    let card_id = actor
        .create_card(Rect::new(100.0, 100.0, 200.0, 120.0), "Hello")
        .unwrap();
    let _ = sync_all_commits(&mut server, &mut actor, &mut viewer);

    let initial = viewer.begin_editing_node(&card_id).unwrap();
    start_peer_card_drag(&mut actor, &mut viewer, &card_id, Vec2::new(370.0, 290.0));
    for _ in 0..45 {
        let _ = viewer.step_presence(1.0 / 60.0);
    }

    // Concurrent local typing while peer drags keeps live pose, grows height, and never snaps back on drop.
    let extra = "\n\nLine 2\n\nLine 3\n\nLine 4\n\nLine 5\n\nLine 6";
    let next_caret = 5 + extra.encode_utf16().count();
    assert!(viewer.apply_text_splice(
        &card_id,
        &canvas_sync::Utf16Splice {
            utf16_start: 5,
            utf16_delete_len: 0,
            insert_text: extra.to_owned(),
        },
        next_caret,
    ));
    let while_typing = viewer.active_edit_session().unwrap();
    assert!((while_typing.screen_x - 320.0).abs() < 0.25);
    assert!(while_typing.screen_height > initial.screen_height);

    actor.select_pointer_up(Vec2::new(370.0, 290.0));
    let _ = sync_all_commits(&mut server, &mut actor, &mut viewer);
    let after_drop = viewer.active_edit_session().unwrap();
    assert!((after_drop.screen_x - 320.0).abs() < 0.25);
    assert_eq!(after_drop.caret_utf16, next_caret);

    // Remote rotation updates `rotation_rad` and switches to upright lens live.
    let rot_presence = PeerPresence {
        client_id: ClientId("actor".to_owned()),
        display_name: "Actor".to_owned(),
        is_agent: false,
        client_kind: canvas_schema::ClientKind::Web,
        cursor: Some(Vec2::new(500.0, 240.0)),
        tool: "select".to_owned(),
        hue: 210.0,
        wet_ink: None,
        ephemeral: Some(EphemeralScene {
            gesture_id: 99,
            poses: vec![LiveNodePose {
                node_id: card_id,
                bounds: Rect::new(320.0, 240.0, 200.0, 120.0),
                rotation_rad: 0.4,
                ink_transform: None,
                connector_endpoints: None,
            }],
            draft: None,
            dimmed: Vec::new(),
        }),
    };
    let _ = viewer.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![rot_presence],
    });
    for _ in 0..45 {
        let _ = viewer.step_presence(1.0 / 60.0);
    }
    let rotated = viewer.active_edit_session().unwrap();
    assert!((rotated.rotation_rad - 0.4).abs() < 0.02);
    assert!(rotated.use_upright_lens);
}
