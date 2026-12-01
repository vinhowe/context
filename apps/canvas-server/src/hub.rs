use crate::share::now_unix_secs;
use crate::store::{
    BoardListFilter, BoardMetaPatch, BoardStore, BoardSummary, CreateBoardInput, StoreError,
    now_unix_ms,
};
use canvas_engine::{project_semantic_tree, resolve_command};
use canvas_math::Rect;
use canvas_schema::{
    AgentTurnId, AtomicPatch, BoardId, ClientId, ClientKind, Command, NodeId, NodeKind, OpId,
    PeerPresence, SemanticTree, SyncServerMsg, deterministic_peer_hue, is_safe_widget_snapshot_url,
};
use canvas_sync::{PushOutcome, SyncServerState, TextCrdt, Utf16Splice};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::{Mutex, broadcast};

/// Payload for updating an existing AI widget node via `BoardHub::update_agent_widget`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WidgetUpdateSpec {
    pub node_id: String,
    pub title: Option<String>,
    pub html: Option<String>,
    pub state_json: Option<String>,
    pub summary: Option<String>,
    pub snapshot_data_url: Option<String>,
    pub error_message: Option<String>,
    pub agent_turn: Option<AgentTurnId>,
}

/// Pure-Rust cached snapshot & state view returned by `BoardHub::widget_snapshots`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WidgetSnapshotRecord {
    pub node_id: String,
    pub bundle_id: String,
    pub title: Option<String>,
    pub summary: Option<String>,
    pub state_json: String,
    pub snapshot_data_url: Option<String>,
    pub error_message: Option<String>,
    pub bounds: Rect,
}

/// Handwriting OCR writeback record applied to an existing `NodeKind::Ink` node.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InkOcrWriteback {
    pub node_id: String,
    pub ocr_text: String,
    pub ocr_confidence: Option<f32>,
    pub ocr_lang: Option<String>,
    pub ocr_updated_at_ms: Option<i64>,
}

const ROOM_BROADCAST_CAPACITY: usize = 256;
const REVOKE_BROADCAST_CAPACITY: usize = 64;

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
    fn new(state: SyncServerState) -> Self {
        let (tx, _rx) = broadcast::channel(ROOM_BROADCAST_CAPACITY);
        Self {
            state: Mutex::new(state),
            peers: Mutex::new(BTreeMap::new()),
            agent_peer_expiries: Mutex::new(BTreeMap::new()),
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
    pub(crate) store: Arc<BoardStore>,
    pub(crate) rooms: Mutex<BTreeMap<BoardId, Arc<BoardRoom>>>,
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

    /// Generate a collision-free node ID for MCP agent-created nodes.
    #[must_use]
    pub fn next_agent_node_id(&self, prefix: &str) -> NodeId {
        let seq = self.agent_op_seq.fetch_add(1, Ordering::Relaxed);
        let ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis());
        NodeId(format!("{prefix}-mcp-{ms}-{seq}"))
    }

    /// Update an existing `NodeKind::Widget` node via `resolve_command` + `persist_commit` + broadcast.
    ///
    /// # Errors
    /// Returns an error if validation fails or the target widget node does not exist.
    pub async fn update_agent_widget(
        &self,
        board_id: &BoardId,
        spec: &WidgetUpdateSpec,
    ) -> Result<u64, String> {
        if let Some(state_json) = spec.state_json.as_deref()
            && serde_json::from_str::<serde_json::Value>(state_json).is_err()
        {
            return Err("invalid widget state_json".to_owned());
        }
        if let Some(url) = spec.snapshot_data_url.as_deref()
            && !is_safe_widget_snapshot_url(url)
        {
            return Err("unsafe or oversized widget snapshot_data_url".to_owned());
        }

        let room = self.room(board_id).await;
        let op_id = self.next_agent_op_id();
        let (outcome, seq) = {
            let mut state = room.state.lock().await;
            if room.deleted.load(Ordering::Acquire) {
                return Err("board deleted".to_owned());
            }
            let Some(mut updated) = state.doc.nodes.get(&NodeId(spec.node_id.clone())).cloned()
            else {
                return Err(format!("widget node not found: {}", spec.node_id));
            };
            apply_widget_update_fields(&mut updated, spec)?;
            let cmd = Command::UpdateNodes {
                nodes: vec![updated],
                agent_turn: spec.agent_turn.clone(),
            };
            let patch =
                resolve_command(&state.doc, &cmd).map_err(|r| format!("rejected: {r:?}"))?;
            let outcome = state.handle_push(op_id, patch);
            self.persist_if_broadcast(board_id, &state, &outcome);
            (outcome, state.server_seq)
        };
        finish_agent_outcome(&room, outcome, seq)
    }

    /// Read pure-Rust cached widget snapshot(s) and state without spawning any browser.
    pub async fn widget_snapshots(
        &self,
        board_id: &BoardId,
        node_id: Option<&NodeId>,
    ) -> (u64, Vec<WidgetSnapshotRecord>) {
        let room = self.room(board_id).await;
        let state = room.state.lock().await;
        let records = state
            .doc
            .nodes
            .values()
            .filter(|n| node_id.is_none_or(|target| &n.id == target))
            .filter_map(|n| match &n.kind {
                NodeKind::Widget {
                    bundle_id,
                    state_json,
                    title,
                    snapshot_data_url,
                    summary,
                    error_message,
                    ..
                } => Some(WidgetSnapshotRecord {
                    node_id: n.id.0.clone(),
                    bundle_id: bundle_id.clone(),
                    title: title.clone(),
                    summary: summary.clone(),
                    state_json: state_json.clone(),
                    snapshot_data_url: snapshot_data_url.clone(),
                    error_message: error_message.clone(),
                    bounds: n.bounds,
                }),
                _ => None,
            })
            .collect();
        (state.server_seq, records)
    }

    /// Write OCR metadata back onto one or more `NodeKind::Ink` strokes via `persist_commit`.
    ///
    /// # Errors
    /// Returns an error if `updates` is empty, confidence is invalid, the board is deleted, or a stroke ID is missing.
    pub async fn write_ink_ocr(
        &self,
        board_id: &BoardId,
        updates: &[InkOcrWriteback],
        agent_turn: Option<AgentTurnId>,
    ) -> Result<(u64, usize), String> {
        if updates.is_empty() {
            return Err("missing OCR updates".to_owned());
        }
        for item in updates {
            if let Some(conf) = item.ocr_confidence
                && (!conf.is_finite() || !(0.0..=1.0).contains(&conf))
            {
                return Err(format!("invalid ocr_confidence for {}", item.node_id));
            }
        }
        let room = self.room(board_id).await;
        let op_id = self.next_agent_op_id();
        let (outcome, seq, count) = {
            let mut state = room.state.lock().await;
            if room.deleted.load(Ordering::Acquire) {
                return Err("board deleted".to_owned());
            }
            let mut next_nodes = Vec::with_capacity(updates.len());
            for item in updates {
                let Some(mut node) = state.doc.nodes.get(&NodeId(item.node_id.clone())).cloned()
                else {
                    return Err(format!("ink node not found: {}", item.node_id));
                };
                apply_ink_ocr_fields(&mut node, item)?;
                next_nodes.push(node);
            }
            let count = next_nodes.len();
            let cmd = Command::UpdateNodes {
                nodes: next_nodes,
                agent_turn,
            };
            let patch =
                resolve_command(&state.doc, &cmd).map_err(|r| format!("rejected: {r:?}"))?;
            let outcome = state.handle_push(op_id, patch);
            self.persist_if_broadcast(board_id, &state, &outcome);
            (outcome, state.server_seq, count)
        };
        let seq = finish_agent_outcome(&room, outcome, seq)?;
        Ok((seq, count))
    }

    pub(crate) fn persist_if_broadcast(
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
    pub async fn register_peer(&self, room: &BoardRoom, reg: PeerRegistration) {
        let hue = deterministic_peer_hue(&reg.client_id);
        let presence = PeerPresence {
            client_id: reg.client_id.clone(),
            display_name: reg.display_name,
            is_agent: reg.is_agent,
            client_kind: reg.client_kind,
            cursor: None,
            tool: "select".to_owned(),
            hue,
            wet_ink: None,
            ephemeral: None,
        };
        room.peers.lock().await.insert(reg.client_id, presence);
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

    pub(crate) fn next_agent_op_id(&self) -> OpId {
        let seq = self.agent_op_seq.fetch_add(1, Ordering::Relaxed);
        OpId {
            client: ClientId("mcp-agent".to_owned()),
            seq,
        }
    }
}

pub(crate) fn finish_agent_outcome(
    room: &BoardRoom,
    outcome: PushOutcome,
    seq: u64,
) -> Result<u64, String> {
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

fn apply_widget_update_fields(
    node: &mut canvas_schema::Node,
    spec: &WidgetUpdateSpec,
) -> Result<(), String> {
    let NodeKind::Widget {
        title,
        html,
        state_json,
        summary,
        snapshot_data_url,
        error_message,
        ..
    } = &mut node.kind
    else {
        return Err(format!("node is not a widget: {}", node.id.0));
    };
    if let Some(t) = &spec.title {
        *title = non_empty_opt(t);
    }
    if let Some(h) = &spec.html {
        *html = non_empty_opt(h);
    }
    if let Some(sj) = &spec.state_json {
        state_json.clone_from(sj);
    }
    if let Some(sum) = &spec.summary {
        *summary = non_empty_opt(sum);
    }
    if let Some(snap) = &spec.snapshot_data_url {
        *snapshot_data_url = non_empty_opt(snap);
    }
    if let Some(err) = &spec.error_message {
        *error_message = non_empty_opt(err);
    }
    Ok(())
}

fn apply_ink_ocr_fields(
    node: &mut canvas_schema::Node,
    item: &InkOcrWriteback,
) -> Result<(), String> {
    let NodeKind::Ink(stroke) = &mut node.kind else {
        return Err(format!("node is not an ink stroke: {}", node.id.0));
    };
    if item.ocr_text.trim().is_empty()
        && stroke
            .ocr_text
            .as_deref()
            .is_some_and(|t| !t.trim().is_empty())
    {
        return Ok(());
    }
    stroke.ocr_text = Some(item.ocr_text.clone());
    stroke.ocr_confidence = item.ocr_confidence;
    stroke.ocr_lang = item.ocr_lang.as_deref().and_then(non_empty_opt);
    stroke.ocr_updated_at_ms = item.ocr_updated_at_ms;
    Ok(())
}

fn non_empty_opt(s: &str) -> Option<String> {
    if s.trim().is_empty() {
        None
    } else {
        Some(s.to_owned())
    }
}
