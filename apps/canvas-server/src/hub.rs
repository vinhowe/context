use crate::store::{BoardStore, now_unix_ms};
use canvas_engine::{project_semantic_tree, resolve_command};
use canvas_schema::{
    AgentTurnId, AtomicPatch, BoardId, ClientId, ClientKind, Command, NodeId, NodeKind, OpId,
    PeerPresence, SemanticTree, SyncServerMsg, deterministic_peer_hue,
};
use canvas_sync::{PushOutcome, SyncServerState, TextCrdt, Utf16Splice};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::{Mutex, broadcast};

#[path = "hub_boards.rs"]
mod boards;
#[path = "hub_widgets.rs"]
mod widgets;

pub use widgets::{InkOcrWriteback, WidgetUpdateSpec};

const ROOM_BROADCAST_CAPACITY: usize = 256;
const REVOKE_BROADCAST_CAPACITY: usize = 64;
static HUB_INSTANCE_SEQ: AtomicU64 = AtomicU64::new(1);

/// Resolved identity metadata recorded when a WebSocket peer sends `Hello`.
#[derive(Debug, Clone)]
pub struct PeerRegistration {
    pub client_id: ClientId,
    pub display_name: String,
    pub is_agent: bool,
    pub client_kind: ClientKind,
}

/// Instant revocation and lifecycle signal pushed to live `WebSockets`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RevokeEvent {
    Jti(String),
    Board(BoardId),
    BoardDeleted(BoardId),
}

/// Live state and pub/sub channel for a single collaborative board.
#[derive(Debug)]
pub struct BoardRoom {
    pub state: Mutex<SyncServerState>,
    pub peers: Mutex<BTreeMap<ClientId, PeerPresence>>,
    /// Expiration unix timestamp (seconds) for ephemeral MCP AI peer cursors.
    pub agent_peer_expiries: Mutex<BTreeMap<ClientId, u64>>,
    pub tx: broadcast::Sender<String>,
    pub deleted: AtomicBool,
}

impl BoardRoom {
    fn new(state: SyncServerState, deleted: bool) -> Self {
        let (tx, _rx) = broadcast::channel(ROOM_BROADCAST_CAPACITY);
        Self {
            state: Mutex::new(state),
            peers: Mutex::new(BTreeMap::new()),
            agent_peer_expiries: Mutex::new(BTreeMap::new()),
            tx,
            deleted: AtomicBool::new(deleted),
        }
    }

    pub fn broadcast(&self, msg: &SyncServerMsg) {
        if let Ok(encoded) = serde_json::to_string(msg) {
            let _ = self.tx.send(encoded);
        }
    }

    pub async fn broadcast_presence(&self) {
        let peers: Vec<PeerPresence> = self.peers.lock().await.values().cloned().collect();
        self.broadcast(&SyncServerMsg::PeerPresence { peers });
    }
}

/// Multi-board coordinator backed by `BoardStore` (`SQLite` WAL).
#[derive(Debug)]
pub struct BoardHub {
    pub(crate) store: Arc<BoardStore>,
    pub(crate) rooms: Mutex<BTreeMap<BoardId, Arc<BoardRoom>>>,
    pub(super) deleted_boards: Mutex<BTreeSet<BoardId>>,
    agent_client_id: ClientId,
    agent_op_seq: AtomicU64,
    revoke_tx: broadcast::Sender<RevokeEvent>,
}

impl BoardHub {
    #[must_use]
    pub fn new(store: Arc<BoardStore>) -> Self {
        let (revoke_tx, _rx) = broadcast::channel(REVOKE_BROADCAST_CAPACITY);
        let boot_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis());
        let inst = HUB_INSTANCE_SEQ.fetch_add(1, Ordering::Relaxed);
        let agent_client_id =
            ClientId(format!("mcp-agent-{boot_ms}-{}-{inst}", std::process::id()));
        Self {
            store,
            rooms: Mutex::new(BTreeMap::new()),
            deleted_boards: Mutex::new(BTreeSet::new()),
            agent_client_id,
            agent_op_seq: AtomicU64::new(1),
            revoke_tx,
        }
    }

    /// Return `true` if `board_id` was explicitly deleted (in memory or persisted tombstone).
    pub async fn is_deleted(&self, board_id: &BoardId) -> bool {
        self.deleted_boards.lock().await.contains(board_id) || self.store.is_board_deleted(board_id)
    }

    /// Subscribe to live share-link revocation and board-deletion events.
    #[must_use]
    pub fn subscribe_revocations(&self) -> broadcast::Receiver<RevokeEvent> {
        self.revoke_tx.subscribe()
    }

    /// Broadcast a revocation or board-deletion event to connected `WebSocket` sessions.
    pub fn broadcast_revoke(&self, event: RevokeEvent) {
        let _ = self.revoke_tx.send(event);
    }

    /// Retrieve or lazily load a board room from `SQLite`, ensuring a backing metadata row exists.
    pub async fn room(&self, board_id: &BoardId) -> Arc<BoardRoom> {
        let deleted = self.deleted_boards.lock().await;
        if deleted.contains(board_id) || self.store.is_board_deleted(board_id) {
            return Arc::new(BoardRoom::new(SyncServerState::new(board_id.clone()), true));
        }
        let mut rooms = self.rooms.lock().await;
        if let Some(existing) = rooms.get(board_id) {
            return Arc::clone(existing);
        }
        let _ = self.store.ensure_board_row(board_id, now_unix_ms());
        let persisted = self.store.load_board(board_id);
        let room = Arc::new(BoardRoom::new(persisted, false));
        rooms.insert(board_id.clone(), Arc::clone(&room));
        room
    }

    /// Submit a client patch through the authoritative LWW choke point, persist, and broadcast.
    pub async fn push_patch(
        &self,
        board_id: &BoardId,
        op_id: OpId,
        patch: AtomicPatch,
    ) -> PushOutcome {
        let room = self.room(board_id).await;
        let outcome = {
            let mut state = room.state.lock().await;
            if room.deleted.load(Ordering::Acquire) {
                return PushOutcome::Rejected(SyncServerMsg::Rejected {
                    op_id,
                    reason: "board deleted".to_owned(),
                });
            }
            let outcome = state.handle_push(op_id, patch);
            self.persist_if_broadcast(board_id, &state, &outcome);
            outcome
        };
        if let PushOutcome::Broadcast(msg) = &outcome {
            room.broadcast(msg);
        }
        outcome
    }

    /// Execute a state mutation on a board room under its lock, persisting and broadcasting the outcome.
    pub(crate) async fn commit_agent_state<T>(
        &self,
        board_id: &BoardId,
        apply: impl FnOnce(&mut SyncServerState, OpId) -> Result<(PushOutcome, T), String>,
    ) -> Result<(u64, T), String> {
        let room = self.room(board_id).await;
        let op_id = self.next_agent_op_id();
        let (outcome, seq, extra) = {
            let mut state = room.state.lock().await;
            if room.deleted.load(Ordering::Acquire) {
                return Err("board deleted".to_owned());
            }
            let (outcome, extra) = apply(&mut state, op_id)?;
            self.persist_if_broadcast(board_id, &state, &outcome);
            (outcome, state.server_seq, extra)
        };
        let seq = finish_agent_outcome(&room, outcome, seq)?;
        Ok((seq, extra))
    }

    /// Resolve a `Command` built from current board state, push through the LWW choke point, persist, and broadcast.
    pub(crate) async fn commit_agent_cmd<T>(
        &self,
        board_id: &BoardId,
        build: impl FnOnce(&SyncServerState) -> Result<(Command, T), String>,
    ) -> Result<(u64, usize, T), String> {
        let (seq, (ops_len, extra)) = self
            .commit_agent_state(board_id, |state, op_id| {
                let (cmd, extra) = build(state)?;
                let patch =
                    resolve_command(&state.doc, &cmd).map_err(|r| format!("rejected: {r:?}"))?;
                let ops_len = patch.ops.len();
                Ok((state.handle_push(op_id, patch), (ops_len, extra)))
            })
            .await?;
        Ok((seq, ops_len, extra))
    }

    /// Dispatch a high-level `Command` from an MCP AI peer through the exact same choke point.
    ///
    /// # Errors
    /// Returns a human-readable rejection string if command validation fails or the board is deleted.
    pub async fn dispatch_agent_command(
        &self,
        board_id: &BoardId,
        cmd: &Command,
    ) -> Result<(u64, usize), String> {
        let (seq, ops_len, ()) = self
            .commit_agent_cmd(board_id, |_| Ok((cmd.clone(), ())))
            .await?;
        Ok((seq, ops_len))
    }

    /// 1-click undo of an entire AI agent turn across all connected peers.
    ///
    /// # Errors
    /// Returns an error message if the turn ID is unknown or the board is deleted.
    pub async fn undo_agent_turn(
        &self,
        board_id: &BoardId,
        turn: &AgentTurnId,
    ) -> Result<u64, String> {
        let (seq, ()) = self
            .commit_agent_state(board_id, |state, op_id| {
                Ok((state.undo_agent_turn(op_id, turn), ()))
            })
            .await?;
        Ok(seq)
    }

    /// Merge a client `Loro` text CRDT delta, persist snapshot to `SQLite`, and broadcast to room peers.
    pub async fn apply_text_update(
        &self,
        board_id: &BoardId,
        client_id: ClientId,
        update_b64: String,
        agent_turn: Option<AgentTurnId>,
    ) {
        let room = self.room(board_id).await;
        let maybe_msg = {
            let mut state = room.state.lock().await;
            if room.deleted.load(Ordering::Acquire) {
                return;
            }
            match state.handle_text_update(client_id, update_b64, agent_turn) {
                Ok(Some(msg)) => {
                    if let Err(err) = self.store.persist_text_snapshot(&state) {
                        eprintln!(
                            "[canvas-server] persist text error on {}: {err}",
                            board_id.0
                        );
                    }
                    Some(msg)
                }
                Ok(None) => None,
                Err(err) => {
                    eprintln!("[canvas-server] text update error on {}: {err}", board_id.0);
                    None
                }
            }
        };
        if let Some(msg) = maybe_msg {
            room.broadcast(&msg);
        }
    }

    /// Collaboratively splice a card's Markdown/LaTeX text from an MCP AI peer via `Loro` CRDT.
    ///
    /// # Errors
    /// Returns an error if the target card node does not exist or the board is deleted.
    pub async fn edit_agent_card_text(
        &self,
        board_id: &BoardId,
        node_id: &str,
        splice: &Utf16Splice,
        agent_turn: Option<AgentTurnId>,
    ) -> Result<String, String> {
        let room = self.room(board_id).await;
        let (maybe_msg, updated_text) = {
            let mut state = room.state.lock().await;
            if room.deleted.load(Ordering::Acquire) {
                return Err("board deleted".to_owned());
            }
            let text_key = state
                .doc
                .nodes
                .get(&NodeId(node_id.to_owned()))
                .and_then(|n| match &n.kind {
                    NodeKind::Card { text_key, .. } => Some(text_key.clone()),
                    _ => None,
                })
                .ok_or_else(|| format!("card node not found: {node_id}"))?;
            let msg = state.apply_agent_text_splice(&text_key, splice, agent_turn);
            if msg.is_some()
                && let Err(err) = self.store.persist_text_snapshot(&state)
            {
                eprintln!(
                    "[canvas-server] persist text error on {}: {err}",
                    board_id.0
                );
            }
            let text = state.text.get_text(&text_key);
            (msg, text)
        };
        if let Some(msg) = maybe_msg {
            room.broadcast(&msg);
        }
        Ok(updated_text)
    }

    /// Project the canonical world-space Semantic Tree for a board (used by MCP AI peers).
    pub async fn semantic_tree(&self, board_id: &BoardId) -> (u64, SemanticTree) {
        let room = self.room(board_id).await;
        let state = room.state.lock().await;
        let tree = project_semantic_tree(&state.doc, &state.text, None);
        (state.server_seq, tree)
    }

    /// Generate a collision-free node ID for MCP agent-created nodes.
    #[must_use]
    pub fn next_agent_node_id(&self, prefix: &str) -> NodeId {
        let seq = self.agent_op_seq.fetch_add(1, Ordering::Relaxed);
        let ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis());
        NodeId(format!("{prefix}-mcp-{ms}-{seq}"))
    }

    fn persist_if_broadcast(
        &self,
        board_id: &BoardId,
        state: &SyncServerState,
        outcome: &PushOutcome,
    ) {
        if matches!(outcome, PushOutcome::Broadcast(_))
            && let Some(last) = state.op_log().last()
            && let Err(err) = self.store.persist_commit(state, last)
        {
            eprintln!("[canvas-server] persist error on {}: {err}", board_id.0);
        }
    }

    /// Count total active `WebSocket` peers across all rooms.
    pub async fn active_peer_count(&self) -> usize {
        let active_rooms: Vec<Arc<BoardRoom>> = {
            let rooms = self.rooms.lock().await;
            rooms.values().cloned().collect()
        };
        let mut total = 0_usize;
        for room in active_rooms {
            total = total.saturating_add(room.peers.lock().await.len());
        }
        total
    }

    /// Register or refresh a peer's presence entry when `Hello` arrives.
    pub async fn register_peer(&self, room: &BoardRoom, reg: PeerRegistration) {
        let hue = deterministic_peer_hue(&reg.client_id);
        let mut presence = PeerPresence::resting(
            reg.client_id.clone(),
            reg.display_name,
            reg.client_kind,
            hue,
        );
        presence.is_agent = reg.is_agent;
        room.peers.lock().await.insert(reg.client_id, presence);
        room.broadcast_presence().await;
    }

    fn next_agent_op_id(&self) -> OpId {
        let seq = self.agent_op_seq.fetch_add(1, Ordering::Relaxed);
        OpId {
            client: self.agent_client_id.clone(),
            seq,
        }
    }
}

fn finish_agent_outcome(room: &BoardRoom, outcome: PushOutcome, seq: u64) -> Result<u64, String> {
    match outcome {
        PushOutcome::Broadcast(msg) => {
            room.broadcast(&msg);
            Ok(seq)
        }
        PushOutcome::IdempotentAck(_) => Err("internal mcp op_id collision".to_owned()),
        PushOutcome::Rejected(SyncServerMsg::Rejected { reason, .. }) => Err(reason),
        PushOutcome::Rejected(_) => Err("rejected".to_owned()),
    }
}
