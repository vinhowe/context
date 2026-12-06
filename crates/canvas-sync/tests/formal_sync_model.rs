//! Exhaustive `stateright` BFS model checking over the real `canvas-sync` state machines
//! (`SyncServerState`, `SyncClient`, `BoardDoc`, `LoroTextCrdt`, `UndoStack`, `CANV1` codec).

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use canvas_schema::{
    AtomicPatch, BoardId, ClientId, Node, NodeId, NodeOp, OpId, SyncClientMsg, SyncServerMsg,
};
use canvas_sync::{
    PushOutcome, SyncClient, SyncServerState, TextCrdt, UndoStack, Utf16Splice,
    decode_snapshot_bin, encode_snapshot_bin,
};
use stateright::{Checker, Model, Property};
use std::collections::BTreeSet;
use std::hash::{Hash, Hasher};

fn card(id: &str, x: f64, parent: Option<&str>) -> NodeOp {
    let p = parent.map_or_else(|| "null".into(), |s| format!(r#""{s}""#));
    let j = format!(
        r#"{{"id":"{id}","parent":{p},"bounds":{{"x":{x},"y":0,"width":120,"height":80}},"rotation_rad":0,"z_order":"a-{id}","kind":{{"type":"card","text_key":"{id}","fill":{{"l":0.95,"c":0,"h":0,"a":1}}}}}}"#
    );
    serde_json::from_str::<Node>(&j)
        .map_or_else(|_| NodeOp::Remove(NodeId(id.into())), NodeOp::Upsert)
}

fn conn(id: &str, s: &str, e: &str) -> NodeOp {
    let j = format!(
        r#"{{"id":"{id}","parent":null,"bounds":{{"x":0,"y":0,"width":100,"height":40}},"rotation_rad":0,"z_order":"z-{id}","kind":{{"type":"connector","start":{{"kind":"bound","node_id":"{s}","anchor":{{"x":1,"y":0.5}},"mode":"fixed"}},"end":{{"kind":"bound","node_id":"{e}","anchor":{{"x":0,"y":0.5}},"mode":"fixed"}},"color":{{"l":0.5,"c":0,"h":0,"a":1}}}}}}"#
    );
    serde_json::from_str::<Node>(&j)
        .map_or_else(|_| NodeOp::Remove(NodeId(id.into())), NodeOp::Upsert)
}

fn patch(ops: Vec<NodeOp>, inverse: Vec<NodeOp>) -> AtomicPatch {
    AtomicPatch {
        ops,
        inverse,
        agent_turn: None,
    }
}

/// Canonical sorted JSON wire frame bag (collapses `N!` permutations & checks wire serde).
fn bag_push<T: serde::Serialize>(bag: &mut Vec<String>, msg: &T, uniq: bool) {
    if let Ok(w) = serde_json::to_string(msg)
        && !(uniq && bag.binary_search(&w).is_ok())
    {
        bag.insert(bag.partition_point(|s| s < &w), w);
    }
}

fn bag_take<T: serde::de::DeserializeOwned>(
    bag: &mut Vec<String>,
    m: usize,
    dup: bool,
    b: &mut u8,
) -> Option<T> {
    let w = if dup {
        *b = b.saturating_sub(1);
        bag.get(m)?.clone()
    } else {
        (m < bag.len()).then(|| bag.remove(m))?
    };
    serde_json::from_str(&w).ok()
}

#[derive(Clone, Debug)]
enum Step {
    Patch(AtomicPatch),
    Undo,
    Text(&'static str, &'static str),
}

#[derive(Clone, Debug)]
struct Peer {
    c: SyncClient,
    u: UndoStack,
    on: bool,
    st: usize,
    /// `(out_to_server, in_from_server, buffered_out_of_order_seqs)`
    io: (Vec<String>, Vec<String>, BTreeSet<u64>),
}

impl Peer {
    fn flush(&mut self) {
        if self.on {
            for m in self.c.drain_outbox() {
                bag_push(&mut self.io.0, &m, matches!(m, SyncClientMsg::Hello { .. }));
            }
        }
    }

    fn apply(&mut self, edit: &Step) {
        match edit {
            Step::Patch(p) => {
                if !p.inverse.is_empty() {
                    self.u.record(p);
                }
                let _ = self.c.queue_local_patch(p.clone());
            }
            Step::Undo => {
                if let Some(p) = self.u.pop_undo() {
                    let _ = self.c.queue_local_patch(p);
                }
            }
            Step::Text(k, t) => {
                let sp = Utf16Splice {
                    utf16_start: 0,
                    utf16_delete_len: 0,
                    insert_text: (*t).into(),
                };
                let _ = self.c.apply_local_text_splice(k, &sp);
            }
        }
        self.st += 1;
        self.flush();
    }

    fn set_on(&mut self, on: bool) {
        self.on = on;
        self.io.2.clear();
        if on {
            self.c.on_connected();
            self.flush();
        } else {
            self.io.0.clear();
            self.io.1.clear();
            self.c.on_disconnected();
        }
    }

    fn deliver(&mut self, msg: SyncServerMsg) -> bool {
        let prev = self.c.last_seen_seq;
        if let SyncServerMsg::Committed { server_seq, .. } = &msg
            && *server_seq > prev + 1
        {
            self.io.2.insert(*server_seq);
        }
        let _ = self.c.receive_server_msg(msg);
        self.io.2.retain(|&s| s > self.c.last_seen_seq);
        self.flush();
        self.c.last_seen_seq < prev
    }
}

impl PartialEq for Peer {
    fn eq(&self, o: &Self) -> bool {
        let (a, b) = (&self.c, &o.c);
        (self.on, self.st, a.last_seen_seq, a.pending_count())
            == (o.on, o.st, b.last_seen_seq, b.pending_count())
            && self.io == o.io
            && a.server_doc.nodes == b.server_doc.nodes
            && a.view_doc.nodes == b.view_doc.nodes
            && a.text.all_texts() == b.text.all_texts()
    }
}
impl Eq for Peer {}
impl Hash for Peer {
    fn hash<H: Hasher>(&self, s: &mut H) {
        let c = &self.c;
        (self.on, self.st, c.last_seen_seq, c.pending_count()).hash(s);
        (c.server_doc.canonical_hash(), c.view_doc.canonical_hash()).hash(s);
        (&self.io, c.text.all_texts()).hash(s);
    }
}

#[derive(Clone, Debug)]
struct World {
    srv: SyncServerState,
    ps: Vec<Peer>,
    ack: BTreeSet<OpId>,
    b: (u8, u8, u8),
    f: (bool, bool, bool),
}

impl World {
    fn quiet(&self) -> bool {
        self.ps
            .iter()
            .all(|p| p.on && p.io.0.is_empty() && p.io.1.is_empty())
    }
    fn conv(&self) -> bool {
        let t = self.srv.text.all_texts();
        self.ps.iter().all(|p| {
            p.c.pending_count() == 0
                && p.c.last_seen_seq == self.srv.server_seq
                && p.c.server_doc.nodes == self.srv.doc.nodes
                && p.c.view_doc.nodes == self.srv.doc.nodes
                && p.c.text.all_texts() == t
        })
    }

    fn send_to(&mut self, i: usize, msg: &SyncServerMsg, uniq: bool) {
        if let Some(p) = self.ps.get_mut(i)
            && p.on
        {
            bag_push(&mut p.io.1, msg, uniq);
        }
    }

    fn route(&mut self, i: usize, msg: SyncClientMsg) {
        let prev = self.srv.server_seq;
        let mut bcast = None;
        match msg {
            SyncClientMsg::Hello { last_seen_seq, .. } => {
                for r in self.srv.handle_hello(last_seen_seq) {
                    self.send_to(i, &r, true);
                }
            }
            SyncClientMsg::PushPatch { op_id, patch: pt } => {
                match self.srv.handle_push(op_id.clone(), pt) {
                    PushOutcome::Broadcast(b) => {
                        self.ack.insert(op_id);
                        bcast = Some(b);
                    }
                    PushOutcome::IdempotentAck(r) | PushOutcome::Rejected(r) => {
                        self.send_to(i, &r, false);
                    }
                }
            }
            SyncClientMsg::TextUpdate {
                update_b64,
                agent_turn,
            } => {
                if let Some(id) = self.ps.get(i).map(|p| p.c.client_id.clone())
                    && let Ok(Some(b)) = self.srv.handle_text_update(id, update_b64, agent_turn)
                {
                    bcast = Some(b);
                }
            }
            SyncClientMsg::Presence { .. } => {}
        }
        if let Some(b) = bcast {
            for p in self.ps.iter_mut().filter(|p| p.on) {
                bag_push(&mut p.io.1, &b, false);
            }
        }
        self.f.1 |= self.srv.server_seq < prev;
    }

    fn restart_canv1(&mut self) {
        let (prev, snap) = (self.srv.server_seq, self.srv.snapshot_msg());
        let ok = encode_snapshot_bin(&snap)
            .and_then(|b| decode_snapshot_bin(&b))
            .ok()
            .filter(|d| d == &snap);
        let Some(SyncServerMsg::Snapshot {
            board_id: id,
            server_seq: q,
            nodes: ns,
            text_snapshot_b64: t,
            ..
        }) = ok
        else {
            self.f.2 = true;
            return;
        };
        let txt = t.and_then(|b| BASE64.decode(b).ok());
        let log = self.srv.op_log().to_vec();
        self.srv = SyncServerState::from_persisted(id, q, ns, log, txt.as_deref());
        self.f.0 = true;
        self.f.1 |= self.srv.server_seq < prev;
        for p in self.ps.iter_mut().filter(|p| p.on) {
            p.set_on(false);
        }
    }
}

impl PartialEq for World {
    fn eq(&self, o: &Self) -> bool {
        (self.srv.server_seq, self.b, self.f) == (o.srv.server_seq, o.b, o.f)
            && self.ack == o.ack
            && self.ps == o.ps
            && self.srv.doc.nodes == o.srv.doc.nodes
            && self.srv.text.all_texts() == o.srv.text.all_texts()
    }
}
impl Eq for World {}
impl Hash for World {
    fn hash<H: Hasher>(&self, s: &mut H) {
        (self.srv.server_seq, self.srv.doc.canonical_hash()).hash(s);
        (
            self.b,
            self.f,
            &self.ack,
            &self.ps,
            self.srv.text.all_texts(),
        )
            .hash(s);
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Act {
    Edit(usize),
    Tx(usize, usize, bool),
    Rx(usize, usize, bool),
    On(usize, bool),
    Restart,
}

type Cfg = ((u8, u8, u8), (bool, bool, usize));
struct SyncModel(Vec<NodeOp>, Vec<Vec<Step>>, Cfg, Vec<Property<Self>>);

impl SyncModel {
    fn peer_acts(&self, s: &World, i: usize, p: &Peer, out: &mut Vec<Act>) {
        if p.st < self.1.get(i).map_or(0, Vec::len) && (p.st == 0 || p.io.0.is_empty()) {
            out.push(Act::Edit(i));
        }
        for m in 0..p.io.0.len() {
            if m > 0 && p.io.0.get(m) == p.io.0.get(m - 1) {
                continue;
            }
            out.push(Act::Tx(i, m, false));
            if s.b.0 > 0 && i == 0 && !p.io.0.get(m).is_some_and(|w| w.contains(r#""hello""#)) {
                out.push(Act::Tx(i, m, true));
            }
        }
        if !p.on {
            return out.push(Act::On(i, true));
        }
        let last = i == s.ps.len().saturating_sub(1);
        for m in 0..p.io.1.len().min(if last { usize::MAX } else { 1 }) {
            if m == 0 || p.io.1.get(m) != p.io.1.get(m - 1) {
                out.push(Act::Rx(i, m, false));
            }
        }
        if last && s.b.0 > 0 && !p.io.1.is_empty() && (self.2.1).1 {
            out.push(Act::Rx(i, 0, true));
        }
        if s.b.1 > 0 && i == 0 && (p.st == 0 || p.c.pending_count() > 0) {
            out.push(Act::On(i, false));
        }
    }
}

impl Model for SyncModel {
    type State = World;
    type Action = Act;

    fn init_states(&self) -> Vec<World> {
        let bid = BoardId("formal-board".into());
        let mut srv = SyncServerState::new(bid.clone());
        let sid = OpId {
            client: ClientId("seed".into()),
            seq: 1,
        };
        let _ = srv.handle_push(sid.clone(), patch(self.0.clone(), vec![]));
        let snap = srv.snapshot_msg();
        let ps = (0..self.1.len())
            .map(|i| {
                let nm = format!("p{i}");
                let mut c = SyncClient::new(bid.clone(), ClientId(nm.clone()), nm, false);
                c.on_connected();
                let mut p = Peer {
                    c,
                    u: UndoStack::default(),
                    on: true,
                    st: 0,
                    io: Default::default(),
                };
                if (self.2.1).0 && i == 1 {
                    p.flush();
                } else {
                    let _ = (p.c.drain_outbox(), p.c.receive_server_msg(snap.clone()));
                }
                p
            })
            .collect();
        vec![World {
            srv,
            ps,
            ack: BTreeSet::from([sid]),
            b: self.2.0,
            f: (false, false, false),
        }]
    }

    fn actions(&self, s: &World, out: &mut Vec<Act>) {
        for (i, p) in s.ps.iter().enumerate() {
            self.peer_acts(s, i, p, out);
        }
        if s.b.2 > 0 && s.srv.server_seq == 2 {
            out.push(Act::Restart);
        }
    }

    fn next_state(&self, last: &World, act: Act) -> Option<World> {
        let mut n = last.clone();
        match act {
            Act::Edit(i) => {
                let p = n.ps.get_mut(i)?;
                p.apply(self.1.get(i)?.get(p.st)?);
            }
            Act::Tx(i, m, dup) => {
                let msg = bag_take(&mut n.ps.get_mut(i)?.io.0, m, dup, &mut n.b.0)?;
                n.route(i, msg);
            }
            Act::Rx(i, m, dup) => {
                let p = n.ps.get_mut(i)?;
                let msg = bag_take(&mut p.io.1, m, dup, &mut n.b.0)?;
                n.f.1 |= p.deliver(msg);
            }
            Act::On(i, on) => {
                n.b.1 -= u8::from(!on && n.b.1 > 0);
                n.ps.get_mut(i)?.set_on(on);
            }
            Act::Restart => {
                n.b.2 = n.b.2.saturating_sub(1);
                n.restart_canv1();
            }
        }
        Some(n)
    }

    fn properties(&self) -> Vec<Property<Self>> {
        let mut props = vec![
            Property::<Self>::always("safety_invariants_seq_acked_idempotence", |m, s| {
                let known = s.srv.applied_op_ids();
                s.srv.doc.check_invariants().is_ok()
                    && !s.f.1
                    && !s.f.2
                    && s.ack.iter().all(|id| known.contains(id))
                    && s.srv.doc.nodes.len() <= (m.2.1).2
                    && s.ps.iter().all(|p| {
                        p.c.server_doc.check_invariants().is_ok()
                            && p.c.view_doc.check_invariants().is_ok()
                            && p.c.last_seen_seq <= s.srv.server_seq
                            && p.c.view_doc.nodes.len() <= (m.2.1).2
                    })
            }),
            Property::<Self>::always("strong_eventual_consistency", |_, s| !s.quiet() || s.conv()),
        ];
        props.extend(self.3.iter().cloned());
        props
    }
}

fn some(n: &'static str, f: fn(&SyncModel, &World) -> bool) -> Property<SyncModel> {
    Property::sometimes(n, f)
}
fn sp(ops: Vec<NodeOp>) -> Step {
    Step::Patch(patch(ops, vec![]))
}
fn check(seed: Vec<NodeOp>, scripts: Vec<Vec<Step>>, cfg: Cfg, live: Vec<Property<SyncModel>>) {
    let checker = SyncModel(seed, scripts, cfg, live)
        .checker()
        .threads(4)
        .spawn_bfs()
        .join();
    checker.assert_properties();
    assert!(checker.unique_state_count() >= 100);
}

#[test]
fn stateright_two_peer_cycle_and_offline_partition() {
    let s0 = vec![sp(vec![
        card("n0", 10.0, Some("n1")),
        conn("k0", "n0", "n1"),
    ])];
    let s1 = vec![sp(vec![card("n1", 200.0, Some("n0"))])];
    let live = vec![
        some("div", |_, s| {
            s.ps.first()
                .zip(s.ps.get(1))
                .is_some_and(|(x, y)| x.c.view_doc.nodes != y.c.view_doc.nodes)
        }),
        some("off", |_, s| {
            s.ps.iter().any(|p| !p.on && p.c.pending_count() > 0)
        }),
        some("conv3", |_, s| {
            s.quiet() && s.conv() && s.srv.server_seq >= 3
        }),
    ];
    let seed = vec![card("n0", 0.0, None), card("n1", 150.0, None)];
    check(seed, vec![s0, s1], ((0, 1, 0), (true, false, 3)), live);
}

#[test]
fn stateright_two_peer_loro_text_crdt_and_partition() {
    let live = vec![
        some("off_txt", |_, s| {
            s.ps.iter()
                .any(|p| !p.on && !p.c.text.get_text("n0").is_empty())
        }),
        some("merged", |_, s| {
            s.quiet() && s.conv() && s.srv.text.get_text("n0").len() == 2
        }),
    ];
    let sc = vec![vec![Step::Text("n0", "A")], vec![Step::Text("n0", "B")]];
    check(
        vec![card("n0", 0.0, None)],
        sc,
        ((1, 1, 0), (false, false, 1)),
        live,
    );
}

#[test]
fn stateright_delete_repair_and_canv1_server_restart() {
    let s0 = vec![sp(vec![card("n0", 10.0, Some("n1"))])];
    let s1 = vec![sp(vec![NodeOp::Remove(NodeId("n1".into()))])];
    let live = vec![some("canv1_restart", |_, s| {
        s.f.0 && s.quiet() && s.conv() && s.srv.server_seq == 3
    })];
    let seed = vec![
        card("n0", 0.0, None),
        card("n1", 150.0, None),
        conn("k0", "n0", "n1"),
    ];
    check(seed, vec![s0, s1], ((1, 0, 1), (false, true, 3)), live);
}

#[test]
fn stateright_three_peer_out_of_order_gap_recovery_and_undo() {
    let mv = Step::Patch(patch(
        vec![card("n0", 40.0, None)],
        vec![card("n0", 0.0, None)],
    ));
    let live = vec![
        some("ooo", |_, s| s.ps.iter().any(|p| !p.io.2.is_empty())),
        some("undo", |_, s| {
            let n0 = s.srv.doc.nodes.get(&NodeId("n0".into()));
            s.quiet() && s.conv() && s.srv.server_seq == 3 && n0.is_some_and(|n| n.bounds.x == 0.0)
        }),
    ];
    let sc = vec![vec![mv, Step::Undo], vec![], vec![]];
    check(
        vec![card("n0", 0.0, None)],
        sc,
        ((1, 0, 0), (false, true, 1)),
        live,
    );
}
