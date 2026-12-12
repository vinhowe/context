#![allow(
    dead_code,
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    clippy::panic,
    reason = "shared canvas-sync integration test harness"
)]

use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    AgentTurnId, AtomicPatch, BlobHash, BoardId, CardStyle, ClientId, ConnectorCap,
    ConnectorEndpoint, ConnectorRouting, InkPointDelta, InkStroke, MediaSource, Node, NodeId,
    NodeKind, NodeOp, OpId, SyncClientMsg, SyncServerMsg,
};
use canvas_sync::{
    PushOutcome, SyncClient, SyncServerState, TextCrdt, UndoStack, Utf16Splice,
    decode_snapshot_bin, encode_snapshot_bin,
};

/// Deterministic `SplitMix64` PRNG (zero external dependencies, reproducible from one `u64` seed).
pub struct SplitMix64(u64);

impl SplitMix64 {
    pub const fn new(seed: u64) -> Self {
        Self(seed)
    }

    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    pub fn range(&mut self, upper: usize) -> usize {
        if upper == 0 {
            return 0;
        }
        usize::try_from(self.next_u64() % u64::try_from(upper).unwrap_or(1)).unwrap_or(0)
    }
}

pub fn make_card(id: &str, parent: Option<NodeId>, x: f64, y: f64, z_order: &str) -> Node {
    let node = Node::new(
        NodeId(id.to_owned()),
        Rect::new(x, y, 160.0, 90.0),
        z_order,
        NodeKind::Card {
            text_key: id.to_owned(),
            fill: Oklch::new(0.7, 0.05, 220.0, 1.0),
            style: CardStyle::default(),
        },
    );
    if let Some(p) = parent {
        node.with_parent(p)
    } else {
        node
    }
}

pub fn make_group(id: &str, parent: Option<NodeId>, bounds: Rect, z_order: &str) -> Node {
    let node = Node::new(NodeId(id.to_owned()), bounds, z_order, NodeKind::Group);
    if let Some(p) = parent {
        node.with_parent(p)
    } else {
        node
    }
}

pub fn make_section(id: &str, title: &str, bounds: Rect, z_order: &str) -> Node {
    Node::new(
        NodeId(id.to_owned()),
        bounds,
        z_order,
        NodeKind::section(title, Oklch::new(0.92, 0.02, 250.0, 0.25)),
    )
}

pub fn make_connector(
    id: &str,
    start: ConnectorEndpoint,
    end: ConnectorEndpoint,
    z_order: &str,
    label: Option<&str>,
) -> Node {
    Node::new(
        NodeId(id.to_owned()),
        Rect::new(0.0, 0.0, 100.0, 100.0),
        z_order,
        NodeKind::Connector {
            start,
            end,
            color: Oklch::new(0.54, 0.0, 0.0, 1.0),
            width: 2.5,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            routing: ConnectorRouting::Elbow,
            label: label.map(str::to_owned),
        },
    )
}

pub struct SimPeer {
    pub client: SyncClient,
    pub undo: UndoStack,
    pub online: bool,
    pub local_node_seq: u64,
    pub inbox: Vec<SyncServerMsg>,
    pub in_flight_to_server: Vec<SyncClientMsg>,
    pub last_created_unacked: Option<NodeId>,
}

impl SimPeer {
    pub fn new(board_id: &BoardId, name: &str, is_agent: bool) -> Self {
        let mut client = SyncClient::new(
            board_id.clone(),
            ClientId(name.to_owned()),
            name.to_owned(),
            is_agent,
        );
        client.on_connected();
        let initial = client.drain_outbox();
        Self {
            client,
            undo: UndoStack::default(),
            online: true,
            local_node_seq: 1,
            inbox: Vec::new(),
            in_flight_to_server: initial,
            last_created_unacked: None,
        }
    }

    pub fn alloc_id(&mut self) -> NodeId {
        let seq = self.local_node_seq;
        self.local_node_seq = self.local_node_seq.saturating_add(1);
        NodeId(format!("n-{}-{seq}", self.client.client_id.0))
    }

    pub fn next_z(&self) -> String {
        format!("a{:06}", self.local_node_seq)
    }

    pub fn make_card(&mut self, rng: &mut SplitMix64, parent: Option<NodeId>) -> Node {
        let id = self.alloc_id();
        let x = f64::from(u32::try_from(rng.next_u64() % 1000).unwrap_or(0));
        let y = f64::from(u32::try_from(rng.next_u64() % 1000).unwrap_or(0));
        make_card(&id.0, parent, x, y, &self.next_z())
    }

    pub fn make_group_or_section(&mut self, rng: &mut SplitMix64, is_section: bool) -> Node {
        let id = self.alloc_id();
        let x = f64::from(u32::try_from(rng.next_u64() % 900).unwrap_or(0));
        let y = f64::from(u32::try_from(rng.next_u64() % 900).unwrap_or(0));
        let bounds = Rect::new(x, y, 320.0, 240.0);
        let z = self.next_z();
        if is_section {
            make_section(
                &id.0,
                &format!("Section {}", self.local_node_seq),
                bounds,
                &z,
            )
        } else {
            make_group(&id.0, None, bounds, &z)
        }
    }

    pub fn make_connector(&mut self, rng: &mut SplitMix64, ids: &[NodeId]) -> Node {
        let id = self.alloc_id();
        let pick_ep = |r: &mut SplitMix64| -> ConnectorEndpoint {
            if !ids.is_empty()
                && r.range(2) == 0
                && let Some(target) = ids.get(r.range(ids.len())).cloned()
            {
                let anchors = [
                    Vec2::new(0.5, 0.0),
                    Vec2::new(1.0, 0.5),
                    Vec2::new(0.5, 1.0),
                    Vec2::new(0.0, 0.5),
                ];
                return ConnectorEndpoint::bound_fixed(target, anchors[r.range(anchors.len())]);
            }
            let x = f64::from(u32::try_from(r.next_u64() % 1000).unwrap_or(0));
            let y = f64::from(u32::try_from(r.next_u64() % 1000).unwrap_or(0));
            ConnectorEndpoint::Free {
                pos: Vec2::new(x, y),
            }
        };
        let (start, end) = (pick_ep(rng), pick_ep(rng));
        let label = (rng.range(3) == 0).then_some("edge");
        make_connector(&id.0, start, end, &self.next_z(), label)
    }

    pub fn make_ink(&mut self, rng: &mut SplitMix64, parent: Option<NodeId>) -> Node {
        let id = self.alloc_id();
        let x = f64::from(u32::try_from(rng.next_u64() % 800).unwrap_or(0));
        let y = f64::from(u32::try_from(rng.next_u64() % 800).unwrap_or(0));
        let has_ocr = rng.range(2) == 0;
        let mut stroke = InkStroke::new(
            Vec2::new(x, y),
            1_000,
            Oklch::new(0.2, 0.0, 0.0, 1.0),
            3.0,
            vec![
                InkPointDelta::new(0.0, 0.0, 0, 0.5, 0.0, 0.0),
                InkPointDelta::new(24.0, 8.0, 16, 0.7, 0.1, 0.0),
            ],
        );
        if has_ocr {
            stroke.ocr_text = Some(format!("handwriting {}", self.local_node_seq));
            stroke.ocr_confidence = Some(0.91);
            stroke.ocr_lang = Some("en-US".to_owned());
            stroke.ocr_updated_at_ms = Some(2_000);
        }
        let node = Node::new(
            id,
            Rect::new(x, y, 80.0, 24.0),
            self.next_z(),
            NodeKind::Ink(stroke),
        );
        if let Some(p) = parent {
            node.with_parent(p)
        } else {
            node
        }
    }

    pub fn make_widget(&mut self, rng: &mut SplitMix64, parent: Option<NodeId>) -> Node {
        let id = self.alloc_id();
        let x = f64::from(u32::try_from(rng.next_u64() % 800).unwrap_or(0));
        let y = f64::from(u32::try_from(rng.next_u64() % 800).unwrap_or(0));
        let has_error = rng.range(4) == 0;
        let node = Node::new(
            id,
            Rect::new(x, y, 280.0, 180.0),
            self.next_z(),
            NodeKind::Widget {
                bundle_id: "ai.timer".to_owned(),
                state_json: format!(r#"{{"step":{}}}"#, self.local_node_seq),
                title: Some(format!("Widget {}", self.local_node_seq)),
                html: Some("<div>ok</div>".to_owned()),
                snapshot_data_url: (rng.range(2) == 0)
                    .then(|| "data:image/png;base64,iVBORw0KGgo=".to_owned()),
                summary: Some("ready".to_owned()),
                error_message: has_error.then(|| "timeout".to_owned()),
            },
        );
        if let Some(p) = parent {
            node.with_parent(p)
        } else {
            node
        }
    }

    pub fn make_media(&mut self, rng: &mut SplitMix64, parent: Option<NodeId>) -> Node {
        let id = self.alloc_id();
        let x = f64::from(u32::try_from(rng.next_u64() % 800).unwrap_or(0));
        let y = f64::from(u32::try_from(rng.next_u64() % 800).unwrap_or(0));
        let blob = BlobHash(format!(
            "{:016x}{:016x}{:016x}{:016x}",
            rng.next_u64(),
            rng.next_u64(),
            rng.next_u64(),
            rng.next_u64()
        ));
        let source = if rng.range(2) == 0 {
            let mimes = ["image/png", "image/jpeg", "image/webp"];
            MediaSource::Image {
                blob,
                mime: mimes[rng.range(mimes.len())].to_owned(),
            }
        } else {
            MediaSource::PdfPage {
                blob,
                page_index: u32::try_from(rng.range(16)).unwrap_or(0),
            }
        };
        let node = Node::new(
            id,
            Rect::new(x, y, 240.0, 180.0),
            self.next_z(),
            NodeKind::media(source, rng.range(2) == 0),
        );
        if let Some(p) = parent {
            node.with_parent(p)
        } else {
            node
        }
    }

    pub fn submit(&mut self, patch: AtomicPatch, record_undo: bool) {
        if record_undo {
            self.undo.record(&patch);
        }
        let _ = self.client.queue_local_patch(patch);
        if self.online {
            self.in_flight_to_server.extend(self.client.drain_outbox());
        }
    }

    pub fn toggle_connection(&mut self) {
        if self.online {
            self.online = false;
            self.inbox.clear();
            self.in_flight_to_server.clear();
            self.client.on_disconnected();
        } else {
            self.online = true;
            self.client.on_connected();
            self.in_flight_to_server.extend(self.client.drain_outbox());
        }
    }

    pub fn edit_text_random(
        &mut self,
        ids: &[NodeId],
        rng: &mut SplitMix64,
        fallback_key: &str,
        snippets: &[&str],
        allow_delete: bool,
    ) {
        let key = ids
            .get(rng.range(ids.len()))
            .map_or(fallback_key, |id| id.0.as_str());
        let len_utf16: usize = self
            .client
            .text
            .get_text(key)
            .chars()
            .map(char::len_utf16)
            .sum();
        let start = rng.range(len_utf16.saturating_add(1));
        let del = if allow_delete && len_utf16 > start && rng.range(3) == 0 {
            rng.range((len_utf16 - start).min(4).saturating_add(1))
        } else {
            0
        };
        let insert = snippets[rng.range(snippets.len())];
        let _ = self.client.apply_local_text_splice(
            key,
            &Utf16Splice {
                utf16_start: start,
                utf16_delete_len: del,
                insert_text: insert.to_owned(),
            },
        );
        if self.online {
            self.in_flight_to_server.extend(self.client.drain_outbox());
        }
    }

    pub fn edit_delete(&mut self, ids: &[NodeId], rng: &mut SplitMix64, record_undo: bool) {
        if let Some(id) = ids.get(rng.range(ids.len())).cloned()
            && let Some(orig) = self.client.view_doc.nodes.get(&id).cloned()
        {
            if self.last_created_unacked.as_ref() == Some(&id) {
                self.last_created_unacked = None;
            }
            self.submit(
                AtomicPatch::new(vec![NodeOp::Remove(id)], vec![NodeOp::Upsert(orig)], None),
                record_undo,
            );
        }
    }

    pub fn edit_reparent(&mut self, ids: &[NodeId], rng: &mut SplitMix64, record_undo: bool) {
        let (ci, pi) = (rng.range(ids.len()), rng.range(ids.len()));
        if ci != pi
            && let (Some(cid), Some(pid)) = (ids.get(ci), ids.get(pi))
            && let Some(orig) = self.client.view_doc.nodes.get(cid).cloned()
        {
            let mut next = orig.clone();
            next.parent = Some(pid.clone());
            self.submit(
                AtomicPatch::new(vec![NodeOp::Upsert(next)], vec![NodeOp::Upsert(orig)], None),
                record_undo,
            );
        }
    }
}

pub struct SimCluster {
    pub board_id: BoardId,
    pub server: SyncServerState,
    pub peers: Vec<SimPeer>,
    pub rng: SplitMix64,
    pub turns: Vec<AgentTurnId>,
    pub turn_counter: u64,
    pub undo_seq: u64,
}

impl SimCluster {
    pub fn new(board_id: BoardId, seed: u64, peer_specs: &[(&str, bool)]) -> Self {
        let server = SyncServerState::new(board_id.clone());
        let peers = peer_specs
            .iter()
            .map(|&(name, is_agent)| SimPeer::new(&board_id, name, is_agent))
            .collect();
        Self {
            board_id,
            server,
            peers,
            rng: SplitMix64::new(seed),
            turns: Vec::new(),
            turn_counter: 0,
            undo_seq: 1,
        }
    }

    pub fn route_to_server(&mut self, sender_idx: usize, msg: SyncClientMsg) {
        match msg {
            SyncClientMsg::Hello { last_seen_seq, .. } => {
                let replies = self.server.handle_hello(last_seen_seq);
                if let Some(p) = self.peers.get_mut(sender_idx)
                    && p.online
                {
                    p.inbox.extend(replies);
                }
            }
            SyncClientMsg::PushPatch { op_id, patch } => {
                match self.server.handle_push(op_id, patch) {
                    PushOutcome::Broadcast(bcast) => {
                        for peer in self.peers.iter_mut().filter(|p| p.online) {
                            peer.inbox.push(bcast.clone());
                        }
                    }
                    PushOutcome::IdempotentAck(reply) | PushOutcome::Rejected(reply) => {
                        if let Some(p) = self.peers.get_mut(sender_idx)
                            && p.online
                        {
                            p.inbox.push(reply);
                        }
                    }
                }
            }
            SyncClientMsg::TextUpdate {
                update_b64,
                agent_turn,
            } => {
                let sender_id = self.peers.get(sender_idx).map_or_else(
                    || ClientId("unknown".to_owned()),
                    |p| p.client.client_id.clone(),
                );
                if let Ok(Some(bcast)) = self
                    .server
                    .handle_text_update(sender_id, update_b64, agent_turn)
                {
                    for peer in self.peers.iter_mut().filter(|p| p.online) {
                        peer.inbox.push(bcast.clone());
                    }
                }
            }
            SyncClientMsg::Presence { .. } => {}
        }
    }

    pub fn deliver_one_to_server(&mut self, sender_idx: usize, chaos_drop_dup: bool) {
        let Some(sender) = self.peers.get_mut(sender_idx) else {
            return;
        };
        if sender.in_flight_to_server.is_empty() {
            return;
        }
        let msg_idx = self.rng.range(sender.in_flight_to_server.len());
        let msg = sender.in_flight_to_server.remove(msg_idx);
        if chaos_drop_dup {
            if self.rng.range(10) == 0 {
                sender.in_flight_to_server.push(msg.clone());
            }
            if self.rng.range(10) == 0 {
                return;
            }
        }
        self.route_to_server(sender_idx, msg);
    }

    pub fn deliver_one_to_client(&mut self, peer_idx: usize, seed: u64, check_flicker: bool) {
        let Some(peer) = self.peers.get_mut(peer_idx) else {
            return;
        };
        if !peer.online || peer.inbox.is_empty() {
            return;
        }
        let msg_idx = self.rng.range(peer.inbox.len());
        let msg = peer.inbox.remove(msg_idx);

        let is_unrelated_remote = matches!(
            &msg,
            SyncServerMsg::Committed { op_id, .. } if op_id.client != peer.client.client_id
        );
        let tracked = peer.last_created_unacked.clone();
        let had_tracked_before = tracked
            .as_ref()
            .is_some_and(|id| peer.client.view_doc.nodes.contains_key(id));

        let _ = peer.client.receive_server_msg(msg);

        if check_flicker
            && is_unrelated_remote
            && had_tracked_before
            && peer.client.pending_count() > 0
            && let Some(id) = &tracked
        {
            assert!(
                peer.client.view_doc.nodes.contains_key(id),
                "DST seed {seed}: flicker detected on un-ACKed node {}",
                id.0
            );
        }
    }

    pub fn undo_random_agent_turn(&mut self) {
        if self.turns.is_empty() {
            return;
        }
        let idx = self.rng.range(self.turns.len());
        let turn = self.turns.remove(idx);
        let op = OpId {
            client: ClientId("undo-actor".to_owned()),
            seq: self.undo_seq,
        };
        self.undo_seq += 1;
        if let PushOutcome::Broadcast(b) = self.server.undo_agent_turn(op, &turn) {
            for p in self.peers.iter_mut().filter(|p| p.online) {
                p.inbox.push(b.clone());
            }
        }
    }

    pub fn restart_server_from_persisted(&mut self) {
        let txt = self.server.text.export_snapshot();
        self.server = SyncServerState::from_persisted(
            self.board_id.clone(),
            self.server.server_seq,
            self.server.doc.nodes.values().cloned().collect(),
            self.server.op_log().to_vec(),
            (!txt.is_empty()).then_some(txt.as_slice()),
        );
    }

    pub fn check_all_invariants(&self, seed: u64) {
        assert!(
            self.server.doc.check_invariants().is_ok(),
            "DST seed {seed}: server invariant violation: {:?}",
            self.server.doc.check_invariants()
        );
        for peer in &self.peers {
            assert!(
                peer.client.server_doc.check_invariants().is_ok(),
                "DST seed {seed}: client {} server_doc violation",
                peer.client.client_id.0
            );
            assert!(
                peer.client.view_doc.check_invariants().is_ok(),
                "DST seed {seed}: client {} view_doc violation",
                peer.client.client_id.0
            );
        }
    }

    pub fn drain_all(&mut self) {
        for peer in &mut self.peers {
            peer.online = true;
            peer.inbox.clear();
            peer.in_flight_to_server.clear();
            peer.client.on_connected();
            peer.in_flight_to_server.extend(peer.client.drain_outbox());
        }
        for _ in 0..16 {
            let mut moved = false;
            for idx in 0..self.peers.len() {
                while let Some(msg) = self.peers.get_mut(idx).and_then(|p| {
                    (!p.in_flight_to_server.is_empty()).then(|| p.in_flight_to_server.remove(0))
                }) {
                    moved = true;
                    self.route_to_server(idx, msg);
                }
            }
            for peer in &mut self.peers {
                while !peer.inbox.is_empty() {
                    moved = true;
                    let msg = peer.inbox.remove(0);
                    let _ = peer.client.receive_server_msg(msg);
                }
            }
            if !moved {
                break;
            }
        }
    }

    pub fn assert_converged(&self, seed: u64, check_canv1_late_join: bool) {
        self.check_all_invariants(seed);
        if check_canv1_late_join {
            let bytes = encode_snapshot_bin(&self.server.snapshot_msg()).unwrap();
            let snap_msg = decode_snapshot_bin(&bytes).unwrap();
            let mut late = SyncClient::new(
                self.board_id.clone(),
                ClientId("canv1-late".to_owned()),
                "Late".to_owned(),
                false,
            );
            let _ = late.receive_server_msg(snap_msg);
            assert_eq!(late.view_doc.nodes, self.server.doc.nodes);
            assert_eq!(late.text.all_texts(), self.server.text.all_texts());
        }
        let server_hash = self.server.doc.canonical_hash();
        for peer in &self.peers {
            assert_eq!(
                peer.client.pending_count(),
                0,
                "DST seed {seed}: peer {} still had pending ops",
                peer.client.client_id.0
            );
            assert_eq!(
                peer.client.view_doc.canonical_hash(),
                server_hash,
                "DST seed {seed}: peer {} diverged from server canonical hash",
                peer.client.client_id.0
            );
            assert_eq!(
                peer.client.view_doc.nodes, self.server.doc.nodes,
                "DST seed {seed}: peer {} nodes differ from server",
                peer.client.client_id.0
            );
            assert_eq!(
                peer.client.text.all_texts(),
                self.server.text.all_texts(),
                "DST seed {seed}: peer {} Loro text CRDT diverged from server",
                peer.client.client_id.0
            );
        }
    }
}
