#![allow(
    clippy::unwrap_used,
    clippy::indexing_slicing,
    reason = "integration test DST chaos harness"
)]

mod common;

use canvas_schema::{
    AgentTurnId, AtomicPatch, BoardId, ClientId, NodeId, NodeKind, NodeOp, OpId, SyncServerMsg,
};
use canvas_sync::{PushOutcome, SyncServerState};
use common::{SimCluster, SimPeer, SplitMix64};

fn edit_create(peer: &mut SimPeer, ids: &[NodeId], rng: &mut SplitMix64, turn_counter: &mut u64) {
    let parent = (!ids.is_empty() && rng.range(3) == 0).then(|| ids[rng.range(ids.len())].clone());
    let node = match rng.range(8) {
        0 => peer.make_group_or_section(rng, false),
        1 => peer.make_group_or_section(rng, true),
        2 => peer.make_connector(rng, ids),
        3 => peer.make_ink(rng, parent),
        4 => peer.make_widget(rng, parent),
        5 => peer.make_media(rng, parent),
        _ => peer.make_card(rng, parent),
    };
    let id = node.id.clone();
    let turn = peer.client.is_agent.then(|| {
        *turn_counter += 1;
        AgentTurnId(format!("turn-{turn_counter}"))
    });
    peer.last_created_unacked = Some(id.clone());
    peer.submit(
        AtomicPatch::new(vec![NodeOp::Upsert(node)], vec![NodeOp::Remove(id)], turn),
        true,
    );
}

fn edit_translate(peer: &mut SimPeer, ids: &[NodeId], rng: &mut SplitMix64) {
    if let Some(id) = ids.get(rng.range(ids.len())).cloned()
        && let Some(orig) = peer.client.view_doc.nodes.get(&id).cloned()
    {
        let mut moved = orig.clone();
        moved.bounds.x += 12.0;
        moved.bounds.y -= 7.0;
        peer.submit(
            AtomicPatch::new(
                vec![NodeOp::Upsert(moved)],
                vec![NodeOp::Upsert(orig)],
                None,
            ),
            true,
        );
    }
}

fn edit_widget_or_ocr(peer: &mut SimPeer, ids: &[NodeId], rng: &mut SplitMix64) {
    let Some(orig) = ids
        .get(rng.range(ids.len()))
        .and_then(|id| peer.client.view_doc.nodes.get(id))
        .cloned()
    else {
        return;
    };
    let mut updated = orig.clone();
    let seq = rng.next_u64() % 1_000;
    match &mut updated.kind {
        NodeKind::Widget {
            state_json,
            snapshot_data_url,
            summary,
            error_message,
            ..
        } => match rng.range(3) {
            0 => {
                *state_json = format!(r#"{{"tick":{seq}}}"#);
                *summary = Some(format!("tick {seq}"));
            }
            1 => {
                *snapshot_data_url = Some("data:image/svg+xml,<svg/>".to_owned());
                *error_message = None;
            }
            _ => *error_message = Some(format!("err-{seq}")),
        },
        NodeKind::Ink(stroke) => {
            stroke.ocr_text = Some(format!("ocr-{seq}"));
            stroke.ocr_confidence = Some(0.88);
            stroke.ocr_lang = Some("en".to_owned());
            stroke.ocr_updated_at_ms = Some(i64::try_from(seq).unwrap_or(0));
        }
        _ => return,
    }
    peer.submit(
        AtomicPatch::new(
            vec![NodeOp::Upsert(updated)],
            vec![NodeOp::Upsert(orig)],
            None,
        ),
        false,
    );
}

fn edit_media_lock(peer: &mut SimPeer, rng: &mut SplitMix64) {
    let media_ids: Vec<NodeId> = peer
        .client
        .view_doc
        .nodes
        .values()
        .filter(|n| matches!(n.kind, NodeKind::Media { .. }))
        .map(|n| n.id.clone())
        .collect();
    let Some(orig) = media_ids
        .get(rng.range(media_ids.len()))
        .and_then(|id| peer.client.view_doc.nodes.get(id))
        .cloned()
    else {
        return;
    };
    let mut updated = orig.clone();
    if let NodeKind::Media { is_locked, .. } = &mut updated.kind {
        *is_locked = !*is_locked;
    }
    peer.submit(
        AtomicPatch::new(
            vec![NodeOp::Upsert(updated)],
            vec![NodeOp::Upsert(orig)],
            None,
        ),
        true,
    );
}

fn apply_random_edit(peer: &mut SimPeer, rng: &mut SplitMix64, turn_counter: &mut u64) {
    let ids: Vec<NodeId> = peer.client.view_doc.nodes.keys().cloned().collect();
    match rng.range(11) {
        0 | 1 => edit_create(peer, &ids, rng, turn_counter),
        2 if !ids.is_empty() => edit_translate(peer, &ids, rng),
        3 if !ids.is_empty() => peer.edit_delete(&ids, rng, true),
        4 if ids.len() >= 2 => peer.edit_reparent(&ids, rng, true),
        5 | 6 => peer.edit_text_random(
            &ids,
            rng,
            "shared-card",
            &["hello ", "$x^2$ ", "# Title\n", "world", "α+β", ""],
            true,
        ),
        7 if !ids.is_empty() => edit_widget_or_ocr(peer, &ids, rng),
        8 if !ids.is_empty() => edit_media_lock(peer, rng),
        9 => {
            if let Some(patch) = peer.undo.pop_undo() {
                peer.last_created_unacked = None;
                peer.submit(patch, false);
            }
        }
        _ => {
            if let Some(patch) = peer.undo.pop_redo() {
                peer.last_created_unacked = None;
                peer.submit(patch, false);
            }
        }
    }
}

fn run_chaos_seed(seed: u64, steps: usize) {
    let mut c = SimCluster::new(
        BoardId(format!("dst-{seed}")),
        seed,
        &[
            ("web", false),
            ("ipad", false),
            ("desktop", false),
            ("ai", true),
        ],
    );
    for _ in 0..steps {
        let peer_idx = c.rng.range(c.peers.len());
        match c.rng.range(10) {
            0..=3 => apply_random_edit(&mut c.peers[peer_idx], &mut c.rng, &mut c.turn_counter),
            4..=6 => c.deliver_one_to_server(peer_idx, true),
            7..=8 => c.deliver_one_to_client(peer_idx, seed, true),
            _ => c.peers[peer_idx].toggle_connection(),
        }
        c.check_all_invariants(seed);
    }
    c.drain_all();
    c.assert_converged(seed, false);
}

#[test]
fn dst_chaos_fuzzer_strong_eventual_consistency_and_invariants() {
    for seed in 1_u64..=40 {
        run_chaos_seed(seed.wrapping_mul(0x517c_c1b7_2722_0a95), 250);
    }
}

#[test]
fn server_undo_agent_turn_reverts_entire_multi_op_turn() {
    let board_id = BoardId("ai-undo".to_owned());
    let mut server = SyncServerState::new(board_id.clone());
    let turn = AgentTurnId("turn-42".to_owned());
    let mut ai = SimPeer::new(&board_id, "ai", true);
    let mut rng = SplitMix64::new(99);

    let card1 = ai.make_card(&mut rng, None);
    let card2 = ai.make_card(&mut rng, Some(card1.id.clone()));
    for (seq, card) in [(1, card1), (2, card2)] {
        let id = card.id.clone();
        let _ = server.handle_push(
            OpId {
                client: ClientId("ai".to_owned()),
                seq,
            },
            AtomicPatch::new(
                vec![NodeOp::Upsert(card)],
                vec![NodeOp::Remove(id)],
                Some(turn.clone()),
            ),
        );
    }
    assert_eq!(server.doc.nodes.len(), 2);

    let outcome = server.undo_agent_turn(
        OpId {
            client: ClientId("web".to_owned()),
            seq: 1,
        },
        &turn,
    );
    assert!(matches!(outcome, PushOutcome::Broadcast(_)));
    if let PushOutcome::Broadcast(msg) = outcome {
        let decoded: SyncServerMsg =
            serde_json::from_str(&serde_json::to_string(&msg).unwrap()).unwrap();
        assert_eq!(decoded, msg);
    }
    assert!(server.doc.nodes.is_empty());
    assert!(server.doc.check_invariants().is_ok());
}
