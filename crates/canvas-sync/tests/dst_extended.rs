use canvas_math::{Oklch, Rect};
use canvas_schema::{
    AgentTurnId, AtomicPatch, BoardId, CardStyle, ClientId, Node, NodeId, NodeKind, NodeOp, OpId,
    SyncClientMsg, SyncServerMsg,
};
use canvas_sync::{
    PushOutcome, SyncClient, SyncServerState, TextCrdt, Utf16Splice, decode_snapshot_bin,
    encode_snapshot_bin,
};
use std::collections::BTreeMap;

struct Rng(u64);

impl Rng {
    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn range(&mut self, upper: usize) -> usize {
        if upper == 0 {
            return 0;
        }
        usize::try_from(self.next_u64() % u64::try_from(upper).unwrap_or(1)).unwrap_or(0)
    }
}

struct Peer {
    client: SyncClient,
    online: bool,
    seq: u64,
    to_server: Vec<SyncClientMsg>,
    inbox: Vec<SyncServerMsg>,
}

impl Peer {
    fn new(board_id: &BoardId, name: &str, is_agent: bool) -> Self {
        let mut client = SyncClient::new(
            board_id.clone(),
            ClientId(name.to_owned()),
            name.to_owned(),
            is_agent,
        );
        client.on_connected();
        let to_server = client.drain_outbox();
        Self {
            client,
            online: true,
            seq: 1,
            to_server,
            inbox: Vec::new(),
        }
    }

    fn toggle(&mut self) {
        if self.online {
            self.online = false;
            self.inbox.clear();
            self.to_server.clear();
            self.client.on_disconnected();
        } else {
            self.online = true;
            self.client.on_connected();
            self.to_server.extend(self.client.drain_outbox());
        }
    }

    fn emit(&mut self, patch: AtomicPatch) {
        let _ = self.client.queue_local_patch(patch);
        if self.online {
            self.to_server.extend(self.client.drain_outbox());
        }
    }
}

fn make_card(peer: &mut Peer, parent: Option<NodeId>, rng: &mut Rng) -> Node {
    let seq = peer.seq;
    peer.seq = peer.seq.saturating_add(1);
    let id = NodeId(format!("{}-{seq}", peer.client.client_id.0));
    Node {
        id: id.clone(),
        parent,
        bounds: Rect::new(
            f64::from(u32::try_from(rng.next_u64() % 600).unwrap_or(0)),
            f64::from(u32::try_from(rng.next_u64() % 600).unwrap_or(0)),
            160.0,
            90.0,
        ),
        rotation_rad: 0.0,
        z_order: format!("a{seq:05}"),
        kind: NodeKind::Card {
            text_key: id.0,
            fill: Oklch::new(0.95, 0.01, 220.0, 1.0),
            style: CardStyle::default(),
        },
        extra: BTreeMap::new(),
    }
}

fn step_edit(peer: &mut Peer, rng: &mut Rng, turns: &mut Vec<AgentTurnId>, next_turn: &mut u64) {
    let ids: Vec<NodeId> = peer.client.view_doc.nodes.keys().cloned().collect();
    match rng.range(5) {
        0 => {
            let parent = ids
                .get(rng.range(ids.len()))
                .cloned()
                .filter(|_| rng.range(2) == 0);
            let card = make_card(peer, parent, rng);
            let turn = peer.client.is_agent.then(|| {
                *next_turn += 1;
                let t = AgentTurnId(format!("turn-{next_turn}"));
                turns.push(t.clone());
                t
            });
            peer.emit(AtomicPatch {
                inverse: vec![NodeOp::Remove(card.id.clone())],
                ops: vec![NodeOp::Upsert(card)],
                agent_turn: turn,
            });
        }
        1 if ids.len() >= 2 => {
            let cid = ids.get(rng.range(ids.len())).cloned();
            let pid = ids.get(rng.range(ids.len())).cloned();
            if let (Some(c), Some(p)) = (cid, pid)
                && c != p
                && let Some(orig) = peer.client.view_doc.nodes.get(&c).cloned()
            {
                let mut next = orig.clone();
                next.parent = Some(p);
                peer.emit(AtomicPatch {
                    ops: vec![NodeOp::Upsert(next)],
                    inverse: vec![NodeOp::Upsert(orig)],
                    agent_turn: None,
                });
            }
        }
        2 if !ids.is_empty() => {
            if let Some(id) = ids.get(rng.range(ids.len())).cloned()
                && let Some(orig) = peer.client.view_doc.nodes.get(&id).cloned()
            {
                peer.emit(AtomicPatch {
                    ops: vec![NodeOp::Remove(id)],
                    inverse: vec![NodeOp::Upsert(orig)],
                    agent_turn: None,
                });
            }
        }
        _ => {
            let key = ids
                .get(rng.range(ids.len()))
                .map_or("shared", |id| id.0.as_str());
            let cur = peer.client.text.get_text(key);
            let len_u16: usize = cur.chars().map(char::len_utf16).sum();
            let start = rng.range(len_u16.saturating_add(1));
            let snippets = ["🚀 ", "✨hi", "note\n", "αβ", ""];
            let snippet = snippets
                .get(rng.range(snippets.len()))
                .copied()
                .unwrap_or("x");
            let _ = peer.client.apply_local_text_splice(
                key,
                &Utf16Splice {
                    utf16_start: start,
                    utf16_delete_len: 0,
                    insert_text: snippet.to_owned(),
                },
            );
            if peer.online {
                peer.to_server.extend(peer.client.drain_outbox());
            }
        }
    }
}

fn deliver_server_msg(server: &mut SyncServerState, peers: &mut [Peer], idx: usize, rng: &mut Rng) {
    let Some(sender) = peers.get_mut(idx) else {
        return;
    };
    if sender.to_server.is_empty() {
        return;
    }
    let msg = sender.to_server.remove(rng.range(sender.to_server.len()));
    let cid = sender.client.client_id.clone();
    match msg {
        SyncClientMsg::Hello { last_seen_seq, .. } => {
            let replies = server.handle_hello(last_seen_seq);
            if let Some(p) = peers.get_mut(idx)
                && p.online
            {
                p.inbox.extend(replies);
            }
        }
        SyncClientMsg::PushPatch { op_id, patch } => match server.handle_push(op_id, patch) {
            PushOutcome::Broadcast(b) => {
                for p in peers.iter_mut().filter(|p| p.online) {
                    p.inbox.push(b.clone());
                }
            }
            PushOutcome::IdempotentAck(r) | PushOutcome::Rejected(r) => {
                if let Some(p) = peers.get_mut(idx)
                    && p.online
                {
                    p.inbox.push(r);
                }
            }
        },
        SyncClientMsg::TextUpdate {
            update_b64,
            agent_turn,
        } => {
            if let Ok(Some(b)) = server.handle_text_update(cid, update_b64, agent_turn) {
                for p in peers.iter_mut().filter(|p| p.online) {
                    p.inbox.push(b.clone());
                }
            }
        }
        SyncClientMsg::Presence { .. } => {}
    }
}

struct ChaosState {
    turns: Vec<AgentTurnId>,
    next_turn: u64,
    undo_seq: u64,
}

fn step_chaos_round(
    server: &mut SyncServerState,
    peers: &mut [Peer],
    rng: &mut Rng,
    st: &mut ChaosState,
) {
    let idx = rng.range(peers.len());
    match rng.range(10) {
        0..=3 => {
            if let Some(p) = peers.get_mut(idx) {
                step_edit(p, rng, &mut st.turns, &mut st.next_turn);
            }
        }
        4..=6 => deliver_server_msg(server, peers, idx, rng),
        7 => {
            if let Some(p) = peers.get_mut(idx)
                && p.online
                && !p.inbox.is_empty()
            {
                let m = p.inbox.remove(rng.range(p.inbox.len()));
                let _ = p.client.receive_server_msg(m);
            }
        }
        8 if !st.turns.is_empty() => {
            let t = st.turns.remove(rng.range(st.turns.len()));
            let op = OpId {
                client: ClientId("undo-actor".to_owned()),
                seq: st.undo_seq,
            };
            st.undo_seq += 1;
            if let PushOutcome::Broadcast(b) = server.undo_agent_turn(op, &t) {
                for p in peers.iter_mut().filter(|p| p.online) {
                    p.inbox.push(b.clone());
                }
            }
        }
        _ => {
            if let Some(p) = peers.get_mut(idx) {
                p.toggle();
            }
        }
    }
}

fn drain_all_messages(server: &mut SyncServerState, peers: &mut [Peer], rng: &mut Rng) {
    for p in peers.iter_mut() {
        p.online = true;
        p.inbox.clear();
        p.to_server.clear();
        p.client.on_connected();
        p.to_server.extend(p.client.drain_outbox());
    }
    for _ in 0..16 {
        let mut any = false;
        for idx in 0..peers.len() {
            while peers.get(idx).is_some_and(|p| !p.to_server.is_empty()) {
                any = true;
                deliver_server_msg(server, peers, idx, rng);
            }
        }
        for p in peers.iter_mut() {
            while !p.inbox.is_empty() {
                any = true;
                let m = p.inbox.remove(0);
                let _ = p.client.receive_server_msg(m);
            }
        }
        if !any {
            break;
        }
    }
}

fn assert_peers_and_canv1_converged(board_id: BoardId, server: &SyncServerState, peers: &[Peer]) {
    let canv1 = encode_snapshot_bin(&server.snapshot_msg());
    assert!(canv1.is_ok());
    let decoded = canv1.and_then(|bytes| decode_snapshot_bin(&bytes));
    assert!(decoded.is_ok());
    if let Ok(snap_msg) = decoded {
        let mut late = SyncClient::new(
            board_id,
            ClientId("canv1-late".to_owned()),
            "Late".to_owned(),
            false,
        );
        let _ = late.receive_server_msg(snap_msg);
        assert_eq!(late.view_doc.nodes, server.doc.nodes);
        assert_eq!(late.text.all_texts(), server.text.all_texts());
    }
    for p in peers {
        assert_eq!(p.client.pending_count(), 0);
        assert_eq!(p.client.view_doc.nodes, server.doc.nodes);
        assert_eq!(p.client.text.all_texts(), server.text.all_texts());
    }
}

fn run_extended_seed(seed: u64) {
    let mut rng = Rng(seed);
    let board_id = BoardId(format!("ext-{seed}"));
    let mut server = SyncServerState::new(board_id.clone());
    let mut peers = vec![
        Peer::new(&board_id, "web", false),
        Peer::new(&board_id, "ipad", false),
        Peer::new(&board_id, "ai", true),
    ];
    let mut st = ChaosState {
        turns: Vec::new(),
        next_turn: 0,
        undo_seq: 1,
    };

    for step in 0..180 {
        step_chaos_round(&mut server, &mut peers, &mut rng, &mut st);
        if step == 90 {
            let txt = server.text.export_snapshot();
            server = SyncServerState::from_persisted(
                board_id.clone(),
                server.server_seq,
                server.doc.nodes.values().cloned().collect(),
                server.op_log().to_vec(),
                (!txt.is_empty()).then_some(txt.as_slice()),
            );
        }
        assert!(server.doc.check_invariants().is_ok());
    }

    drain_all_messages(&mut server, &mut peers, &mut rng);
    assert_peers_and_canv1_converged(board_id, &server, &peers);
}

#[test]
fn extended_dst_with_agent_turn_undo_server_restart_and_canv1_hydration() {
    for seed in 1_u64..=20 {
        run_extended_seed(seed.wrapping_mul(0x94d0_49bb_1331_11eb));
    }
}
