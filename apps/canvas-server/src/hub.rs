use crate::store::{BoardStore, BoardSummary};
use canvas_engine::resolve_command;
use canvas_layout::layout_card_markdown;
use canvas_schema::{
    AgentTurnId, AtomicPatch, BoardId, ClientId, Command, NodeKind, OpId, PeerPresence,
    SemanticNode, SemanticRole, SemanticTree, SyncServerMsg, deterministic_peer_hue,
};
use canvas_sync::{PushOutcome, SyncServerState, TextCrdt, Utf16Splice};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::{Mutex, broadcast};

const ROOM_BROADCAST_CAPACITY: usize = 256;
const REVOKE_BROADCAST_CAPACITY: usize = 64;

/// Instant revocation signal pushed to live guest `WebSockets`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RevokeEvent {
    Jti(String),
    Board(BoardId),
}

/// Live state and pub/sub channel for a single collaborative board.
#[derive(Debug)]
pub struct BoardRoom {
    pub state: Mutex<SyncServerState>,
    pub peers: Mutex<BTreeMap<ClientId, PeerPresence>>,
    pub tx: broadcast::Sender<String>,
}

impl BoardRoom {
    fn new(state: SyncServerState) -> Self {
        let (tx, _rx) = broadcast::channel(ROOM_BROADCAST_CAPACITY);
        Self {
            state: Mutex::new(state),
            peers: Mutex::new(BTreeMap::new()),
            tx,
        }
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
            agent_op_seq: AtomicU64::new(1),
            revoke_tx,
        }
    }

    /// Subscribe to live share-link revocation events so guest sockets close immediately.
    #[must_use]
    pub fn subscribe_revocations(&self) -> broadcast::Receiver<RevokeEvent> {
        self.revoke_tx.subscribe()
    }

    /// Broadcast a revocation event to all connected guest WebSocket sessions.
    pub fn broadcast_revoke(&self, event: RevokeEvent) {
        let _ = self.revoke_tx.send(event);
    }

    /// Retrieve or lazily load a board room from `SQLite`.
    pub async fn room(&self, board_id: &BoardId) -> Arc<BoardRoom> {
        let mut rooms = self.rooms.lock().await;
        if let Some(existing) = rooms.get(board_id) {
            return Arc::clone(existing);
        }
        let persisted = self.store.load_board(board_id);
        let room = Arc::new(BoardRoom::new(persisted));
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
    /// Returns a human-readable rejection string if command validation fails.
    pub async fn dispatch_agent_command(
        &self,
        board_id: &BoardId,
        cmd: &Command,
    ) -> Result<(u64, usize), String> {
        let room = self.room(board_id).await;
        let op_id = self.next_agent_op_id();
        let (outcome, seq, ops_len) = {
            let mut state = room.state.lock().await;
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
    /// Returns an error message if the turn ID is unknown.
    pub async fn undo_agent_turn(
        &self,
        board_id: &BoardId,
        turn: &AgentTurnId,
    ) -> Result<u64, String> {
        let room = self.room(board_id).await;
        let op_id = self.next_agent_op_id();
        let (outcome, seq) = {
            let mut state = room.state.lock().await;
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
    /// Returns an error if the target card node does not exist.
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
        let mut nodes: Vec<SemanticNode> = state
            .doc
            .nodes
            .values()
            .map(|n| project_server_semantic_node(n, &state.text))
            .collect();
        nodes.sort_by(|a, b| {
            a.screen_rect
                .y
                .total_cmp(&b.screen_rect.y)
                .then_with(|| a.screen_rect.x.total_cmp(&b.screen_rect.x))
        });
        (
            state.server_seq,
            SemanticTree {
                reading_order: nodes,
            },
        )
    }

    /// List all boards combining persisted `SQLite` rows and any live in-memory rooms.
    pub async fn list_boards(&self) -> Vec<BoardSummary> {
        let mut merged: BTreeMap<String, BoardSummary> = self
            .store
            .list_persisted_boards()
            .into_iter()
            .map(|b| (b.id.clone(), b))
            .collect();
        let active_rooms: Vec<(BoardId, Arc<BoardRoom>)> = {
            let rooms = self.rooms.lock().await;
            rooms
                .iter()
                .map(|(id, room)| (id.clone(), Arc::clone(room)))
                .collect()
        };
        for (id, room) in active_rooms {
            let state = room.state.lock().await;
            merged.insert(
                id.0.clone(),
                BoardSummary {
                    id: id.0,
                    server_seq: state.server_seq,
                    node_count: state.doc.nodes.len(),
                },
            );
        }
        merged.into_values().collect()
    }

    /// Count total active WebSocket peers across all rooms.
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

    fn next_agent_op_id(&self) -> OpId {
        let seq = self.agent_op_seq.fetch_add(1, Ordering::Relaxed);
        OpId {
            client: ClientId("mcp-agent".to_owned()),
            seq,
        }
    }
}

fn project_server_semantic_node(
    n: &canvas_schema::Node,
    text_crdt: &canvas_sync::LoroTextCrdt,
) -> SemanticNode {
    let (role, label, heading_level, spoken_math, math_ml, markdown_source) = match &n.kind {
        NodeKind::Card { text_key, .. } => {
            let source = text_crdt.get_text(text_key);
            let layout = layout_card_markdown(&source, n.bounds.width);
            let label = if layout.spoken_text.is_empty() {
                text_key.clone()
            } else {
                layout.spoken_text.clone()
            };
            (
                SemanticRole::Card,
                label,
                layout.heading_level,
                layout.math_ml.as_ref().map(|_| layout.spoken_text),
                layout.math_ml,
                Some(source),
            )
        }
        NodeKind::Ink(_) => (
            SemanticRole::InkStroke,
            "Ink stroke".to_owned(),
            None,
            None,
            None,
            None,
        ),
        NodeKind::Media { .. } => (
            SemanticRole::Media,
            "Media".to_owned(),
            None,
            None,
            None,
            None,
        ),
        NodeKind::Widget { bundle_id, .. } => (
            SemanticRole::Widget,
            format!("Widget {bundle_id}"),
            None,
            None,
            None,
            None,
        ),
    };
    SemanticNode {
        id: n.id.clone(),
        role,
        label,
        screen_rect: n.bounds,
        children: Vec::new(),
        heading_level,
        spoken_math,
        math_ml,
        markdown_source,
    }
}
