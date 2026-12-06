use crate::{BoardDoc, LoroTextCrdt, Utf16Splice};
use canvas_schema::{
    AtomicPatch, BoardId, ClientId, ClientKind, NodeOp, OpId, SyncClientMsg, SyncServerMsg,
};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

/// Local optimistic mutation waiting for server acknowledgement.
#[derive(Debug, Clone, PartialEq)]
pub struct PendingOp {
    pub op_id: OpId,
    pub patch: AtomicPatch,
}

/// Compact ephemeral presence payload emitted by local clients into `SyncClient::queue_presence`.
#[derive(Debug, Clone, Default)]
pub struct PresencePayload {
    pub cursor: Option<canvas_math::Vec2>,
    pub tool: String,
    pub ephemeral: Option<canvas_schema::EphemeralScene>,
    pub selected: Vec<canvas_schema::NodeId>,
    pub focused: Option<canvas_schema::NodeId>,
}

#[derive(Debug, Clone)]
struct BufferedCommit {
    op_id: OpId,
    ops: Vec<NodeOp>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ViewSyncKind {
    Incremental,
    Rebuilt,
}

/// Pure Sans-IO sync client state machine with offline queue, gap-free ordering,
/// flicker-free optimistic rebase, and per-board `Loro` text CRDT sync.
#[derive(Debug, Clone)]
pub struct SyncClient {
    pub client_id: ClientId,
    pub display_name: String,
    pub is_agent: bool,
    pub client_kind: ClientKind,
    pub server_doc: BoardDoc,
    pub view_doc: BoardDoc,
    pub text: LoroTextCrdt,
    pub last_seen_seq: u64,
    next_op_seq: u64,
    pending: VecDeque<PendingOp>,
    buffered: BTreeMap<u64, BufferedCommit>,
    outbox: VecDeque<SyncClientMsg>,
    connected: bool,
    has_unsent_text: bool,
    last_view_sync: ViewSyncKind,
}

impl SyncClient {
    #[must_use]
    pub fn new(
        board_id: BoardId,
        client_id: ClientId,
        display_name: String,
        is_agent: bool,
    ) -> Self {
        let text = LoroTextCrdt::for_client(&client_id);
        let client_kind = if is_agent {
            ClientKind::Agent
        } else {
            ClientKind::Web
        };
        Self {
            client_id,
            display_name,
            is_agent,
            client_kind,
            server_doc: BoardDoc::new(board_id.clone()),
            view_doc: BoardDoc::new(board_id),
            text,
            last_seen_seq: 0,
            next_op_seq: 1,
            pending: VecDeque::new(),
            buffered: BTreeMap::new(),
            outbox: VecDeque::new(),
            connected: false,
            has_unsent_text: false,
            last_view_sync: ViewSyncKind::Incremental,
        }
    }

    /// Apply a local UTF-16 text splice immediately in `Loro` and enqueue its binary delta.
    pub fn apply_local_text_splice(&mut self, key: &str, splice: &Utf16Splice) -> bool {
        let delta = self.text.apply_utf16_splice_delta(key, splice);
        if delta.is_empty() {
            return false;
        }
        if self.connected {
            self.outbox.push_back(SyncClientMsg::TextUpdate {
                update_b64: LoroTextCrdt::encode_b64(&delta),
                agent_turn: None,
            });
        } else {
            self.has_unsent_text = true;
        }
        true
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
                patch: wire_push_patch(&patch),
            });
        }
        self.pending.push_back(PendingOp {
            op_id: op_id.clone(),
            patch,
        });
        op_id
    }

    /// Called when the transport connects or reconnects: emits `Hello`, re-sends un-ACKed ops,
    /// and flushes any offline `Loro` text edits cleanly via idempotent CRDT snapshot merge.
    pub fn on_connected(&mut self) {
        self.connected = true;
        self.outbox.clear();
        self.buffered.clear();
        self.outbox.push_back(self.hello_msg());
        for item in &self.pending {
            self.outbox.push_back(SyncClientMsg::PushPatch {
                op_id: item.op_id.clone(),
                patch: wire_push_patch(&item.patch),
            });
        }
        if let Some(snap_b64) = self.text.export_snapshot_b64() {
            self.outbox.push_back(SyncClientMsg::TextUpdate {
                update_b64: snap_b64,
                agent_turn: None,
            });
            self.has_unsent_text = false;
        }
    }

    /// Called when the transport drops; keeps `pending` intact for offline work until reconnect.
    pub fn on_disconnected(&mut self) {
        self.connected = false;
        self.outbox.clear();
        self.buffered.clear();
    }

    /// Queue an ephemeral presence update (cursor, active tool, selection/focus, and optional ephemeral overlay) if connected.
    pub fn queue_presence(&mut self, mut payload: PresencePayload) {
        if !self.connected {
            return;
        }
        if payload.selected.len() > canvas_schema::MAX_PRESENCE_SELECTED_IDS {
            payload
                .selected
                .truncate(canvas_schema::MAX_PRESENCE_SELECTED_IDS);
        }
        if matches!(self.outbox.back(), Some(SyncClientMsg::Presence { .. })) {
            let _ = self.outbox.pop_back();
        }
        self.outbox.push_back(SyncClientMsg::Presence {
            cursor: payload.cursor,
            tool: payload.tool,
            ephemeral: payload.ephemeral.map(Box::new),
            selected: payload.selected,
            focused: payload.focused,
        });
    }

    /// Apply an incoming server message in exact `server_seq` order, rebasing remaining pending ops
    /// cleanly over `server_doc`. Returns `true` if `view_doc` or `text` may have changed.
    pub fn receive_server_msg(&mut self, msg: SyncServerMsg) -> bool {
        self.last_view_sync = ViewSyncKind::Incremental;
        match msg {
            SyncServerMsg::Snapshot {
                server_seq,
                nodes,
                acked_ops,
                text_snapshot_b64,
                ..
            } => self.apply_snapshot(server_seq, nodes, acked_ops, text_snapshot_b64),
            SyncServerMsg::Committed {
                server_seq,
                op_id,
                ops,
                ..
            } => self.apply_committed(server_seq, op_id, ops),
            SyncServerMsg::TextUpdate { update_b64, .. } => {
                self.text.import_b64(&update_b64).unwrap_or(false)
            }
            SyncServerMsg::Rejected { op_id, .. } => {
                if self.remove_pending(&op_id) {
                    self.rebuild_view();
                    true
                } else {
                    false
                }
            }
            SyncServerMsg::PeerPresence { .. } | SyncServerMsg::BoardMeta { .. } => false,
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

    /// True if the most recent `receive_server_msg` rebuilt `view_doc` from `server_doc`.
    #[must_use]
    pub const fn last_view_rebuilt(&self) -> bool {
        matches!(self.last_view_sync, ViewSyncKind::Rebuilt)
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
            client_kind: self.client_kind,
        }
    }

    fn apply_snapshot(
        &mut self,
        server_seq: u64,
        nodes: Vec<canvas_schema::Node>,
        acked_ops: Vec<OpId>,
        text_snapshot_b64: Option<String>,
    ) -> bool {
        let mut text_changed = false;
        if let Some(b64) = text_snapshot_b64 {
            text_changed = self.text.import_b64(&b64).unwrap_or(false);
        }
        if server_seq < self.last_seen_seq {
            return text_changed;
        }
        self.server_doc.nodes.clear();
        for node in nodes {
            if node.has_valid_geometry() {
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
            // Buffer out-of-order commit and ask server to catch us up once per gap.
            let already_waiting_gap = !self.buffered.is_empty();
            self.buffered
                .insert(server_seq, BufferedCommit { op_id, ops });
            if self.connected && !already_waiting_gap {
                self.outbox.push_back(self.hello_msg());
            }
            return false;
        }

        // Fast path 1: exact self-ACK of the oldest pending op with no extra server repairs.
        // `view_doc` already reflects `server_doc + pending`, so skip cloning & revision churn!
        let is_exact_head_ack = self
            .pending
            .front()
            .is_some_and(|head| head.op_id == op_id && head.patch.ops == ops);
        if is_exact_head_ack {
            let _ = self.pending.pop_front();
            let _ = self.server_doc.apply_ops_sanitized(&ops);
            self.last_seen_seq = server_seq;
            if self.drain_buffered_commits_fast() {
                self.rebuild_view();
            }
            return true;
        }

        let _ = self.remove_pending(&op_id);
        let _ = self.server_doc.apply_ops_sanitized(&ops);
        self.last_seen_seq = server_seq;

        // Fast path 2: no in-flight local pending ops — apply committed ops directly to `view_doc`
        // without deep-cloning `server_doc`.
        if self.pending.is_empty() {
            let _ = self.view_doc.apply_ops_sanitized(&ops);
            if self.drain_buffered_commits_fast() {
                self.rebuild_view();
            }
            return true;
        }

        let _ = self.drain_buffered_commits();
        if self.connected && !self.buffered.is_empty() {
            self.outbox.push_back(self.hello_msg());
        }
        self.rebuild_view();
        true
    }

    /// Build a `SyncServerMsg::Snapshot` representing the authoritative `server_doc` at `last_seen_seq`
    /// plus the current `Loro` text snapshot, suitable for local client disk/IndexedDB caching.
    #[must_use]
    pub fn export_server_snapshot_msg(&self) -> SyncServerMsg {
        SyncServerMsg::Snapshot {
            board_id: self.server_doc.id.clone(),
            server_seq: self.last_seen_seq,
            nodes: self.server_doc.nodes.values().cloned().collect(),
            acked_ops: Vec::new(),
            text_snapshot_b64: self.text.export_snapshot_b64(),
        }
    }

    fn drain_buffered_commits_fast(&mut self) -> bool {
        let mut needs_rebuild = false;
        loop {
            let next_seq = self.last_seen_seq.saturating_add(1);
            let Some(entry) = self.buffered.remove(&next_seq) else {
                break;
            };
            let is_head_ack = self
                .pending
                .front()
                .is_some_and(|head| head.op_id == entry.op_id && head.patch.ops == entry.ops);
            if is_head_ack {
                let _ = self.pending.pop_front();
                let _ = self.server_doc.apply_ops_sanitized(&entry.ops);
            } else {
                let _ = self.remove_pending(&entry.op_id);
                let _ = self.server_doc.apply_ops_sanitized(&entry.ops);
                if self.pending.is_empty() && !needs_rebuild {
                    let _ = self.view_doc.apply_ops_sanitized(&entry.ops);
                } else {
                    needs_rebuild = true;
                }
            }
            self.last_seen_seq = next_seq;
        }
        needs_rebuild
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
        self.last_view_sync = ViewSyncKind::Rebuilt;
        let prev_rev = self.view_doc.revision;
        self.view_doc = self.server_doc.clone();
        self.view_doc.clear_delta_log();
        for item in &self.pending {
            let _ = self.view_doc.apply_ops_sanitized(&item.patch.ops);
        }
        self.view_doc.revision = self.view_doc.revision.max(prev_rev).saturating_add(1);
        self.view_doc.clear_delta_log();
    }
}

/// Human patches do not need `inverse` over the wire (server only stores `inverse` for AI `agent_turn` undo).
fn wire_push_patch(patch: &AtomicPatch) -> AtomicPatch {
    if patch.agent_turn.is_some() {
        patch.clone()
    } else {
        AtomicPatch {
            ops: patch.ops.clone(),
            inverse: Vec::new(),
            agent_turn: None,
        }
    }
}
