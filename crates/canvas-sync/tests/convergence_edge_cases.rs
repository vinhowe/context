use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    AgentTurnId, AtomicPatch, BoardId, CardStyle, ClientId, ConnectorCap, ConnectorEndpoint, Node,
    NodeId, NodeKind, NodeOp, OpId, SyncClientMsg,
};
use canvas_sync::{
    BoardDoc, LoroTextCrdt, PushOutcome, SyncClient, SyncServerState, TextCrdt, UndoStack,
    Utf16Splice, decode_snapshot_bin, encode_snapshot_bin,
};
use std::collections::BTreeMap;

fn make_card(id: &str, parent: Option<&str>, x: f64, y: f64) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: parent.map(|p| NodeId(p.to_owned())),
        bounds: Rect::new(x, y, 180.0, 96.0),
        rotation_rad: 0.0,
        z_order: format!("a-{id}"),
        kind: NodeKind::Card {
            text_key: id.to_owned(),
            fill: Oklch::new(0.95, 0.01, 240.0, 1.0),
            style: CardStyle::default(),
        },
        extra: BTreeMap::new(),
    }
}

fn make_group(id: &str, parent: Option<&str>) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: parent.map(|p| NodeId(p.to_owned())),
        bounds: Rect::new(0.0, 0.0, 320.0, 220.0),
        rotation_rad: 0.0,
        z_order: format!("g-{id}"),
        kind: NodeKind::Group,
        extra: BTreeMap::new(),
    }
}

fn make_section(id: &str) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds: Rect::new(0.0, 0.0, 500.0, 400.0),
        rotation_rad: 0.0,
        z_order: format!("s-{id}"),
        kind: NodeKind::Section {
            title: id.to_owned(),
            fill: Oklch::new(0.92, 0.02, 250.0, 0.25),
        },
        extra: BTreeMap::new(),
    }
}

fn make_bound_connector(id: &str, from: &NodeId, to: &NodeId) -> Node {
    Node {
        id: NodeId(id.to_owned()),
        parent: None,
        bounds: Rect::new(10.0, 10.0, 210.0, 40.0),
        rotation_rad: 0.0,
        z_order: format!("z-{id}"),
        kind: NodeKind::Connector {
            start: ConnectorEndpoint::bound_fixed(from.clone(), Vec2::new(1.0, 0.5)),
            end: ConnectorEndpoint::bound_fixed(to.clone(), Vec2::new(0.0, 0.5)),
            color: Oklch::new(0.4, 0.0, 0.0, 1.0),
            width: 2.0,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            routing: canvas_schema::ConnectorRouting::Elbow,
            label: Some("links".to_owned()),
        },
        extra: BTreeMap::new(),
    }
}

fn broadcast_to_online(peers: &mut [SyncClient], msg: &canvas_schema::SyncServerMsg) {
    for peer in peers.iter_mut() {
        if peer.is_connected() {
            let _ = peer.receive_server_msg(msg.clone());
        }
    }
}

fn flush_peer_to_server(server: &mut SyncServerState, peers: &mut [SyncClient], sender_idx: usize) {
    let Some(sender) = peers.get_mut(sender_idx) else {
        return;
    };
    let cid = sender.client_id.clone();
    let outbox = sender.drain_outbox();
    for msg in outbox {
        match msg {
            SyncClientMsg::Hello { last_seen_seq, .. } => {
                for reply in server.handle_hello(last_seen_seq) {
                    if let Some(p) = peers.get_mut(sender_idx) {
                        let _ = p.receive_server_msg(reply);
                    }
                }
            }
            SyncClientMsg::PushPatch { op_id, patch } => match server.handle_push(op_id, patch) {
                PushOutcome::Broadcast(bcast) => broadcast_to_online(peers, &bcast),
                PushOutcome::IdempotentAck(reply) | PushOutcome::Rejected(reply) => {
                    if let Some(p) = peers.get_mut(sender_idx) {
                        let _ = p.receive_server_msg(reply);
                    }
                }
            },
            SyncClientMsg::TextUpdate {
                update_b64,
                agent_turn,
            } => {
                if let Ok(Some(bcast)) =
                    server.handle_text_update(cid.clone(), update_b64, agent_turn)
                {
                    broadcast_to_online(peers, &bcast);
                }
            }
            SyncClientMsg::Presence { .. } => {}
        }
    }
}

fn seed_ai_turn(
    server: &mut SyncServerState,
    peers: &mut [SyncClient],
    turn: &AgentTurnId,
) -> (Node, Node) {
    let sec = make_section("sec-ai");
    let c1 = make_card("card-1", Some("sec-ai"), 10.0, 10.0);
    let c2 = make_card("card-2", Some("sec-ai"), 220.0, 10.0);
    let conn = make_bound_connector("conn-ai", &c1.id, &c2.id);
    for (seq, node) in [sec, c1.clone(), c2.clone(), conn].into_iter().enumerate() {
        let id = node.id.clone();
        let outcome = server.handle_push(
            OpId {
                client: ClientId("ai".to_owned()),
                seq: (seq + 1) as u64,
            },
            AtomicPatch {
                ops: vec![NodeOp::Upsert(node)],
                inverse: vec![NodeOp::Remove(id)],
                agent_turn: Some(turn.clone()),
            },
        );
        if let PushOutcome::Broadcast(msg) = outcome {
            broadcast_to_online(peers, &msg);
        }
    }
    (c1, c2)
}

#[test]
fn concurrent_first_write_to_same_card_text_converges_without_dropping_either_peer() {
    let mut a = LoroTextCrdt::for_client(&ClientId("web-1".to_owned()));
    let mut b = LoroTextCrdt::for_client(&ClientId("ipad-1".to_owned()));

    let delta_a = a.apply_utf16_splice_delta(
        "card-shared",
        &Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: "Alpha 🚀".to_owned(),
        },
    );
    let delta_b = b.apply_utf16_splice_delta(
        "card-shared",
        &Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: "Beta ✨".to_owned(),
        },
    );

    assert!(a.import_bytes(&delta_b).unwrap());
    assert!(b.import_bytes(&delta_a).unwrap());
    assert_eq!(a.get_text("card-shared"), b.get_text("card-shared"));
    assert!(a.get_text("card-shared").contains("Alpha 🚀"));
    assert!(a.get_text("card-shared").contains("Beta ✨"));
}

#[test]
fn import_b64_preserving_caret_handles_surrogate_pairs_deletions_and_missing_keys() {
    let mut a = LoroTextCrdt::for_client(&ClientId("peer-a".to_owned()));
    let mut b = LoroTextCrdt::for_client(&ClientId("peer-b".to_owned()));

    let init = b.apply_utf16_splice_delta(
        "card-emoji",
        &Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: "🚀hi".to_owned(),
        },
    );
    let (changed, caret) = a
        .import_b64_preserving_caret(&LoroTextCrdt::encode_b64(&init), "card-emoji", 99)
        .unwrap();
    assert!(changed);
    assert_eq!(caret, 4);

    let prepend = b.apply_utf16_splice_delta(
        "card-emoji",
        &Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: "🎉".to_owned(),
        },
    );
    let (changed2, caret2) = a
        .import_b64_preserving_caret(&LoroTextCrdt::encode_b64(&prepend), "card-emoji", 2)
        .unwrap();
    assert!(changed2);
    assert_eq!(a.get_text("card-emoji"), "🎉🚀hi");
    assert_eq!(caret2, 4);

    let clear = b.apply_utf16_splice_delta(
        "card-emoji",
        &Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 6,
            insert_text: String::new(),
        },
    );
    let (changed3, caret3) = a
        .import_b64_preserving_caret(&LoroTextCrdt::encode_b64(&clear), "card-emoji", caret2)
        .unwrap();
    assert!(changed3);
    assert_eq!(a.get_text("card-emoji"), "");
    assert_eq!(caret3, 0);
    assert!(a.import_b64("%%%not-base64%%%").is_err());
    assert!(a.import_bytes(&[0xde, 0xad, 0xbe, 0xef]).is_err());
}

#[test]
fn repair_parent_links_preserves_nested_children_regardless_of_lexicographic_id_order() {
    let mut doc = BoardDoc::new(BoardId("nested-repair".to_owned()));
    let _ = doc.apply_ops_sanitized(&[
        NodeOp::Upsert(make_section("z-section")),
        NodeOp::Upsert(make_group("m-group", Some("z-section"))),
        NodeOp::Upsert(make_card("a-card", Some("m-group"), 20.0, 20.0)),
    ]);
    assert!(doc.check_invariants().is_ok());

    let repairs = doc.apply_ops_sanitized(&[NodeOp::Remove(NodeId("z-section".to_owned()))]);
    assert_eq!(repairs.len(), 1);
    assert!(doc.check_invariants().is_ok());
    assert_eq!(doc.nodes[&NodeId("m-group".to_owned())].parent, None);
    assert_eq!(
        doc.nodes[&NodeId("a-card".to_owned())].parent,
        Some(NodeId("m-group".to_owned()))
    );

    let _ = doc.apply_ops_sanitized(&[
        NodeOp::Upsert(make_card("c1", Some("c3"), 0.0, 0.0)),
        NodeOp::Upsert(make_card("c2", Some("c1"), 10.0, 0.0)),
        NodeOp::Upsert(make_card("c3", Some("c2"), 20.0, 0.0)),
        NodeOp::Upsert(make_card("self", Some("self"), 30.0, 0.0)),
    ]);
    assert!(doc.check_invariants().is_ok());
    assert_eq!(doc.nodes[&NodeId("self".to_owned())].parent, None);
}

fn stage_concurrent_offline_edits(peers: &mut [SyncClient; 2], c2: &Node) {
    peers[1].on_disconnected();
    assert!(peers[0].apply_local_text_splice(
        "card-1",
        &Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: "Web note ".to_owned(),
        }
    ));
    let mut moved_c2 = c2.clone();
    moved_c2.parent = None;
    let _ = peers[0].queue_local_patch(AtomicPatch {
        ops: vec![NodeOp::Upsert(moved_c2)],
        inverse: vec![NodeOp::Upsert(c2.clone())],
        agent_turn: None,
    });
    assert!(peers[1].apply_local_text_splice(
        "card-1",
        &Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: "iPad note ".to_owned(),
        }
    ));
    let _ = peers[1].queue_local_patch(AtomicPatch {
        ops: vec![NodeOp::Remove(c2.id.clone())],
        inverse: vec![NodeOp::Upsert(c2.clone())],
        agent_turn: None,
    });
}

#[test]
fn concurrent_text_edit_delete_reparent_and_agent_turn_undo_idempotency() {
    let board_id = BoardId("b-collab".to_owned());
    let mut server = SyncServerState::new(board_id.clone());
    let mut peers = [
        SyncClient::new(
            board_id.clone(),
            ClientId("web".to_owned()),
            "Web".to_owned(),
            false,
        ),
        SyncClient::new(
            board_id,
            ClientId("ipad".to_owned()),
            "iPad".to_owned(),
            false,
        ),
    ];
    peers[0].on_connected();
    peers[1].on_connected();
    flush_peer_to_server(&mut server, &mut peers, 0);
    flush_peer_to_server(&mut server, &mut peers, 1);

    let turn = AgentTurnId("turn-99".to_owned());
    let (_c1, c2) = seed_ai_turn(&mut server, &mut peers, &turn);
    stage_concurrent_offline_edits(&mut peers, &c2);
    flush_peer_to_server(&mut server, &mut peers, 0);

    let undo_op = OpId {
        client: ClientId("web".to_owned()),
        seq: 500,
    };
    let PushOutcome::Broadcast(bcast) = server.undo_agent_turn(undo_op.clone(), &turn) else {
        panic!("expected broadcast on first undo_agent_turn");
    };
    let _ = peers[0].receive_server_msg(bcast);
    assert!(matches!(
        server.undo_agent_turn(undo_op, &turn),
        PushOutcome::IdempotentAck(_)
    ));
    assert!(matches!(
        server.undo_agent_turn(
            OpId {
                client: ClientId("web".to_owned()),
                seq: 501,
            },
            &turn,
        ),
        PushOutcome::Rejected(_)
    ));

    peers[1].on_connected();
    for _ in 0..4 {
        flush_peer_to_server(&mut server, &mut peers, 1);
        flush_peer_to_server(&mut server, &mut peers, 0);
    }
    assert!(server.doc.check_invariants().is_ok());
    for peer in &peers {
        assert_eq!(peer.pending_count(), 0);
        assert_eq!(peer.view_doc.nodes, server.doc.nodes);
        assert_eq!(peer.text.all_texts(), server.text.all_texts());
    }
    let merged = server.text.get_text("card-1");
    assert!(merged.contains("Web note ") && merged.contains("iPad note "));
}

#[test]
fn out_of_order_commits_buffer_and_rejected_ops_preserve_subsequent_pending_ops() {
    let board_id = BoardId("b-recovery".to_owned());
    let mut server = SyncServerState::new(board_id.clone());
    let mut c1 = SyncClient::new(board_id, ClientId("c1".to_owned()), "C1".to_owned(), false);
    c1.on_connected();
    let _ = c1.drain_outbox();

    let push_card = |srv: &mut SyncServerState, seq: u64, id: &str| {
        let PushOutcome::Broadcast(msg) = srv.handle_push(
            OpId {
                client: ClientId("other".to_owned()),
                seq,
            },
            AtomicPatch {
                ops: vec![NodeOp::Upsert(make_card(id, None, 10.0, 10.0))],
                inverse: vec![NodeOp::Remove(NodeId(id.to_owned()))],
                agent_turn: None,
            },
        ) else {
            panic!("expected broadcast");
        };
        msg
    };

    let m1 = push_card(&mut server, 1, "n1");
    let m2 = push_card(&mut server, 2, "n2");
    assert!(!c1.receive_server_msg(m2));
    assert!(c1.drain_outbox().iter().any(|m| matches!(
        m,
        SyncClientMsg::Hello {
            last_seen_seq: 0,
            ..
        }
    )));
    assert!(c1.receive_server_msg(m1));
    assert_eq!(c1.last_seen_seq, 2);
    assert_eq!(c1.view_doc.nodes.len(), 2);

    let mut bad = make_card("bad-nan", None, f64::NAN, 0.0);
    bad.bounds.width = f64::NAN;
    let _ = c1.queue_local_patch(AtomicPatch {
        ops: vec![NodeOp::Upsert(bad)],
        inverse: vec![],
        agent_turn: None,
    });
    let _ = c1.queue_local_patch(AtomicPatch {
        ops: vec![NodeOp::Upsert(make_card(
            "good-after-bad",
            None,
            50.0,
            50.0,
        ))],
        inverse: vec![NodeOp::Remove(NodeId("good-after-bad".to_owned()))],
        agent_turn: None,
    });
    for msg in c1.drain_outbox() {
        if let SyncClientMsg::PushPatch { op_id, patch } = msg {
            match server.handle_push(op_id, patch) {
                PushOutcome::Rejected(r) | PushOutcome::Broadcast(r) => {
                    let _ = c1.receive_server_msg(r);
                }
                PushOutcome::IdempotentAck(_) => {}
            }
        }
    }
    assert_eq!(c1.pending_count(), 0);
    assert!(
        !c1.view_doc
            .nodes
            .contains_key(&NodeId("bad-nan".to_owned()))
    );
    assert!(
        c1.view_doc
            .nodes
            .contains_key(&NodeId("good-after-bad".to_owned()))
    );
}

#[test]
fn server_restart_canv1_hydration_and_undo_stack_agent_turn_pop() {
    let board_id = BoardId("b-restart".to_owned());
    let mut server = SyncServerState::new(board_id.clone());
    let _ = server.handle_push(
        OpId {
            client: ClientId("w".to_owned()),
            seq: 1,
        },
        AtomicPatch {
            ops: vec![NodeOp::Upsert(make_card("c1", None, 0.0, 0.0))],
            inverse: vec![NodeOp::Remove(NodeId("c1".to_owned()))],
            agent_turn: None,
        },
    );
    let _ = server.apply_agent_text_splice(
        "c1",
        &Utf16Splice {
            utf16_start: 0,
            utf16_delete_len: 0,
            insert_text: "Persisted 🚀".to_owned(),
        },
        None,
    );

    let snap_bytes = server.text.export_snapshot();
    let restarted = SyncServerState::from_persisted(
        board_id.clone(),
        server.server_seq,
        server.doc.nodes.values().cloned().collect(),
        server.op_log().to_vec(),
        Some(snap_bytes.as_slice()),
    );
    let canv1 = encode_snapshot_bin(&restarted.snapshot_msg()).unwrap();
    let decoded = decode_snapshot_bin(&canv1).unwrap();

    let mut late = SyncClient::new(
        board_id,
        ClientId("late".to_owned()),
        "Late".to_owned(),
        false,
    );
    assert!(late.receive_server_msg(decoded));
    assert_eq!(late.last_seen_seq, restarted.server_seq);
    assert_eq!(late.view_doc.nodes, restarted.doc.nodes);
    assert_eq!(late.text.get_text("c1"), "Persisted 🚀");

    let mut stack = UndoStack::default();
    let turn_id = AgentTurnId("t-stack".to_owned());
    stack.record(&AtomicPatch {
        ops: vec![NodeOp::Upsert(make_card("u1", None, 0.0, 0.0))],
        inverse: vec![NodeOp::Remove(NodeId("u1".to_owned()))],
        agent_turn: Some(turn_id.clone()),
    });
    stack.record(&AtomicPatch {
        ops: vec![NodeOp::Upsert(make_card("human", None, 1.0, 1.0))],
        inverse: vec![NodeOp::Remove(NodeId("human".to_owned()))],
        agent_turn: None,
    });
    assert_eq!(stack.pop_agent_turn(&turn_id).unwrap().ops.len(), 1);
    assert!(stack.can_undo() && stack.can_redo());
    assert!(stack.pop_agent_turn(&turn_id).is_none());
}
