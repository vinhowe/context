mod common;

use canvas_engine::{CanvasEngine, RECT_FLOATS_PER_INSTANCE};
use canvas_math::{Rect, Vec2};
use canvas_schema::{
    BoardId, ClientId, ClientKind, MAX_PRESENCE_SELECTED_IDS, NodeId, PeerPresence, SyncServerMsg,
};
use common::{TestBoard, VP, take_presence, unpack_rects};

fn make_peer(
    id: &str,
    name: &str,
    hue: f32,
    selected: Vec<NodeId>,
    focused: Option<NodeId>,
) -> PeerPresence {
    let mut peer = PeerPresence::resting(
        ClientId(id.to_owned()),
        name.to_owned(),
        ClientKind::Web,
        hue,
    );
    peer.selected = selected;
    peer.focused = focused;
    peer
}

fn approx(a: f32, b: f32) -> bool {
    (a - b).abs() < 0.01
}

#[test]
fn selection_and_focus_changes_emit_presence_preserving_cursor_and_capping_ids() {
    let mut board = TestBoard::from_engine(CanvasEngine::with_client(
        BoardId("sel-emit".to_owned()),
        ClientId("local-1".to_owned()),
        "Vin".to_owned(),
        false,
    ));
    board.sync_connected();
    let _ = board.drain_sync_outbox();

    let card_a = board.add_card(Rect::new(40.0, 40.0, 200.0, 120.0), "Card A");
    let widget_b = board.add_widget(
        Rect::new(320.0, 40.0, 240.0, 180.0),
        "app.frame",
        r#"{"url":"http://localhost:5175"}"#,
    );
    let _ = board.drain_sync_outbox();

    board.queue_presence_screen(Some(Vec2::new(400.0, 120.0)));
    let _ = board.drain_sync_outbox();

    assert!(board.begin_widget_interaction(&widget_b).is_some());
    let presence = take_presence(&mut board);
    assert_eq!(presence.cursor, Some(Vec2::new(400.0, 120.0)));
    assert_eq!(presence.selected, vec![widget_b.clone()]);
    assert_eq!(presence.focused, Some(widget_b.clone()));
    assert!(board.drain_sync_outbox().is_empty());

    board.end_widget_interaction();
    let exit_presence = take_presence(&mut board);
    assert_eq!(exit_presence.selected, vec![widget_b]);
    assert_eq!(exit_presence.focused, None);

    for i in 0..80 {
        let _ = board.selection.insert(NodeId(format!("bulk-{i:03}")));
    }
    let _ = board.selection.insert(card_a);
    assert_eq!(
        take_presence(&mut board).selected.len(),
        MAX_PRESENCE_SELECTED_IDS
    );
}

#[test]
fn pack_peer_selections_renders_single_multi_and_concentric_overlapping_outlines() {
    let mut board = TestBoard::new("peer-outlines");
    let card_a = board.add_card(Rect::new(100.0, 100.0, 200.0, 120.0), "Alpha");
    let card_b = board.add_card(Rect::new(420.0, 160.0, 220.0, 140.0), "Beta");
    let baseline_rects = board.prepare_frame(VP).rect_count();

    assert!(board.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![
            make_peer(
                "peer-a",
                "Alice",
                210.0,
                vec![card_a.clone()],
                Some(card_a.clone()),
            ),
            make_peer("peer-b", "Bob", 35.0, vec![card_a.clone()], None),
            make_peer("peer-c", "Carol", 145.0, vec![card_a.clone(), card_b], None),
        ],
    }));

    let screen_peers = board.remote_peers_screen();
    assert_eq!(screen_peers.len(), 3);
    assert_eq!(
        screen_peers[0].focused_node_id.as_deref(),
        Some(card_a.0.as_str())
    );
    assert_eq!(screen_peers[2].selected_ids.len(), 2);

    let frame = board.prepare_frame(VP);
    assert_eq!(frame.rect_count(), baseline_rects + 8);
    let added = unpack_rects(&frame.rect_floats[baseline_rects * RECT_FLOATS_PER_INSTANCE..]);
    assert_eq!(added.len(), 8);
    let (alice, alice_pill, bob, bob_pill, carol_group) =
        (added[0], added[1], added[2], added[3], added[6]);
    assert!(
        approx(alice.origin_rel_x, 100.0)
            && approx(alice.width, 200.0)
            && approx(alice.stroke_width, 2.0)
    );
    assert!(
        approx(bob.origin_rel_x, 97.5) && approx(bob.width, 205.0) && approx(bob.stroke_width, 1.5)
    );
    assert!(bob_pill.origin_rel_x > alice_pill.origin_rel_x + alice_pill.width);
    assert!(
        approx(carol_group.origin_rel_x, 100.0)
            && approx(carol_group.width, 540.0)
            && approx(carol_group.stroke_width, 1.5)
    );
}
