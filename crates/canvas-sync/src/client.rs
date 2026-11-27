use crate::BoardDoc;
use canvas_schema::{AtomicPatch, BoardId, ClientId, NodeOp, OpId, SyncClientMsg, SyncServerMsg};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

/// Local optimistic mutation waiting for server acknowledgement.
#[derive(Debug, Clone, PartialEq)]
pub struct PendingOp {
    pub op_id: OpId,
    pub patch: AtomicPatch,
}

#[derive(Debug, Clone)]
struct BufferedCommit {
    op_id: OpId,
    ops: Vec<NodeOp>,
}

/// Pure Sans-IO sync client state machine with offline queue, gap-free ordering,
/// and flicker-free optimistic rebase.
#[derive(Debug, Clone)]
pub struct SyncClient {
    pub client_id: ClientId,
    pub display_name: String,
    pub is_agent: bool,
    pub server_doc: BoardDoc,
    pub view_doc: BoardDoc,
    pub last_seen_seq: u64,
    next_op_seq: u64,
    pending: VecDeque<PendingOp>,
    buffered: BTreeMap<u64, BufferedCommit>,
    outbox: VecDeque<SyncClientMsg>,
    connected: bool,
}

impl SyncClient {
    #[must_use]
    pub fn new(
        board_id: BoardId,
        client_id: ClientId,
        display_name: String,
        is_agent: bool,
    ) -> Self {
        Self {
            client_id,
            display_name,
            is_agent,
            server_doc: BoardDoc::new(board_id.clone()),
            view_doc: BoardDoc::new(board_id),
            last_seen_seq: 0,
            next_op_seq: 1,
            pending: VecDeque::new(),
            buffered: BTreeMap::new(),
            outbox: VecDeque::new(),
            connected: false,
        }
    }

    /// Apply a local patch optimistically to `view_doc`, enqueue for server ACK, and emit if online.
    pub fn queue_local_patch(&mut self, patch: AtomicPatch) -> OpId {
        let op_id = OpId {
            client: self.client_id.clone(),
            seq: self.next_op_seq,
        };
        self.next_op_seq = self.next_op_seq.saturating_add(1);
        let _ = self.view_doc.apply_ops_sanitized(&patch.ops);
        if self.connected {
            self.outbox.push_back(SyncClientMsg::PushPatch {
                op_id: op_id.clone(),
                patch: patch.clone(),
            });
        }
        self.pending.push_back(PendingOp {
            op_id: op_id.clone(),
            patch,
        });
        op_id
    }

    /// Called when the transport connects or reconnects: emits `Hello` and re-sends all un-ACKed ops.
    pub fn on_connected(&mut self) {
        self.connected = true;
        self.outbox.clear();
        self.buffered.clear();
        self.outbox.push_back(self.hello_msg());
        for item in &self.pending {
            self.outbox.push_back(SyncClientMsg::PushPatch {
                op_id: item.op_id.clone(),
                patch: item.patch.clone(),
            });
        }
    }

    /// Called when the transport drops; keeps `pending` intact for offline work until reconnect.
    pub fn on_disconnected(&mut self) {
        self.connected = false;
        self.outbox.clear();
        self.buffered.clear();
    }

    /// Queue an ephemeral presence update (cursor, active tool, and optional live wet ink) if connected.
    pub fn queue_presence(
        &mut self,
        cursor: Option<canvas_math::Vec2>,
        tool: String,
        wet_ink: Option<canvas_schema::InkStroke>,
    ) {
        if self.connected {
            self.outbox.push_back(SyncClientMsg::Presence {
                cursor,
                tool,
                wet_ink,
            });
        }
    }

    /// Apply an incoming server message in exact `server_seq` order, rebasing remaining pending ops
    /// cleanly over `server_doc`. Returns `true` if `view_doc` may have changed.
    pub fn receive_server_msg(&mut self, msg: SyncServerMsg) -> bool {
        match msg {
            SyncServerMsg::Snapshot {
                server_seq,
                nodes,
                acked_ops,
                ..
            } => self.apply_snapshot(server_seq, nodes, acked_ops),
            SyncServerMsg::Committed {
                server_seq,
                op_id,
                ops,
                ..
            } => self.apply_committed(server_seq, op_id, ops),
            SyncServerMsg::Rejected { op_id, .. } => {
                if self.remove_pending(&op_id) {
                    self.rebuild_view();
                    true
                } else {
                    false
                }
            }
            SyncServerMsg::PeerPresence { .. } => false,
        }
    }

    /// Drain all queued outbound messages ready to send over WebSocket/FFI.
    pub fn drain_outbox(&mut self) -> Vec<SyncClientMsg> {
        self.outbox.drain(..).collect()
    }

    #[must_use]
    pub fn pending_count(&self) -> usize {
        self.pending.len()
    }

    #[must_use]
    pub const fn is_connected(&self) -> bool {
        self.connected
    }

    /// Synchronize a direct in-place mutation (e.g. non-synced tests) into `server_doc` & `view_doc`.
    pub fn sync_offline_baseline(&mut self) {
        self.server_doc = self.view_doc.clone();
    }

    fn hello_msg(&self) -> SyncClientMsg {
        SyncClientMsg::Hello {
            board_id: self.server_doc.id.clone(),
            client_id: self.client_id.clone(),
            last_seen_seq: self.last_seen_seq,
            display_name: self.display_name.clone(),
            is_agent: self.is_agent,
        }
    }

    fn apply_snapshot(
        &mut self,
        server_seq: u64,
        nodes: Vec<canvas_schema::Node>,
        acked_ops: Vec<OpId>,
    ) -> bool {
        if server_seq < self.last_seen_seq {
            return false;
        }
        self.server_doc.nodes.clear();
        for node in nodes {
            if node.bounds.is_valid() && node.rotation_rad.is_finite() {
                self.server_doc.nodes.insert(node.id.clone(), node);
            }
        }
        let _ = self.server_doc.apply_ops_sanitized(&[]);
        self.last_seen_seq = server_seq;
        let acked: BTreeSet<OpId> = acked_ops.into_iter().collect();
        for op in &acked {
            if op.client == self.client_id {
                self.next_op_seq = self.next_op_seq.max(op.seq.saturating_add(1));
            }
        }
        self.pending.retain(|item| !acked.contains(&item.op_id));
        self.buffered.retain(|&seq, _| seq > server_seq);
        let _ = self.drain_buffered_commits();
        self.rebuild_view();
        true
    }

    fn apply_committed(&mut self, server_seq: u64, op_id: OpId, ops: Vec<NodeOp>) -> bool {
        if server_seq <= self.last_seen_seq {
            if self.remove_pending(&op_id) {
                self.rebuild_view();
                return true;
            }
            return false;
        }
        let expected = self.last_seen_seq.saturating_add(1);
        if server_seq > expected {
            // Buffer out-of-order commit and ask server to catch us up if connected.
            self.buffered
                .insert(server_seq, BufferedCommit { op_id, ops });
            if self.connected {
                self.outbox.push_back(self.hello_msg());
            }
            return false;
        }
        let _ = self.remove_pending(&op_id);
        let _ = self.server_doc.apply_ops_sanitized(&ops);
        self.last_seen_seq = server_seq;
        let _ = self.drain_buffered_commits();
        self.rebuild_view();
        true
    }

    fn drain_buffered_commits(&mut self) -> bool {
        let mut applied = false;
        loop {
            let next_seq = self.last_seen_seq.saturating_add(1);
            let Some(entry) = self.buffered.remove(&next_seq) else {
                break;
            };
            let _ = self.remove_pending(&entry.op_id);
            let _ = self.server_doc.apply_ops_sanitized(&entry.ops);
            self.last_seen_seq = next_seq;
            applied = true;
        }
        applied
    }

    fn remove_pending(&mut self, op_id: &OpId) -> bool {
        let before = self.pending.len();
        self.pending.retain(|item| &item.op_id != op_id);
        self.pending.len() != before
    }

    fn rebuild_view(&mut self) {
        self.view_doc = self.server_doc.clone();
        for item in &self.pending {
            let _ = self.view_doc.apply_ops_sanitized(&item.patch.ops);
        }
    }
}
