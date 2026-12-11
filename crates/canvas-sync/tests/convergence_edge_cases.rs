#![allow(
    clippy::unwrap_used,
    clippy::indexing_slicing,
    reason = "integration test assertions"
)]

mod common;

use canvas_math::{Rect, Vec2};
use canvas_schema::{
    AgentTurnId, AtomicPatch, BoardId, ClientId, ConnectorEndpoint, Node, NodeId, NodeOp, OpId,
    SyncClientMsg,
};
use canvas_sync::{
    BoardDoc, LoroTextCrdt, PushOutcome, SyncClient, SyncServerState, TextCrdt, UndoStack,
    Utf16Splice, decode_snapshot_bin, encode_snapshot_bin,
};
use common::{make_card, make_connector, make_group, make_section};

fn splice(start: usize, del: usize, text: &str) -> Utf16Splice {
    Utf16Splice {
        utf16_start: start,
        utf16_delete_len: del,
        insert_text: text.to_owned(),
    }
}

fn broadcast_to_online(peers: &mut [SyncClient], msg: &canvas_schema::SyncServerMsg) {
    for peer in peers.iter_mut().filter(|p| p.is_connected()) {
        let _ = peer.receive_server_msg(msg.clone());
    }
}

fn flush_peer_to_server(server: &mut SyncServerState, peers: &mut [SyncClient], sender_idx: usize) {
    let cid = peers[sender_idx].client_id.clone();
    for msg in peers[sender_idx].drain_outbox() {
        match msg {
            SyncClientMsg::Hello { last_seen_seq, .. } => {
                for reply in server.handle_hello(last_seen_seq) {
                    let _ = peers[sender_idx].receive_server_msg(reply);
                }
            }
            SyncClientMsg::PushPatch { op_id, patch } => match server.handle_push(op_id, patch) {
                PushOutcome::Broadcast(bcast) => broadcast_to_online(peers, &bcast),
                PushOutcome::IdempotentAck(reply) | PushOutcome::Rejected(reply) => {
                    let _ = peers[sender_idx].receive_server_msg(reply);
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
    let sec = make_section(
        "sec-ai",
        "sec-ai",
        Rect::new(0.0, 0.0, 500.0, 400.0),
        "s-sec-ai",
    );
    let c1 = make_card(
        "card-1",
        Some(NodeId("sec-ai".to_owned())),
        10.0,
        10.0,
        "a-card-1",
    );
    let c2 = make_card(
        "card-2",
        Some(NodeId("sec-ai".to_owned())),
        220.0,
        10.0,
        "a-card-2",
    );
    let conn = make_connector(
        "conn-ai",
        ConnectorEndpoint::bound_fixed(c1.id.clone(), Vec2::new(1.0, 0.5)),
        ConnectorEndpoint::bound_fixed(c2.id.clone(), Vec2::new(0.0, 0.5)),
        "z-conn-ai",
        Some("links"),
    );
    for (seq, node) in [sec, c1.clone(), c2.clone(), conn].into_iter().enumerate() {
        let id = node.id.clone();
        if let PushOutcome::Broadcast(msg) = server.handle_push(
            OpId {
                client: ClientId("ai".to_owned()),
                seq: (seq + 1) as u64,
            },
            AtomicPatch::new(
                vec![NodeOp::Upsert(node)],
                vec![NodeOp::Remove(id)],
                Some(turn.clone()),
            ),
        ) {
            broadcast_to_online(peers, &msg);
        }
    }
    (c1, c2)
}

#[test]
fn concurrent_first_write_to_same_card_text_converges_without_dropping_either_peer() {
    let mut a = LoroTextCrdt::for_client(&ClientId("web-1".to_owned()));
    let mut b = LoroTextCrdt::for_client(&ClientId("ipad-1".to_owned()));

    let delta_a = a.apply_utf16_splice_delta("card-shared", &splice(0, 0, "Alpha 🚀"));
    let delta_b = b.apply_utf16_splice_delta("card-shared", &splice(0, 0, "Beta ✨"));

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

    let init = b.apply_utf16_splice_delta("card-emoji", &splice(0, 0, "🚀hi"));
    let (changed, caret) = a
        .import_b64_preserving_caret(&LoroTextCrdt::encode_b64(&init), "card-emoji", 99)
        .unwrap();
    assert!(changed && caret == 4);

    let prepend = b.apply_utf16_splice_delta("card-emoji", &splice(0, 0, "🎉"));
    let (changed2, caret2) = a
        .import_b64_preserving_caret(&LoroTextCrdt::encode_b64(&prepend), "card-emoji", 2)
        .unwrap();
    assert!(changed2 && caret2 == 4);
    assert_eq!(a.get_text("card-emoji"), "🎉🚀hi");

    let clear = b.apply_utf16_splice_delta("card-emoji", &splice(0, 6, ""));
    let (changed3, caret3) = a
        .import_b64_preserving_caret(&LoroTextCrdt::encode_b64(&clear), "card-emoji", caret2)
        .unwrap();
    assert!(changed3 && caret3 == 0);
    assert_eq!(a.get_text("card-emoji"), "");
    assert!(a.import_b64("%%%not-base64%%%").is_err());
    assert!(a.import_bytes(&[0xde, 0xad, 0xbe, 0xef]).is_err());
}

#[test]
fn repair_parent_links_preserves_nested_children_regardless_of_lexicographic_id_order() {
    let mut doc = BoardDoc::new(BoardId("nested-repair".to_owned()));
    let _ = doc.apply_ops_sanitized(&[
        NodeOp::Upsert(make_section(
            "z-section",
            "z-section",
            Rect::new(0.0, 0.0, 500.0, 400.0),
            "s-z",
        )),
        NodeOp::Upsert(make_group(
            "m-group",
            Some(NodeId("z-section".to_owned())),
            Rect::new(0.0, 0.0, 320.0, 220.0),
            "g-m",
        )),
        NodeOp::Upsert(make_card(
            "a-card",
            Some(NodeId("m-group".to_owned())),
            20.0,
            20.0,
            "a-card",
        )),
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
        NodeOp::Upsert(make_card(
            "c1",
            Some(NodeId("c3".to_owned())),
            0.0,
            0.0,
            "a-c1",
        )),
        NodeOp::Upsert(make_card(
            "c2",
            Some(NodeId("c1".to_owned())),
            10.0,
            0.0,
            "a-c2",
        )),
        NodeOp::Upsert(make_card(
            "c3",
            Some(NodeId("c2".to_owned())),
            20.0,
            0.0,
            "a-c3",
        )),
        NodeOp::Upsert(make_card(
            "self",
            Some(NodeId("self".to_owned())),
            30.0,
            0.0,
            "a-self",
        )),
    ]);
    assert!(doc.check_invariants().is_ok());
    assert_eq!(doc.nodes[&NodeId("self".to_owned())].parent, None);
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
    for i in 0..2 {
        peers[i].on_connected();
        flush_peer_to_server(&mut server, &mut peers, i);
    }

    let turn = AgentTurnId("turn-99".to_owned());
    let (_c1, c2) = seed_ai_turn(&mut server, &mut peers, &turn);
    peers[1].on_disconnected();
    assert!(peers[0].apply_local_text_splice("card-1", &splice(0, 0, "Web note ")));
    let mut moved_c2 = c2.clone();
    moved_c2.parent = None;
    let _ = peers[0].queue_local_patch(AtomicPatch::new(
        vec![NodeOp::Upsert(moved_c2)],
        vec![NodeOp::Upsert(c2.clone())],
        None,
    ));
    assert!(peers[1].apply_local_text_splice("card-1", &splice(0, 0, "iPad note ")));
    let _ = peers[1].queue_local_patch(AtomicPatch::new(
        vec![NodeOp::Remove(c2.id.clone())],
        vec![NodeOp::Upsert(c2)],
        None,
    ));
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
                seq: 501
            },
            &turn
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
            AtomicPatch::new(
                vec![NodeOp::Upsert(make_card(
                    id,
                    None,
                    10.0,
                    10.0,
                    &format!("a-{id}"),
                ))],
                vec![NodeOp::Remove(NodeId(id.to_owned()))],
                None,
            ),
        ) else {
            panic!("expected broadcast");
        };
        msg
    };

    let (m1, m2) = (
        push_card(&mut server, 1, "n1"),
        push_card(&mut server, 2, "n2"),
    );
    assert!(!c1.receive_server_msg(m2));
    assert!(c1.drain_outbox().iter().any(|m| matches!(
        m,
        SyncClientMsg::Hello {
            last_seen_seq: 0,
            ..
        }
    )));
    assert!(c1.receive_server_msg(m1));
    assert_eq!((c1.last_seen_seq, c1.view_doc.nodes.len()), (2, 2));

    let mut bad = make_card("bad-nan", None, f64::NAN, 0.0, "a-bad");
    bad.bounds.width = f64::NAN;
    let _ = c1.queue_local_patch(AtomicPatch::new(vec![NodeOp::Upsert(bad)], vec![], None));
    let _ = c1.queue_local_patch(AtomicPatch::new(
        vec![NodeOp::Upsert(make_card(
            "good-after-bad",
            None,
            50.0,
            50.0,
            "a-good",
        ))],
        vec![NodeOp::Remove(NodeId("good-after-bad".to_owned()))],
        None,
    ));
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
        AtomicPatch::new(
            vec![NodeOp::Upsert(make_card("c1", None, 0.0, 0.0, "a-c1"))],
            vec![NodeOp::Remove(NodeId("c1".to_owned()))],
            None,
        ),
    );
    let _ = server.apply_agent_text_splice("c1", &splice(0, 0, "Persisted 🚀"), None);

    let snap_bytes = server.text.export_snapshot();
    let restarted = SyncServerState::from_persisted(
        board_id.clone(),
        server.server_seq,
        server.doc.nodes.values().cloned().collect(),
        server.op_log().to_vec(),
        Some(snap_bytes.as_slice()),
    );
    let decoded =
        decode_snapshot_bin(&encode_snapshot_bin(&restarted.snapshot_msg()).unwrap()).unwrap();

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
    stack.record(&AtomicPatch::new(
        vec![NodeOp::Upsert(make_card("u1", None, 0.0, 0.0, "a-u1"))],
        vec![NodeOp::Remove(NodeId("u1".to_owned()))],
        Some(turn_id.clone()),
    ));
    stack.record(&AtomicPatch::new(
        vec![NodeOp::Upsert(make_card(
            "human", None, 1.0, 1.0, "a-human",
        ))],
        vec![NodeOp::Remove(NodeId("human".to_owned()))],
        None,
    ));
    assert_eq!(stack.pop_agent_turn(&turn_id).unwrap().ops.len(), 1);
    assert!(stack.can_undo() && stack.can_redo());
    assert!(stack.pop_agent_turn(&turn_id).is_none());
}
