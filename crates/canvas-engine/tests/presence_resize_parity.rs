#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    clippy::panic,
    reason = "integration tests assert directly with unwrap/expect/panic"
)]

mod common;

use canvas_engine::ToolMode;
use canvas_math::{Rect, Vec2};
use canvas_schema::{CardChrome, NodeId, NodeKind, SyncServerMsg, TextSizing};
use canvas_sync::Utf16Splice;
use common::{TestPair, sample, take_presence};

#[test]
fn resizing_auto_width_loose_text_streams_width_and_wrap_over_presence() {
    let mut pair = TestPair::new("resize-text");
    let vp = Vec2::new(1200.0, 800.0);
    let _ = pair.a.prepare_frame(vp);
    let _ = pair.b.prepare_frame(vp);

    // 1. Create an AutoWidth loose text node and sync it to viewer.
    pair.a.set_tool_mode(ToolMode::Text);
    pair.a
        .pointer_down_unified(sample(100.0, 100.0, 10), 0, false);
    pair.a.pointer_up_unified(sample(100.0, 100.0, 20));
    let text_node_id = NodeId(pair.a.active_edit_session().unwrap().node_id);
    assert!(pair.a.apply_text_splice(
        &text_node_id,
        &Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: "Hello world from an auto width loose text box".to_owned(),
        },
        45,
    ));
    pair.a.end_editing();
    let _ = pair.sync_a_to_b();

    let NodeKind::Card { style, .. } = pair.b.node(&text_node_id).kind else {
        panic!("expected loose text card");
    };
    assert_eq!(style.chrome, CardChrome::Loose);
    assert_eq!(style.sizing, TextSizing::AutoWidth);

    let initial_insp = pair.b.inspect_viewport();
    let initial_card = initial_insp
        .cards
        .iter()
        .find(|c| c.id == text_node_id.0)
        .unwrap();
    let (initial_w, initial_h) = (initial_card.width, initial_card.height);

    // 2. Actor selects and drags the East handle inward to narrow AutoWidth -> AutoHeight.
    pair.a.set_tool_mode(ToolMode::Select);
    let hit_pt = Vec2::new(
        initial_card.left + initial_w * 0.5,
        initial_card.top + initial_h * 0.5,
    );
    pair.a.select_pointer_down(hit_pt, false);
    pair.a.select_pointer_up(hit_pt);
    let east_handle = Vec2::new(
        initial_card.left + initial_w,
        initial_card.top + initial_h * 0.5,
    );
    let target_x = initial_card.left + 120.0;
    pair.a.select_pointer_down(east_handle, false);
    pair.a
        .select_pointer_move(Vec2::new(target_x, east_handle.y), false);
    pair.a
        .queue_presence_screen(Some(Vec2::new(target_x, east_handle.y)));

    let presence = take_presence(&mut pair.a);
    let pose = &presence.ephemeral.as_ref().unwrap().poses[0];
    assert_eq!(pose.text_sizing, Some(TextSizing::AutoHeight));
    let _ = pair.b.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![presence],
    });
    for _ in 0..60 {
        let _ = pair.b.step_presence(1.0 / 60.0);
    }

    let live_insp = pair.b.inspect_viewport();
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
    let mut pair = TestPair::new("crop-media");
    let vp = Vec2::new(1200.0, 800.0);
    let _ = pair.a.prepare_frame(vp);
    let _ = pair.b.prepare_frame(vp);

    let _ = pair.a.add_media(
        "media-live-crop",
        Rect::new(400.0, 100.0, 200.0, 200.0),
        "a00099",
        false,
    );
    let _ = pair.sync_a_to_b();

    pair.a.set_tool_mode(ToolMode::Select);
    pair.a.select_pointer_down(Vec2::new(500.0, 200.0), false);
    pair.a.select_pointer_up(Vec2::new(500.0, 200.0));
    pair.a.set_media_cropping(true);
    // Drag West handle right by 50px -> crops left 25% of the image.
    pair.a.select_pointer_down(Vec2::new(400.0, 200.0), false);
    pair.a.select_pointer_move(Vec2::new(450.0, 200.0), false);
    pair.a.queue_presence_screen(Some(Vec2::new(450.0, 200.0)));

    let crop_presence = take_presence(&mut pair.a);
    let crop_pose = &crop_presence.ephemeral.as_ref().unwrap().poses[0];
    let emitted = crop_pose
        .media_crop
        .expect("crop resize must emit media_crop");
    assert!((emitted.x - 0.25).abs() < 1e-3 && (emitted.width - 0.75).abs() < 1e-3);

    let _ = pair.b.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![crop_presence],
    });
    for _ in 0..60 {
        let _ = pair.b.step_presence(1.0 / 60.0);
    }

    // Verify viewer's packed GPU image quad uses the live cropped UV [0.25..1.0].
    let frame = pair.b.prepare_frame(vp);
    assert!(frame.image_quad_floats.len() >= 8);
    let (u0, u1) = (
        f64::from(frame.image_quad_floats[4]),
        f64::from(frame.image_quad_floats[6]),
    );
    assert!(
        (u0 - 0.25).abs() < 0.02 && (u1 - 1.0).abs() < 0.02,
        "viewer GPU image quad UVs must reflect live remote crop, got u0={u0}, u1={u1}"
    );
}
