use crate::BoardDoc;
use canvas_schema::{AgentTurnId, AtomicPatch, BoardId, Node, NodeOp, OpId, SyncServerMsg};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

const MAX_RETAINED_OP_LOG: usize = 2_048;

/// Single server-ordered commit entry persisted for incremental client catch-up.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CommittedOp {
    pub server_seq: u64,
    pub op_id: OpId,
    pub ops: Vec<NodeOp>,
    pub agent_turn: Option<AgentTurnId>,
}

/// Outcome of submitting a client patch to [`SyncServerState`].
#[derive(Debug, Clone, PartialEq)]
pub enum PushOutcome {
    /// Newly committed: broadcast to all connected peers (including sender for ACK).
    Broadcast(SyncServerMsg),
    /// Already committed earlier: reply only to the sender so it receives its missing ACK.
    IdempotentAck(SyncServerMsg),
    /// Invalid geometry or rejected payload: reply only to the sender.
    Rejected(SyncServerMsg),
}

/// Pure Sans-IO authoritative LWW board state machine (shared by `canvas-server` and DST).
#[derive(Debug, Clone)]
pub struct SyncServerState {
    pub doc: BoardDoc,
    pub server_seq: u64,
    applied_ops: BTreeMap<OpId, CommittedOp>,
    op_log: Vec<CommittedOp>,
    agent_turns: BTreeMap<AgentTurnId, Vec<AtomicPatch>>,
}

impl SyncServerState {
    #[must_use]
    pub fn new(board_id: BoardId) -> Self {
        Self {
            doc: BoardDoc::new(board_id),
            server_seq: 0,
            applied_ops: BTreeMap::new(),
            op_log: Vec::new(),
            agent_turns: BTreeMap::new(),
        }
    }

    /// Reconstruct authoritative server state from persisted `SQLite` snapshot + op log.
    #[must_use]
    pub fn from_persisted(
        board_id: BoardId,
        server_seq: u64,
        nodes: Vec<Node>,
        op_log: Vec<CommittedOp>,
    ) -> Self {
        let mut doc = BoardDoc::new(board_id);
        for node in nodes {
            if node.bounds.is_valid() && node.rotation_rad.is_finite() {
                doc.nodes.insert(node.id.clone(), node);
            }
        }
        let _ = doc.apply_ops_sanitized(&[]);
        let mut applied_ops = BTreeMap::new();
        for entry in &op_log {
            applied_ops.insert(entry.op_id.clone(), entry.clone());
        }
        Self {
            doc,
            server_seq,
            applied_ops,
            op_log,
            agent_turns: BTreeMap::new(),
        }
    }

    /// Handle a client `Hello`: emit incremental `Committed` ops if `last_seen_seq` is covered,
    /// or a full `Snapshot` if fresh/stale.
    #[must_use]
    pub fn handle_hello(&self, last_seen_seq: u64) -> Vec<SyncServerMsg> {
        if last_seen_seq == self.server_seq && last_seen_seq > 0 {
            return Vec::new();
        }
        let first_logged = self.op_log.first().map(|entry| entry.server_seq);
        let can_replay = last_seen_seq > 0
            && last_seen_seq < self.server_seq
            && first_logged.is_some_and(|first| last_seen_seq.saturating_add(1) >= first);

        if can_replay {
            return self
                .op_log
                .iter()
                .filter(|entry| entry.server_seq > last_seen_seq)
                .map(committed_msg)
                .collect();
        }

        vec![self.snapshot_msg()]
    }

    /// Build a full board `Snapshot` message.
    #[must_use]
    pub fn snapshot_msg(&self) -> SyncServerMsg {
        SyncServerMsg::Snapshot {
            board_id: self.doc.id.clone(),
            server_seq: self.server_seq,
            nodes: self.doc.nodes.values().cloned().collect(),
            acked_ops: self.applied_ops.keys().cloned().collect(),
        }
    }

    /// Validate, sanitize, apply, and assign a monotonic `server_seq` to a client patch.
    pub fn handle_push(&mut self, op_id: OpId, patch: AtomicPatch) -> PushOutcome {
        if let Some(existing) = self.applied_ops.get(&op_id) {
            return PushOutcome::IdempotentAck(committed_msg(existing));
        }
        if let Err(reason) = validate_patch_geometry(&patch) {
            return PushOutcome::Rejected(SyncServerMsg::Rejected { op_id, reason });
        }

        let mut committed_ops = patch.ops.clone();
        let repairs = self.doc.apply_ops_sanitized(&patch.ops);
        committed_ops.extend(repairs);

        self.server_seq = self.server_seq.saturating_add(1);
        let entry = CommittedOp {
            server_seq: self.server_seq,
            op_id: op_id.clone(),
            ops: committed_ops,
            agent_turn: patch.agent_turn.clone(),
        };

        if let Some(turn) = &patch.agent_turn {
            self.agent_turns
                .entry(turn.clone())
                .or_default()
                .push(patch);
        }
        self.record_committed(entry.clone());
        PushOutcome::Broadcast(committed_msg(&entry))
    }

    /// Invert every patch committed under `turn` in reverse order (1-click AI-turn undo).
    pub fn undo_agent_turn(&mut self, op_id: OpId, turn: &AgentTurnId) -> PushOutcome {
        let Some(patches) = self.agent_turns.remove(turn) else {
            return PushOutcome::Rejected(SyncServerMsg::Rejected {
                op_id,
                reason: format!("unknown agent turn: {}", turn.0),
            });
        };
        let mut ops = Vec::new();
        let mut inverse = Vec::new();
        for patch in patches.iter().rev() {
            ops.extend(patch.inverse.iter().cloned());
        }
        for patch in &patches {
            inverse.extend(patch.ops.iter().cloned());
        }
        let undo_patch = AtomicPatch {
            ops,
            inverse,
            agent_turn: None,
        };
        self.handle_push(op_id, undo_patch)
    }

    /// Return all retained committed operations (used for `SQLite` persistence).
    #[must_use]
    pub fn op_log(&self) -> &[CommittedOp] {
        &self.op_log
    }

    /// Return the set of known `OpId`s already accepted by this board.
    #[must_use]
    pub fn applied_op_ids(&self) -> BTreeSet<OpId> {
        self.applied_ops.keys().cloned().collect()
    }

    fn record_committed(&mut self, entry: CommittedOp) {
        self.applied_ops.insert(entry.op_id.clone(), entry.clone());
        self.op_log.push(entry);
        if self.op_log.len() > MAX_RETAINED_OP_LOG {
            let overflow = self.op_log.len() - MAX_RETAINED_OP_LOG;
            self.op_log.drain(0..overflow);
        }
    }
}

fn validate_patch_geometry(patch: &AtomicPatch) -> Result<(), String> {
    for op in &patch.ops {
        if let NodeOp::Upsert(node) = op
            && (!node.bounds.is_valid() || !node.rotation_rad.is_finite())
        {
            return Err(format!("non-finite geometry on node {}", node.id.0));
        }
    }
    Ok(())
}

fn committed_msg(entry: &CommittedOp) -> SyncServerMsg {
    SyncServerMsg::Committed {
        server_seq: entry.server_seq,
        op_id: entry.op_id.clone(),
        ops: entry.ops.clone(),
        agent_turn: entry.agent_turn.clone(),
    }
}
