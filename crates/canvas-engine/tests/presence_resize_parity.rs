#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    clippy::panic,
    reason = "integration tests assert directly with unwrap/expect/panic"
)]

use canvas_engine::{CanvasEngine, ToolMode};
use canvas_math::{Rect, Vec2};
use canvas_schema::{
    BlobHash, BoardId, CardChrome, ClientId, Command, MediaSource, Node, NodeId, NodeKind,
    PeerPresence, StylusSample, SyncClientMsg, SyncServerMsg, TextSizing,
};
use canvas_sync::{PushOutcome, SyncServerState, Utf16Splice};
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

fn sync_all_commits(server: &mut SyncServerState, a: &mut CanvasEngine, b: &mut CanvasEngine) {
    for msg in a.drain_sync_outbox() {
        match msg {
            SyncClientMsg::PushPatch { op_id, patch } => {
                if let PushOutcome::Broadcast(bcast) = server.handle_push(op_id, patch) {
                    let _ = a.receive_sync_msg(bcast.clone());
                    let _ = b.receive_sync_msg(bcast);
                }
            }
            SyncClientMsg::TextUpdate {
                update_b64,
                agent_turn,
            } => {
                if let Ok(Some(bcast)) =
                    server.handle_text_update(ClientId("actor".to_owned()), update_b64, agent_turn)
                {
                    let _ = a.receive_sync_msg(bcast.clone());
                    let _ = b.receive_sync_msg(bcast);
                }
            }
            _ => {}
        }
    }
}

fn take_presence(a: &mut CanvasEngine) -> PeerPresence {
    a.drain_sync_outbox()
        .into_iter()
        .rev()
        .find_map(|msg| match msg {
            SyncClientMsg::Presence {
                cursor,
                tool,
                ephemeral,
                selected,
                focused,
            } => Some(PeerPresence {
                client_id: ClientId("actor".to_owned()),
                display_name: "Actor".to_owned(),
                is_agent: false,
                client_kind: canvas_schema::ClientKind::Web,
                cursor,
                tool,
                hue: 210.0,
                ephemeral: ephemeral.map(|b| *b),
                selected,
                focused,
            }),
            _ => None,
        })
        .expect("expected Presence message in outbox")
}

#[test]
fn resizing_auto_width_loose_text_streams_width_and_wrap_over_presence() {
    let (mut server, mut actor, mut viewer) = setup_pair("resize-text");
    let vp = Vec2::new(1200.0, 800.0);
    let _ = actor.prepare_frame(vp);
    let _ = viewer.prepare_frame(vp);

    // 1. Create an AutoWidth loose text node and sync it to viewer.
    actor.set_tool_mode(ToolMode::Text);
    actor.pointer_down_unified(sample(100.0, 100.0, 10), 0, false);
    actor.pointer_up_unified(sample(100.0, 100.0, 20));
    let text_node_id = NodeId(actor.active_edit_session().unwrap().node_id);
    assert!(actor.apply_text_splice(
        &text_node_id,
        &Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: "Hello world from an auto width loose text box".to_owned(),
        },
        45,
    ));
    actor.end_editing();
    sync_all_commits(&mut server, &mut actor, &mut viewer);

    let initial_node = viewer.doc().nodes.get(&text_node_id).unwrap();
    let NodeKind::Card { style, .. } = initial_node.kind else {
        panic!("expected loose text card");
    };
    assert_eq!(style.chrome, CardChrome::Loose);
    assert_eq!(style.sizing, TextSizing::AutoWidth);

    let initial_insp = viewer.inspect_viewport();
    let initial_card = initial_insp
        .cards
        .iter()
        .find(|c| c.id == text_node_id.0)
        .unwrap();
    let initial_w = initial_card.width;
    let initial_h = initial_card.height;

    // 2. Actor selects and drags the East handle inward to narrow AutoWidth -> AutoHeight.
    actor.set_tool_mode(ToolMode::Select);
    let hit_pt = Vec2::new(
        initial_card.left + initial_w * 0.5,
        initial_card.top + initial_h * 0.5,
    );
    actor.select_pointer_down(hit_pt, false);
    actor.select_pointer_up(hit_pt);
    let east_handle = Vec2::new(
        initial_card.left + initial_w,
        initial_card.top + initial_h * 0.5,
    );
    let target_x = initial_card.left + 120.0;
    actor.select_pointer_down(east_handle, false);
    actor.select_pointer_move(Vec2::new(target_x, east_handle.y), false);
    actor.queue_presence_screen(Some(Vec2::new(target_x, east_handle.y)));

    let presence = take_presence(&mut actor);
    let pose = &presence.ephemeral.as_ref().unwrap().poses[0];
    assert_eq!(pose.text_sizing, Some(TextSizing::AutoHeight));
    let _ = viewer.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![presence],
    });
    for _ in 0..60 {
        let _ = viewer.step_presence(1.0 / 60.0);
    }

    let live_insp = viewer.inspect_viewport();
    let live_card = live_insp
        .cards
        .iter()
        .find(|c| c.id == text_node_id.0)
        .unwrap();
    assert!(
        (live_card.width - 120.0).abs() < 2.0,
        "remote AutoWidth text must reflect live AutoHeight width resize, got {}",
        live_card.width
    );
    assert!(
        live_card.height > initial_h,
        "narrowed AutoHeight text must wrap taller over presence ({} <= {})",
        live_card.height,
        initial_h
    );
}

#[test]
fn cropping_media_streams_live_crop_uvs_over_presence() {
    let (mut server, mut actor, mut viewer) = setup_pair("crop-media");
    let vp = Vec2::new(1200.0, 800.0);
    let _ = actor.prepare_frame(vp);
    let _ = viewer.prepare_frame(vp);

    let media_id = NodeId("media-live-crop".to_owned());
    let media_node = Node {
        id: media_id.clone(),
        parent: None,
        bounds: Rect::new(400.0, 100.0, 200.0, 200.0),
        rotation_rad: 0.0,
        z_order: "a00099".to_owned(),
        kind: NodeKind::media(
            MediaSource::Image {
                blob: BlobHash("a".repeat(64)),
                mime: "image/png".to_owned(),
            },
            false,
        ),
        extra: BTreeMap::new(),
    };
    actor
        .dispatch(&Command::CreateNode {
            node: media_node,
            agent_turn: None,
        })
        .unwrap();
    sync_all_commits(&mut server, &mut actor, &mut viewer);

    actor.set_tool_mode(ToolMode::Select);
    actor.select_pointer_down(Vec2::new(500.0, 200.0), false);
    actor.select_pointer_up(Vec2::new(500.0, 200.0));
    actor.set_media_cropping(true);
    // Drag West handle right by 50px -> crops left 25% of the image.
    actor.select_pointer_down(Vec2::new(400.0, 200.0), false);
    actor.select_pointer_move(Vec2::new(450.0, 200.0), false);
    actor.queue_presence_screen(Some(Vec2::new(450.0, 200.0)));

    let crop_presence = take_presence(&mut actor);
    let crop_pose = &crop_presence.ephemeral.as_ref().unwrap().poses[0];
    let emitted = crop_pose
        .media_crop
        .expect("crop resize must emit media_crop");
    assert!((emitted.x - 0.25).abs() < 1e-3 && (emitted.width - 0.75).abs() < 1e-3);

    let _ = viewer.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![crop_presence],
    });
    for _ in 0..60 {
        let _ = viewer.step_presence(1.0 / 60.0);
    }

    // Verify viewer's packed GPU image quad uses the live cropped UV [0.25..1.0].
    let frame = viewer.prepare_frame(vp);
    // ImageQuadInstance layout: [origin_rel_x, origin_rel_y, width, height, uv_min_x, uv_min_y, uv_max_x, uv_max_y, ...]
    assert!(frame.image_quad_floats.len() >= 8);
    let u0 = f64::from(frame.image_quad_floats[4]);
    let u1 = f64::from(frame.image_quad_floats[6]);
    assert!(
        (u0 - 0.25).abs() < 0.02 && (u1 - 1.0).abs() < 0.02,
        "viewer GPU image quad UVs must reflect live remote crop, got u0={u0}, u1={u1}"
    );
}
