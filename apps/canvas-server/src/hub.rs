use crate::share::now_unix_secs;
use crate::store::{
    BoardListFilter, BoardMetaPatch, BoardStore, BoardSummary, CreateBoardInput, StoreError,
    now_unix_ms,
};
use canvas_engine::{project_semantic_tree, resolve_command};
use canvas_schema::{
    AgentTurnId, AtomicPatch, BoardId, ClientId, Command, NodeKind, OpId, PeerPresence,
    SemanticTree, SyncServerMsg, deterministic_peer_hue,
};
use canvas_sync::{PushOutcome, SyncServerState, TextCrdt, Utf16Splice};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use tokio::sync::{Mutex, broadcast};

const ROOM_BROADCAST_CAPACITY: usize = 256;
const REVOKE_BROADCAST_CAPACITY: usize = 64;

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
    pub tx: broadcast::Sender<String>,
    pub deleted: AtomicBool,
}

impl BoardRoom {
    fn new(state: SyncServerState) -> Self {
        let (tx, _rx) = broadcast::channel(ROOM_BROADCAST_CAPACITY);
        Self {
            state: Mutex::new(state),
            peers: Mutex::new(BTreeMap::new()),
            tx,
            deleted: AtomicBool::new(false),
        }
    }

    fn new_deleted(state: SyncServerState) -> Self {
        let room = Self::new(state);
        room.deleted.store(true, Ordering::Release);
        room
    }

    pub fn broadcast(&self, msg: &SyncServerMsg) {
        if let Ok(encoded) = serde_json::to_string(msg) {
            let _ = self.tx.send(encoded);
        }
    }

    pub async fn broadcast_presence(&self) {
        let list: Vec<PeerPresence> = {
            let peers = self.peers.lock().await;
            peers.values().cloned().collect()
        };
        self.broadcast(&SyncServerMsg::PeerPresence { peers: list });
    }
}

/// Multi-board coordinator backed by `BoardStore` (`SQLite` WAL).
#[derive(Debug)]
pub struct BoardHub {
    store: Arc<BoardStore>,
    rooms: Mutex<BTreeMap<BoardId, Arc<BoardRoom>>>,
    deleted_boards: Mutex<BTreeSet<BoardId>>,
    agent_op_seq: AtomicU64,
    revoke_tx: broadcast::Sender<RevokeEvent>,
}

impl BoardHub {
    #[must_use]
    pub fn new(store: Arc<BoardStore>) -> Self {
        let (revoke_tx, _rx) = broadcast::channel(REVOKE_BROADCAST_CAPACITY);
        Self {
            store,
            rooms: Mutex::new(BTreeMap::new()),
            deleted_boards: Mutex::new(BTreeSet::new()),
            agent_op_seq: AtomicU64::new(1),
            revoke_tx,
        }
    }

    /// Seed the default board when the store is empty, index `FTS5`, and load its room if present.
    ///
    /// # Errors
    /// Returns an error string if database initialization or `FTS5` indexing fails.
    pub async fn bootstrap_default_board(&self, default_id: &BoardId) -> Result<(), String> {
        self.store
            .ensure_default_board(default_id, "Home", now_unix_ms())?;
        if self.store.board_exists(default_id) {
            self.refresh_fts(default_id).await?;
            let _ = self.room(default_id).await;
        }
        Ok(())
    }

    /// Return `true` if `board_id` was explicitly deleted during this hub's lifetime.
    pub async fn is_deleted(&self, board_id: &BoardId) -> bool {
        self.deleted_boards.lock().await.contains(board_id)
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
        if deleted.contains(board_id) {
            return Arc::new(BoardRoom::new_deleted(SyncServerState::new(
                board_id.clone(),
            )));
        }
        let mut rooms = self.rooms.lock().await;
        if let Some(existing) = rooms.get(board_id) {
            return Arc::clone(existing);
        }
        let _ = self.store.ensure_board_row(board_id, now_unix_ms());
        let persisted = self.store.load_board(board_id);
        let room = Arc::new(BoardRoom::new(persisted));
        rooms.insert(board_id.clone(), Arc::clone(&room));
        room
    }

    /// Create a new board, clear any prior deleted tombstone, and index `FTS5`.
    ///
    /// # Errors
    /// Returns `StoreError` if validation fails, parent folder is missing, or ID conflicts.
    pub async fn create_board(&self, input: &CreateBoardInput) -> Result<BoardSummary, StoreError> {
        let mut deleted = self.deleted_boards.lock().await;
        let summary = self.store.create_board(input, now_unix_ms())?;
        deleted.remove(&input.board_id);
        drop(deleted);
        let _ = self.refresh_fts(&input.board_id).await;
        Ok(summary)
    }

    /// Fetch a single board's summary, merging live `server_seq` and `node_count` if active.
    ///
    /// # Errors
    /// Returns `StoreError` if querying `SQLite` fails.
    pub async fn get_board(&self, board_id: &BoardId) -> Result<Option<BoardSummary>, StoreError> {
        if self.is_deleted(board_id).await {
            return Ok(None);
        }
        let Some(mut summary) = self.store.get_board_summary(board_id)? else {
            return Ok(None);
        };
        self.merge_active_room_counts(board_id, &mut summary).await;
        Ok(Some(summary))
    }

    /// Update a board's metadata and refresh its `FTS5` index.
    ///
    /// # Errors
    /// Returns `StoreError` on invalid input, missing target folder, or `SQLite` error.
    pub async fn update_board(
        &self,
        board_id: &BoardId,
        patch: &BoardMetaPatch,
    ) -> Result<Option<BoardSummary>, StoreError> {
        if self.is_deleted(board_id).await {
            return Ok(None);
        }
        let Some(mut summary) = self
            .store
            .update_board_meta(board_id, patch, now_unix_ms())?
        else {
            return Ok(None);
        };
        self.merge_active_room_counts(board_id, &mut summary).await;
        let _ = self.refresh_fts(board_id).await;
        Ok(Some(summary))
    }

    /// Delete a board, evict its live room, revoke share links, and close connected sockets.
    ///
    /// # Errors
    /// Returns `StoreError::Internal` if deleting from `SQLite` fails.
    pub async fn delete_board(&self, board_id: &BoardId) -> Result<bool, StoreError> {
        let existing_room = {
            let mut deleted = self.deleted_boards.lock().await;
            let mut rooms = self.rooms.lock().await;
            let room = rooms.remove(board_id);
            if room.is_none() && !self.store.board_exists(board_id) {
                return Ok(false);
            }
            deleted.insert(board_id.clone());
            if let Some(r) = &room {
                r.deleted.store(true, Ordering::Release);
            }
            room
        };
        drop(existing_room);
        let _ = self
            .store
            .revoke_all_board_share_links(&board_id.0, now_unix_secs());
        self.broadcast_revoke(RevokeEvent::BoardDeleted(board_id.clone()));
        self.store
            .delete_board(board_id)
            .map_err(StoreError::Internal)
    }

    /// Re-project `board_id`'s canonical `SemanticTree` and update its `SQLite` `FTS5` index.
    ///
    /// # Errors
    /// Returns an error string if re-indexing `board_id` in `SQLite` fails.
    pub async fn refresh_fts(&self, board_id: &BoardId) -> Result<(), String> {
        if self.is_deleted(board_id).await {
            return Ok(());
        }
        let existing_room = { self.rooms.lock().await.get(board_id).cloned() };
        if let Some(room) = existing_room {
            let state = room.state.lock().await;
            if room.deleted.load(Ordering::Acquire) {
                return Ok(());
            }
            return self.store.reindex_board_fts(&state);
        }
        if self.store.board_exists(board_id) {
            let state = self.store.load_board(board_id);
            return self.store.reindex_board_fts(&state);
        }
        Ok(())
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
            if matches!(outcome, PushOutcome::Broadcast(_))
                && let Some(last) = state.op_log().last()
                && let Err(err) = self.store.persist_commit(&state, last)
            {
                eprintln!("[canvas-server] persist error on {}: {err}", board_id.0);
            }
            outcome
        };
        if let PushOutcome::Broadcast(msg) = &outcome {
            room.broadcast(msg);
        }
        outcome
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
        let room = self.room(board_id).await;
        let op_id = self.next_agent_op_id();
        let (outcome, seq, ops_len) = {
            let mut state = room.state.lock().await;
            if room.deleted.load(Ordering::Acquire) {
                return Err("board deleted".to_owned());
            }
            let patch = resolve_command(&state.doc, cmd).map_err(|r| format!("rejected: {r:?}"))?;
            let ops_len = patch.ops.len();
            let outcome = state.handle_push(op_id, patch);
            if matches!(outcome, PushOutcome::Broadcast(_))
                && let Some(last) = state.op_log().last()
                && let Err(err) = self.store.persist_commit(&state, last)
            {
                eprintln!("[canvas-server] persist error on {}: {err}", board_id.0);
            }
            (outcome, state.server_seq, ops_len)
        };
        match outcome {
            PushOutcome::Broadcast(msg) => {
                room.broadcast(&msg);
                Ok((seq, ops_len))
            }
            PushOutcome::IdempotentAck(_) => Ok((seq, ops_len)),
            PushOutcome::Rejected(SyncServerMsg::Rejected { reason, .. }) => Err(reason),
            PushOutcome::Rejected(_) => Err("rejected".to_owned()),
        }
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
        let room = self.room(board_id).await;
        let op_id = self.next_agent_op_id();
        let (outcome, seq) = {
            let mut state = room.state.lock().await;
            if room.deleted.load(Ordering::Acquire) {
                return Err("board deleted".to_owned());
            }
            let outcome = state.undo_agent_turn(op_id, turn);
            if matches!(outcome, PushOutcome::Broadcast(_))
                && let Some(last) = state.op_log().last()
                && let Err(err) = self.store.persist_commit(&state, last)
            {
                eprintln!("[canvas-server] persist error on {}: {err}", board_id.0);
            }
            (outcome, state.server_seq)
        };
        match outcome {
            PushOutcome::Broadcast(msg) => {
                room.broadcast(&msg);
                Ok(seq)
            }
            PushOutcome::IdempotentAck(_) => Ok(seq),
            PushOutcome::Rejected(SyncServerMsg::Rejected { reason, .. }) => Err(reason),
            PushOutcome::Rejected(_) => Err("rejected".to_owned()),
        }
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
                .get(&canvas_schema::NodeId(node_id.to_owned()))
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

    /// List persisted boards matching `filter`, updating live `server_seq` and `node_count` from active rooms.
    pub async fn list_boards(&self, filter: &BoardListFilter) -> Vec<BoardSummary> {
        let mut summaries = self.store.list_persisted_boards(filter);
        let active_rooms: BTreeMap<String, Arc<BoardRoom>> = {
            let rooms = self.rooms.lock().await;
            rooms
                .iter()
                .map(|(id, room)| (id.0.clone(), Arc::clone(room)))
                .collect()
        };
        for summary in &mut summaries {
            if let Some(room) = active_rooms.get(&summary.id) {
                let state = room.state.lock().await;
                summary.server_seq = state.server_seq;
                summary.node_count = state.doc.nodes.len();
            }
        }
        summaries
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
    pub async fn register_peer(
        &self,
        room: &BoardRoom,
        client_id: ClientId,
        display_name: String,
        is_agent: bool,
    ) {
        let hue = deterministic_peer_hue(&client_id);
        let presence = PeerPresence {
            client_id: client_id.clone(),
            display_name,
            is_agent,
            cursor: None,
            tool: "select".to_owned(),
            hue,
            wet_ink: None,
        };
        room.peers.lock().await.insert(client_id, presence);
        room.broadcast_presence().await;
    }

    async fn merge_active_room_counts(&self, board_id: &BoardId, summary: &mut BoardSummary) {
        let maybe_room = { self.rooms.lock().await.get(board_id).cloned() };
        if let Some(room) = maybe_room {
            let state = room.state.lock().await;
            summary.server_seq = state.server_seq;
            summary.node_count = state.doc.nodes.len();
        }
    }

    fn next_agent_op_id(&self) -> OpId {
        let seq = self.agent_op_seq.fetch_add(1, Ordering::Relaxed);
        OpId {
            client: ClientId("mcp-agent".to_owned()),
            seq,
        }
    }
}
