use crate::{PushOutcome, SyncClient, SyncServerState, TextCrdt, UndoStack};
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    AgentTurnId, AtomicPatch, BlobHash, BoardId, ClientId, ConnectorCap, ConnectorEndpoint,
    InkPointDelta, InkStroke, MediaSource, Node, NodeId, NodeKind, NodeOp, SyncClientMsg,
    SyncServerMsg,
};
use std::collections::BTreeMap;

/// Deterministic `SplitMix64` PRNG (zero external dependencies, reproducible from one `u64` seed).
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Self(seed)
    }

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

struct SimPeer {
    client: SyncClient,
    undo: UndoStack,
    online: bool,
    local_node_seq: u64,
    inbox: Vec<SyncServerMsg>,
    in_flight_to_server: Vec<SyncClientMsg>,
    last_created_unacked: Option<NodeId>,
}

impl SimPeer {
    fn new(board_id: &BoardId, name: &str, is_agent: bool) -> Self {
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

    fn alloc_id(&mut self) -> NodeId {
        let seq = self.local_node_seq;
        self.local_node_seq = self.local_node_seq.saturating_add(1);
        NodeId(format!("n-{}-{seq}", self.client.client_id.0))
    }

    fn make_card(&mut self, rng: &mut Rng, parent: Option<NodeId>) -> Node {
        let id = self.alloc_id();
        let x = f64::from(u32::try_from(rng.next_u64() % 1000).unwrap_or(0));
        let y = f64::from(u32::try_from(rng.next_u64() % 1000).unwrap_or(0));
        Node {
            id: id.clone(),
            parent,
            bounds: Rect::new(x, y, 160.0, 90.0),
            rotation_rad: 0.0,
            z_order: format!("a{:06}", self.local_node_seq),
            kind: NodeKind::Card {
                text_key: id.0,
                fill: Oklch::new(0.7, 0.05, 220.0, 1.0),
                style: canvas_schema::CardStyle::default(),
            },
            extra: BTreeMap::new(),
        }
    }

    fn make_group_or_section(&mut self, rng: &mut Rng, is_section: bool) -> Node {
        let id = self.alloc_id();
        let x = f64::from(u32::try_from(rng.next_u64() % 900).unwrap_or(0));
        let y = f64::from(u32::try_from(rng.next_u64() % 900).unwrap_or(0));
        Node {
            id,
            parent: None,
            bounds: Rect::new(x, y, 320.0, 240.0),
            rotation_rad: 0.0,
            z_order: format!("a{:06}", self.local_node_seq),
            kind: if is_section {
                NodeKind::Section {
                    title: format!("Section {}", self.local_node_seq),
                    fill: Oklch::new(0.92, 0.02, 250.0, 0.25),
                }
            } else {
                NodeKind::Group
            },
            extra: BTreeMap::new(),
        }
    }

    fn make_connector(&mut self, rng: &mut Rng, ids: &[NodeId]) -> Node {
        let id = self.alloc_id();
        let pick_ep = |r: &mut Rng| -> ConnectorEndpoint {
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
                let anchor = anchors
                    .get(r.range(anchors.len()))
                    .copied()
                    .unwrap_or(Vec2::new(0.5, 0.5));
                return ConnectorEndpoint::Bound {
                    node_id: target,
                    anchor,
                };
            }
            let x = f64::from(u32::try_from(r.next_u64() % 1000).unwrap_or(0));
            let y = f64::from(u32::try_from(r.next_u64() % 1000).unwrap_or(0));
            ConnectorEndpoint::Free {
                pos: Vec2::new(x, y),
            }
        };
        let start = pick_ep(rng);
        let end = pick_ep(rng);
        Node {
            id,
            parent: None,
            bounds: Rect::new(0.0, 0.0, 100.0, 100.0),
            rotation_rad: 0.0,
            z_order: format!("a{:06}", self.local_node_seq),
            kind: NodeKind::Connector {
                start,
                end,
                color: Oklch::new(0.54, 0.0, 0.0, 1.0),
                width: 2.5,
                start_cap: ConnectorCap::None,
                end_cap: ConnectorCap::Arrow,
                label: if rng.range(3) == 0 {
                    Some("edge".to_owned())
                } else {
                    None
                },
            },
            extra: BTreeMap::new(),
        }
    }

    fn make_ink(&mut self, rng: &mut Rng, parent: Option<NodeId>) -> Node {
        let id = self.alloc_id();
        let x = f64::from(u32::try_from(rng.next_u64() % 800).unwrap_or(0));
        let y = f64::from(u32::try_from(rng.next_u64() % 800).unwrap_or(0));
        let has_ocr = rng.range(2) == 0;
        Node {
            id,
            parent,
            bounds: Rect::new(x, y, 80.0, 24.0),
            rotation_rad: 0.0,
            z_order: format!("a{:06}", self.local_node_seq),
            kind: NodeKind::Ink(InkStroke {
                origin: Vec2::new(x, y),
                created_at_ms: 1_000,
                color: Oklch::new(0.2, 0.0, 0.0, 1.0),
                base_width: 3.0,
                points: vec![
                    InkPointDelta {
                        dx: 0.0,
                        dy: 0.0,
                        dt_ms: 0,
                        pressure: 0.5,
                        tilt_x: 0.0,
                        tilt_y: 0.0,
                    },
                    InkPointDelta {
                        dx: 24.0,
                        dy: 8.0,
                        dt_ms: 16,
                        pressure: 0.7,
                        tilt_x: 0.1,
                        tilt_y: 0.0,
                    },
                ],
                ocr_text: has_ocr.then(|| format!("handwriting {}", self.local_node_seq)),
                ocr_confidence: has_ocr.then_some(0.91),
                ocr_lang: has_ocr.then(|| "en-US".to_owned()),
                ocr_updated_at_ms: has_ocr.then_some(2_000),
            }),
            extra: BTreeMap::new(),
        }
    }

    fn make_widget(&mut self, rng: &mut Rng, parent: Option<NodeId>) -> Node {
        let id = self.alloc_id();
        let x = f64::from(u32::try_from(rng.next_u64() % 800).unwrap_or(0));
        let y = f64::from(u32::try_from(rng.next_u64() % 800).unwrap_or(0));
        let has_error = rng.range(4) == 0;
        Node {
            id,
            parent,
            bounds: Rect::new(x, y, 280.0, 180.0),
            rotation_rad: 0.0,
            z_order: format!("a{:06}", self.local_node_seq),
            kind: NodeKind::Widget {
                bundle_id: "ai.timer".to_owned(),
                state_json: format!(r#"{{"step":{}}}"#, self.local_node_seq),
                title: Some(format!("Widget {}", self.local_node_seq)),
                html: Some("<div>ok</div>".to_owned()),
                snapshot_data_url: (rng.range(2) == 0)
                    .then(|| "data:image/png;base64,iVBORw0KGgo=".to_owned()),
                summary: Some("ready".to_owned()),
                error_message: has_error.then(|| "timeout".to_owned()),
            },
            extra: BTreeMap::new(),
        }
    }

    fn make_media(&mut self, rng: &mut Rng, parent: Option<NodeId>) -> Node {
        let id = self.alloc_id();
        let x = f64::from(u32::try_from(rng.next_u64() % 800).unwrap_or(0));
        let y = f64::from(u32::try_from(rng.next_u64() % 800).unwrap_or(0));
        let h0 = rng.next_u64();
        let h1 = rng.next_u64();
        let h2 = rng.next_u64();
        let h3 = rng.next_u64();
        let blob = BlobHash(format!("{h0:016x}{h1:016x}{h2:016x}{h3:016x}"));
        let source = if rng.range(2) == 0 {
            let mimes = ["image/png", "image/jpeg", "image/webp"];
            let mime = mimes
                .get(rng.range(mimes.len()))
                .copied()
                .unwrap_or("image/png");
            MediaSource::Image {
                blob,
                mime: mime.to_owned(),
            }
        } else {
            MediaSource::PdfPage {
                blob,
                page_index: u32::try_from(rng.range(16)).unwrap_or(0),
            }
        };
        Node {
            id,
            parent,
            bounds: Rect::new(x, y, 240.0, 180.0),
            rotation_rad: 0.0,
            z_order: format!("a{:06}", self.local_node_seq),
            kind: NodeKind::Media {
                source,
                is_locked: rng.range(2) == 0,
            },
            extra: BTreeMap::new(),
        }
    }

    fn submit(&mut self, patch: AtomicPatch, record_undo: bool) {
        if record_undo {
            self.undo.record(&patch);
        }
        let _ = self.client.queue_local_patch(patch);
        if self.online {
            self.in_flight_to_server.extend(self.client.drain_outbox());
        }
    }

    fn toggle_connection(&mut self) {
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
}

fn edit_create(peer: &mut SimPeer, ids: &[NodeId], rng: &mut Rng, turn_counter: &mut u64) {
    let parent = if !ids.is_empty() && rng.range(3) == 0 {
        ids.get(rng.range(ids.len())).cloned()
    } else {
        None
    };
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
    let turn = if peer.client.is_agent {
        *turn_counter += 1;
        Some(AgentTurnId(format!("turn-{turn_counter}")))
    } else {
        None
    };
    peer.last_created_unacked = Some(id.clone());
    peer.submit(
        AtomicPatch {
            ops: vec![NodeOp::Upsert(node)],
            inverse: vec![NodeOp::Remove(id)],
            agent_turn: turn,
        },
        true,
    );
}

fn edit_translate(peer: &mut SimPeer, ids: &[NodeId], rng: &mut Rng) {
    if let Some(id) = ids.get(rng.range(ids.len())).cloned()
        && let Some(orig) = peer.client.view_doc.nodes.get(&id).cloned()
    {
        let mut moved = orig.clone();
        moved.bounds.x += 12.0;
        moved.bounds.y -= 7.0;
        peer.submit(
            AtomicPatch {
                ops: vec![NodeOp::Upsert(moved)],
                inverse: vec![NodeOp::Upsert(orig)],
                agent_turn: None,
            },
            true,
        );
    }
}

fn edit_delete(peer: &mut SimPeer, ids: &[NodeId], rng: &mut Rng) {
    if let Some(id) = ids.get(rng.range(ids.len())).cloned()
        && let Some(orig) = peer.client.view_doc.nodes.get(&id).cloned()
    {
        if peer.last_created_unacked.as_ref() == Some(&id) {
            peer.last_created_unacked = None;
        }
        peer.submit(
            AtomicPatch {
                ops: vec![NodeOp::Remove(id)],
                inverse: vec![NodeOp::Upsert(orig)],
                agent_turn: None,
            },
            true,
        );
    }
}

fn edit_reparent(peer: &mut SimPeer, ids: &[NodeId], rng: &mut Rng) {
    let child_idx = rng.range(ids.len());
    let parent_idx = rng.range(ids.len());
    if child_idx != parent_idx
        && let (Some(cid), Some(pid)) = (ids.get(child_idx), ids.get(parent_idx))
        && let Some(orig) = peer.client.view_doc.nodes.get(cid).cloned()
    {
        let mut reparented = orig.clone();
        reparented.parent = Some(pid.clone());
        peer.submit(
            AtomicPatch {
                ops: vec![NodeOp::Upsert(reparented)],
                inverse: vec![NodeOp::Upsert(orig)],
                agent_turn: None,
            },
            true,
        );
    }
}

fn edit_text(peer: &mut SimPeer, ids: &[NodeId], rng: &mut Rng) {
    let key = ids
        .get(rng.range(ids.len()))
        .map_or("shared-card", |id| id.0.as_str());
    let cur = peer.client.text.get_text(key);
    let len_utf16: usize = cur.chars().map(char::len_utf16).sum();
    let start = rng.range(len_utf16.saturating_add(1));
    let del = if len_utf16 > start && rng.range(3) == 0 {
        rng.range((len_utf16 - start).min(4).saturating_add(1))
    } else {
        0
    };
    let snippets = ["hello ", "$x^2$ ", "# Title\n", "world", "α+β", ""];
    let insert = snippets
        .get(rng.range(snippets.len()))
        .copied()
        .unwrap_or("x");
    let _ = peer.client.apply_local_text_splice(
        key,
        &crate::Utf16Splice {
            utf16_start: start,
            utf16_delete_len: del,
            insert_text: insert.to_owned(),
        },
    );
    if peer.online {
        peer.in_flight_to_server.extend(peer.client.drain_outbox());
    }
}

fn edit_widget_or_ocr(peer: &mut SimPeer, ids: &[NodeId], rng: &mut Rng) {
    let Some(id) = ids.get(rng.range(ids.len())).cloned() else {
        return;
    };
    let Some(orig) = peer.client.view_doc.nodes.get(&id).cloned() else {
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
            _ => {
                *error_message = Some(format!("err-{seq}"));
            }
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
        AtomicPatch {
            ops: vec![NodeOp::Upsert(updated)],
            inverse: vec![NodeOp::Upsert(orig)],
            agent_turn: None,
        },
        false,
    );
}

fn edit_media_lock(peer: &mut SimPeer, rng: &mut Rng) {
    let media_ids: Vec<NodeId> = peer
        .client
        .view_doc
        .nodes
        .values()
        .filter(|n| matches!(n.kind, NodeKind::Media { .. }))
        .map(|n| n.id.clone())
        .collect();
    let Some(id) = media_ids.get(rng.range(media_ids.len())).cloned() else {
        return;
    };
    let Some(orig) = peer.client.view_doc.nodes.get(&id).cloned() else {
        return;
    };
    let mut updated = orig.clone();
    if let NodeKind::Media { is_locked, .. } = &mut updated.kind {
        *is_locked = !*is_locked;
    }
    peer.submit(
        AtomicPatch {
            ops: vec![NodeOp::Upsert(updated)],
            inverse: vec![NodeOp::Upsert(orig)],
            agent_turn: None,
        },
        true,
    );
}

fn apply_random_edit(peer: &mut SimPeer, rng: &mut Rng, turn_counter: &mut u64) {
    let ids: Vec<NodeId> = peer.client.view_doc.nodes.keys().cloned().collect();
    match rng.range(11) {
        0 | 1 => edit_create(peer, &ids, rng, turn_counter),
        2 if !ids.is_empty() => edit_translate(peer, &ids, rng),
        3 if !ids.is_empty() => edit_delete(peer, &ids, rng),
        4 if ids.len() >= 2 => edit_reparent(peer, &ids, rng),
        5 | 6 => edit_text(peer, &ids, rng),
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

fn route_to_server(
    server: &mut SyncServerState,
    peers: &mut [SimPeer],
    sender_idx: usize,
    msg: SyncClientMsg,
) {
    match msg {
        SyncClientMsg::Hello { last_seen_seq, .. } => {
            let replies = server.handle_hello(last_seen_seq);
            if let Some(p) = peers.get_mut(sender_idx)
                && p.online
            {
                p.inbox.extend(replies);
            }
        }
        SyncClientMsg::PushPatch { op_id, patch } => match server.handle_push(op_id, patch) {
            PushOutcome::Broadcast(bcast) => {
                for peer in peers.iter_mut() {
                    if peer.online {
                        peer.inbox.push(bcast.clone());
                    }
                }
            }
            PushOutcome::IdempotentAck(reply) | PushOutcome::Rejected(reply) => {
                if let Some(p) = peers.get_mut(sender_idx)
                    && p.online
                {
                    p.inbox.push(reply);
                }
            }
        },
        SyncClientMsg::TextUpdate {
            update_b64,
            agent_turn,
        } => {
            let sender_id = peers.get(sender_idx).map_or_else(
                || ClientId("unknown".to_owned()),
                |p| p.client.client_id.clone(),
            );
            if let Ok(Some(bcast)) = server.handle_text_update(sender_id, update_b64, agent_turn) {
                for peer in peers.iter_mut() {
                    if peer.online {
                        peer.inbox.push(bcast.clone());
                    }
                }
            }
        }
        SyncClientMsg::Presence { .. } => {}
    }
}

fn deliver_one_to_server(
    server: &mut SyncServerState,
    peers: &mut [SimPeer],
    sender_idx: usize,
    rng: &mut Rng,
) {
    let Some(sender) = peers.get_mut(sender_idx) else {
        return;
    };
    if sender.in_flight_to_server.is_empty() {
        return;
    }
    let msg_idx = rng.range(sender.in_flight_to_server.len());
    let msg = sender.in_flight_to_server.remove(msg_idx);
    if rng.range(10) == 0 {
        sender.in_flight_to_server.push(msg.clone());
    }
    if rng.range(10) == 0 {
        return;
    }
    route_to_server(server, peers, sender_idx, msg);
}

fn deliver_one_to_client(peer: &mut SimPeer, rng: &mut Rng, seed: u64) {
    if !peer.online || peer.inbox.is_empty() {
        return;
    }
    let msg_idx = rng.range(peer.inbox.len());
    let msg = peer.inbox.remove(msg_idx);

    let is_unrelated_remote = match &msg {
        SyncServerMsg::Committed { op_id, .. } => op_id.client != peer.client.client_id,
        _ => false,
    };
    let tracked = peer.last_created_unacked.clone();
    let had_tracked_before = tracked
        .as_ref()
        .is_some_and(|id| peer.client.view_doc.nodes.contains_key(id));

    let _ = peer.client.receive_server_msg(msg);

    if is_unrelated_remote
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

fn check_all_invariants(server: &SyncServerState, peers: &[SimPeer], seed: u64) {
    assert!(
        server.doc.check_invariants().is_ok(),
        "DST seed {seed}: server invariant violation: {:?}",
        server.doc.check_invariants()
    );
    for peer in peers {
        assert!(
            peer.client.server_doc.check_invariants().is_ok(),
            "DST seed {seed}: client {} server_doc violation",
            peer.client.client_id.0,
        );
        assert!(
            peer.client.view_doc.check_invariants().is_ok(),
            "DST seed {seed}: client {} view_doc violation",
            peer.client.client_id.0,
        );
    }
}

fn drain_all_peers(server: &mut SyncServerState, peers: &mut [SimPeer]) {
    for peer in peers.iter_mut() {
        peer.online = true;
        peer.inbox.clear();
        peer.in_flight_to_server.clear();
        peer.client.on_connected();
        peer.in_flight_to_server.extend(peer.client.drain_outbox());
    }
    for _ in 0..16 {
        let mut moved = false;
        for idx in 0..peers.len() {
            while let Some(msg) = peers.get_mut(idx).and_then(|p| {
                if p.in_flight_to_server.is_empty() {
                    None
                } else {
                    Some(p.in_flight_to_server.remove(0))
                }
            }) {
                moved = true;
                route_to_server(server, peers, idx, msg);
            }
        }
        for peer in peers.iter_mut() {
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

fn assert_converged(server: &SyncServerState, peers: &[SimPeer], seed: u64) {
    check_all_invariants(server, peers, seed);
    let server_hash = server.doc.canonical_hash();
    for peer in peers {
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
            peer.client.view_doc.nodes, server.doc.nodes,
            "DST seed {seed}: peer {} nodes differ from server",
            peer.client.client_id.0
        );
        assert_eq!(
            peer.client.text.all_texts(),
            server.text.all_texts(),
            "DST seed {seed}: peer {} Loro text CRDT diverged from server",
            peer.client.client_id.0
        );
    }
}

fn run_chaos_seed(seed: u64, steps: usize) {
    let mut rng = Rng::new(seed);
    let board_id = BoardId(format!("dst-{seed}"));
    let mut server = SyncServerState::new(board_id.clone());
    let mut peers = vec![
        SimPeer::new(&board_id, "web", false),
        SimPeer::new(&board_id, "ipad", false),
        SimPeer::new(&board_id, "desktop", false),
        SimPeer::new(&board_id, "ai", true),
    ];
    let mut turn_counter = 0_u64;

    for _ in 0..steps {
        let peer_idx = rng.range(peers.len());
        match rng.range(10) {
            0..=3 => {
                if let Some(peer) = peers.get_mut(peer_idx) {
                    apply_random_edit(peer, &mut rng, &mut turn_counter);
                }
            }
            4..=6 => deliver_one_to_server(&mut server, &mut peers, peer_idx, &mut rng),
            7..=8 => {
                if let Some(peer) = peers.get_mut(peer_idx) {
                    deliver_one_to_client(peer, &mut rng, seed);
                }
            }
            _ => {
                if let Some(peer) = peers.get_mut(peer_idx) {
                    peer.toggle_connection();
                }
            }
        }
        check_all_invariants(&server, &peers, seed);
    }

    drain_all_peers(&mut server, &mut peers);
    assert_converged(&server, &peers, seed);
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
    let mut rng = Rng::new(99);

    let card1 = ai.make_card(&mut rng, None);
    let card2 = ai.make_card(&mut rng, Some(card1.id.clone()));
    let _ = server.handle_push(
        canvas_schema::OpId {
            client: ClientId("ai".to_owned()),
            seq: 1,
        },
        AtomicPatch {
            ops: vec![NodeOp::Upsert(card1.clone())],
            inverse: vec![NodeOp::Remove(card1.id.clone())],
            agent_turn: Some(turn.clone()),
        },
    );
    let _ = server.handle_push(
        canvas_schema::OpId {
            client: ClientId("ai".to_owned()),
            seq: 2,
        },
        AtomicPatch {
            ops: vec![NodeOp::Upsert(card2.clone())],
            inverse: vec![NodeOp::Remove(card2.id.clone())],
            agent_turn: Some(turn.clone()),
        },
    );
    assert_eq!(server.doc.nodes.len(), 2);

    let outcome = server.undo_agent_turn(
        canvas_schema::OpId {
            client: ClientId("web".to_owned()),
            seq: 1,
        },
        &turn,
    );
    assert!(matches!(outcome, PushOutcome::Broadcast(_)));
    if let PushOutcome::Broadcast(msg) = outcome {
        // Verify JSON wire round-trip for every SyncServerMsg including NodeOp::Remove!
        let encoded = serde_json::to_string(&msg).unwrap();
        let decoded: SyncServerMsg = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, msg);
    }
    assert!(server.doc.nodes.is_empty());
    assert!(server.doc.check_invariants().is_ok());
}
