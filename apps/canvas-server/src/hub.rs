use crate::store::{BoardStore, BoardSummary};
use canvas_engine::resolve_command;
use canvas_schema::{
    AgentTurnId, AtomicPatch, BoardId, ClientId, Command, NodeKind, OpId, PeerPresence,
    SemanticNode, SemanticRole, SemanticTree, SyncServerMsg, deterministic_peer_hue,
};
use canvas_sync::{PushOutcome, SyncServerState};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::{Mutex, broadcast};

const ROOM_BROADCAST_CAPACITY: usize = 256;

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
}

impl BoardHub {
    #[must_use]
    pub fn new(store: Arc<BoardStore>) -> Self {
        Self {
            store,
            rooms: Mutex::new(BTreeMap::new()),
            agent_op_seq: AtomicU64::new(1),
        }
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

    /// Project the canonical world-space Semantic Tree for a board (used by MCP AI peers).
    pub async fn semantic_tree(&self, board_id: &BoardId) -> (u64, SemanticTree) {
        let room = self.room(board_id).await;
        let state = room.state.lock().await;
        let mut nodes: Vec<SemanticNode> = state
            .doc
            .nodes
            .values()
            .map(|n| {
                let (role, label) = match &n.kind {
                    NodeKind::Card { text_key, .. } => (SemanticRole::Card, text_key.clone()),
                    NodeKind::Ink(_) => (SemanticRole::InkStroke, "Ink stroke".to_owned()),
                    NodeKind::Media { .. } => (SemanticRole::Media, "Media".to_owned()),
                    NodeKind::Widget { bundle_id, .. } => {
                        (SemanticRole::Widget, format!("Widget {bundle_id}"))
                    }
                };
                SemanticNode {
                    id: n.id.clone(),
                    role,
                    label,
                    screen_rect: n.bounds,
                    children: Vec::new(),
                }
            })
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
