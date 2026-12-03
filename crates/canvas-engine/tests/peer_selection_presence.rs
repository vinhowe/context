use canvas_engine::{CanvasEngine, RECT_FLOATS_PER_INSTANCE, WidgetCreateSpec};
use canvas_math::{Rect, Vec2};
use canvas_schema::{
    BoardId, ClientId, ClientKind, MAX_PRESENCE_SELECTED_IDS, NodeId, PeerPresence, SyncClientMsg,
    SyncServerMsg,
};

fn make_peer(
    id: &str,
    name: &str,
    hue: f32,
    selected: Vec<NodeId>,
    focused: Option<NodeId>,
) -> PeerPresence {
    PeerPresence {
        client_id: ClientId(id.to_owned()),
        display_name: name.to_owned(),
        is_agent: false,
        client_kind: ClientKind::Web,
        cursor: None,
        tool: "select".to_owned(),
        hue,
        wet_ink: None,
        ephemeral: None,
        selected,
        focused,
    }
}

#[derive(Debug, Clone, Copy)]
struct RectSample {
    x: f32,
    w: f32,
    stroke: f32,
}

fn unpack_rect_samples(floats: &[f32]) -> Vec<RectSample> {
    floats
        .chunks_exact(RECT_FLOATS_PER_INSTANCE)
        .filter_map(|c| {
            Some(RectSample {
                x: *c.first()?,
                w: *c.get(2)?,
                stroke: *c.get(10)?,
            })
        })
        .collect()
}

fn approx(a: f32, b: f32) -> bool {
    (a - b).abs() < 0.01
}

#[test]
fn selection_and_focus_changes_emit_presence_preserving_cursor_and_capping_ids() {
    let mut engine = CanvasEngine::with_client(
        BoardId("sel-emit".to_owned()),
        ClientId("local-1".to_owned()),
        "Vin".to_owned(),
        false,
    );
    engine.sync_connected();
    let _ = engine.drain_sync_outbox();

    let card_a = engine
        .create_card(Rect::new(40.0, 40.0, 200.0, 120.0), "Card A")
        .unwrap();
    let widget_b = engine
        .create_widget(
            Rect::new(320.0, 40.0, 240.0, 180.0),
            WidgetCreateSpec {
                bundle_id: "app.frame".to_owned(),
                title: Some("Live App".to_owned()),
                html: None,
                state_json: r#"{"url":"http://localhost:5175"}"#.to_owned(),
                summary: None,
            },
        )
        .unwrap();
    let _ = engine.drain_sync_outbox();

    engine.queue_presence_screen(Some(Vec2::new(400.0, 120.0)));
    let _ = engine.drain_sync_outbox();

    assert!(engine.begin_widget_interaction(&widget_b).is_some());
    let presence = engine
        .drain_sync_outbox()
        .into_iter()
        .rev()
        .find_map(|m| match m {
            SyncClientMsg::Presence {
                cursor,
                selected,
                focused,
                ..
            } => Some((cursor, selected, focused)),
            _ => None,
        })
        .expect("focus change must queue presence");
    assert_eq!(presence.0, Some(Vec2::new(400.0, 120.0)));
    assert_eq!(presence.1, vec![widget_b.clone()]);
    assert_eq!(presence.2, Some(widget_b.clone()));
    assert!(engine.drain_sync_outbox().is_empty());

    engine.end_widget_interaction();
    let exit_presence = engine
        .drain_sync_outbox()
        .into_iter()
        .find_map(|m| match m {
            SyncClientMsg::Presence {
                selected, focused, ..
            } => Some((selected, focused)),
            _ => None,
        })
        .expect("ending widget interaction must queue updated focus");
    assert_eq!(exit_presence.0, vec![widget_b]);
    assert_eq!(exit_presence.1, None);

    for i in 0..80 {
        let _ = engine.selection.insert(NodeId(format!("bulk-{i:03}")));
    }
    let _ = engine.selection.insert(card_a);
    let bulk_selected = engine
        .drain_sync_outbox()
        .into_iter()
        .find_map(|m| match m {
            SyncClientMsg::Presence { selected, .. } => Some(selected),
            _ => None,
        })
        .expect("bulk selection must emit presence");
    assert_eq!(bulk_selected.len(), MAX_PRESENCE_SELECTED_IDS);
}

#[test]
fn pack_peer_selections_renders_single_multi_and_concentric_overlapping_outlines() {
    let mut engine = CanvasEngine::new(BoardId("peer-outlines".to_owned()));
    let vp = Vec2::new(1280.0, 800.0);
    let card_a = engine
        .create_card(Rect::new(100.0, 100.0, 200.0, 120.0), "Alpha")
        .unwrap();
    let card_b = engine
        .create_card(Rect::new(420.0, 160.0, 220.0, 140.0), "Beta")
        .unwrap();
    let baseline_rects = engine.prepare_frame(vp).rect_count();

    assert!(engine.receive_sync_msg(SyncServerMsg::PeerPresence {
        peers: vec![
            make_peer(
                "peer-a",
                "Alice",
                210.0,
                vec![card_a.clone()],
                Some(card_a.clone()),
            ),
            make_peer("peer-b", "Bob", 35.0, vec![card_a.clone()], None),
            make_peer("peer-c", "Carol", 145.0, vec![card_a.clone(), card_b], None,),
        ],
    }));

    let screen_peers = engine.remote_peers_screen();
    assert_eq!(screen_peers.len(), 3);
    assert_eq!(
        screen_peers
            .first()
            .and_then(|p| p.focused_node_id.as_deref()),
        Some(card_a.0.as_str())
    );
    assert_eq!(screen_peers.get(2).map(|p| p.selected_ids.len()), Some(2));

    let frame = engine.prepare_frame(vp);
    assert_eq!(frame.rect_count(), baseline_rects + 8);
    let added = unpack_rect_samples(
        frame
            .rect_floats
            .get(baseline_rects * RECT_FLOATS_PER_INSTANCE..)
            .unwrap_or(&[]),
    );
    assert_peer_outline_geometry(&added);
}

fn assert_peer_outline_geometry(added: &[RectSample]) {
    let [alice, alice_pill, bob, bob_pill, _, _, carol_group, _] = *added else {
        assert_eq!(added.len(), 8);
        return;
    };

    assert!(approx(alice.x, 100.0) && approx(alice.w, 200.0) && approx(alice.stroke, 2.0));
    assert!(approx(bob.x, 97.5) && approx(bob.w, 205.0) && approx(bob.stroke, 1.5));
    assert!(bob_pill.x > alice_pill.x + alice_pill.w);
    assert!(
        approx(carol_group.x, 100.0)
            && approx(carol_group.w, 540.0)
            && approx(carol_group.stroke, 1.5)
    );
}
