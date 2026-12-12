#![allow(
    clippy::unwrap_used,
    clippy::indexing_slicing,
    reason = "integration test extended DST harness"
)]

mod common;

use canvas_schema::{AgentTurnId, AtomicPatch, BoardId, NodeId, NodeOp};
use common::SimCluster;

fn step_extended_edit(c: &mut SimCluster, peer_idx: usize) {
    let peer = &mut c.peers[peer_idx];
    let ids: Vec<NodeId> = peer.client.view_doc.nodes.keys().cloned().collect();
    match c.rng.range(5) {
        0 => {
            let parent = ids
                .get(c.rng.range(ids.len()))
                .cloned()
                .filter(|_| c.rng.range(2) == 0);
            let card = peer.make_card(&mut c.rng, parent);
            let turn = peer.client.is_agent.then(|| {
                c.turn_counter += 1;
                let t = AgentTurnId(format!("turn-{}", c.turn_counter));
                c.turns.push(t.clone());
                t
            });
            let id = card.id.clone();
            peer.submit(
                AtomicPatch::new(vec![NodeOp::Upsert(card)], vec![NodeOp::Remove(id)], turn),
                false,
            );
        }
        1 if ids.len() >= 2 => peer.edit_reparent(&ids, &mut c.rng, false),
        2 if !ids.is_empty() => peer.edit_delete(&ids, &mut c.rng, false),
        _ => peer.edit_text_random(
            &ids,
            &mut c.rng,
            "shared",
            &["🚀 ", "✨hi", "note\n", "αβ", ""],
            false,
        ),
    }
}

fn run_extended_seed(seed: u64) {
    let mut c = SimCluster::new(
        BoardId(format!("ext-{seed}")),
        seed,
        &[("web", false), ("ipad", false), ("ai", true)],
    );

    for step in 0..180 {
        let idx = c.rng.range(c.peers.len());
        match c.rng.range(10) {
            0..=3 => step_extended_edit(&mut c, idx),
            4..=6 => c.deliver_one_to_server(idx, false),
            7 => c.deliver_one_to_client(idx, seed, false),
            8 if !c.turns.is_empty() => c.undo_random_agent_turn(),
            _ => c.peers[idx].toggle_connection(),
        }
        if step == 90 {
            c.restart_server_from_persisted();
        }
        assert!(c.server.doc.check_invariants().is_ok());
    }

    c.drain_all();
    c.assert_converged(seed, true);
}

#[test]
fn extended_dst_with_agent_turn_undo_server_restart_and_canv1_hydration() {
    for seed in 1_u64..=20 {
        run_extended_seed(seed.wrapping_mul(0x94d0_49bb_1331_11eb));
    }
}
