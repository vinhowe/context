use crate::AppState;
use crate::hub::BoardRoom;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::response::IntoResponse;
use canvas_schema::{BoardId, ClientId, SyncClientMsg, SyncServerMsg};
use canvas_sync::PushOutcome;
use std::sync::Arc;
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::mpsc;

const DIRECT_CHANNEL_CAPACITY: usize = 64;

struct SocketSession {
    board_id: BoardId,
    state: Arc<AppState>,
    room: Arc<BoardRoom>,
    direct_tx: mpsc::Sender<String>,
    client_id: Option<ClientId>,
}

impl SocketSession {
    async fn handle_incoming(
        &mut self,
        msg: Option<Result<Message, axum::Error>>,
    ) -> Option<Message> {
        match msg {
            Some(Ok(Message::Text(text))) => {
                self.handle_text(text.as_str()).await;
                None
            }
            Some(Ok(Message::Ping(bytes))) => Some(Message::Pong(bytes)),
            Some(Ok(Message::Close(_)) | Err(_)) | None => Some(Message::Close(None)),
            Some(Ok(_)) => None,
        }
    }

    async fn handle_text(&mut self, raw: &str) {
        let Ok(msg) = serde_json::from_str::<SyncClientMsg>(raw) else {
            return;
        };
        match msg {
            SyncClientMsg::Hello {
                client_id,
                last_seen_seq,
                display_name,
                is_agent,
                ..
            } => {
                self.on_hello(client_id, last_seen_seq, display_name, is_agent)
                    .await;
            }
            SyncClientMsg::PushPatch { op_id, patch } => {
                self.on_push_patch(op_id, patch).await;
            }
            SyncClientMsg::Presence {
                cursor,
                tool,
                wet_ink,
            } => {
                self.on_presence(cursor, tool, wet_ink).await;
            }
            SyncClientMsg::TextUpdate {
                update_b64,
                agent_turn,
            } => {
                let cid = self
                    .client_id
                    .clone()
                    .unwrap_or_else(|| ClientId("anon".to_owned()));
                self.state
                    .hub
                    .apply_text_update(&self.board_id, cid, update_b64, agent_turn)
                    .await;
            }
        }
    }

    async fn on_hello(
        &mut self,
        client_id: ClientId,
        last_seen_seq: u64,
        display_name: String,
        is_agent: bool,
    ) {
        self.client_id = Some(client_id.clone());
        let replies = { self.room.state.lock().await.handle_hello(last_seen_seq) };
        for reply in &replies {
            send_direct(&self.direct_tx, reply).await;
        }
        self.state
            .hub
            .register_peer(&self.room, client_id, display_name, is_agent)
            .await;
    }

    async fn on_push_patch(&self, op_id: canvas_schema::OpId, patch: canvas_schema::AtomicPatch) {
        match self
            .state
            .hub
            .push_patch(&self.board_id, op_id, patch)
            .await
        {
            PushOutcome::Broadcast(_) => {
                self.clear_peer_wet_ink().await;
            }
            PushOutcome::IdempotentAck(reply) | PushOutcome::Rejected(reply) => {
                send_direct(&self.direct_tx, &reply).await;
            }
        }
    }

    async fn clear_peer_wet_ink(&self) {
        let Some(cid) = self.client_id.as_ref() else {
            return;
        };
        let cleared = {
            let mut peers = self.room.peers.lock().await;
            peers
                .get_mut(cid)
                .and_then(|entry| entry.wet_ink.take())
                .is_some()
        };
        if cleared {
            self.room.broadcast_presence().await;
        }
    }

    async fn on_presence(
        &self,
        cursor: Option<canvas_math::Vec2>,
        tool: String,
        wet_ink: Option<canvas_schema::InkStroke>,
    ) {
        let Some(cid) = self.client_id.as_ref() else {
            return;
        };
        {
            let mut peers = self.room.peers.lock().await;
            if let Some(entry) = peers.get_mut(cid) {
                entry.cursor = cursor;
                entry.tool = tool;
                entry.wet_ink = wet_ink;
            }
        }
        self.room.broadcast_presence().await;
    }

    async fn cleanup(self) {
        if let Some(cid) = self.client_id {
            self.room.peers.lock().await.remove(&cid);
            self.room.broadcast_presence().await;
        }
    }
}

/// Upgrade `/ws/board/{id}` to a live bidirectional `SyncClientMsg` / `SyncServerMsg` socket.
pub async fn board_ws_handler(
    Path(board_id): Path<String>,
    ws: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
) -> impl IntoResponse {
    let board = BoardId(board_id);
    ws.on_upgrade(move |socket| handle_socket(socket, board, state))
}

async fn handle_socket(mut socket: WebSocket, board_id: BoardId, state: Arc<AppState>) {
    let room = state.hub.room(&board_id).await;
    let mut bcast_rx = room.tx.subscribe();
    let (direct_tx, mut direct_rx) = mpsc::channel::<String>(DIRECT_CHANNEL_CAPACITY);
    let mut session = SocketSession {
        board_id,
        state,
        room: Arc::clone(&room),
        direct_tx: direct_tx.clone(),
        client_id: None,
    };

    while pump_once(&mut socket, &mut session, &mut direct_rx, &mut bcast_rx).await {}
    session.cleanup().await;
}

async fn pump_once(
    socket: &mut WebSocket,
    session: &mut SocketSession,
    direct_rx: &mut mpsc::Receiver<String>,
    bcast_rx: &mut tokio::sync::broadcast::Receiver<String>,
) -> bool {
    tokio::select! {
        maybe_direct = direct_rx.recv() => forward_text(socket, maybe_direct).await,
        bcast_res = bcast_rx.recv() => {
            forward_broadcast(socket, bcast_res, &session.room, &session.direct_tx).await
        }
        incoming = socket.recv() => handle_socket_reply(socket, session.handle_incoming(incoming).await).await,
    }
}

async fn handle_socket_reply(socket: &mut WebSocket, reply: Option<Message>) -> bool {
    match reply {
        Some(Message::Close(_)) => false,
        Some(msg) => socket.send(msg).await.is_ok(),
        None => true,
    }
}

async fn forward_text(socket: &mut WebSocket, maybe_payload: Option<String>) -> bool {
    let Some(payload) = maybe_payload else {
        return false;
    };
    socket.send(Message::Text(payload.into())).await.is_ok()
}

async fn forward_broadcast(
    socket: &mut WebSocket,
    res: Result<String, RecvError>,
    room: &Arc<BoardRoom>,
    direct_tx: &mpsc::Sender<String>,
) -> bool {
    match res {
        Ok(payload) => socket.send(Message::Text(payload.into())).await.is_ok(),
        Err(RecvError::Lagged(_)) => {
            let snap = { room.state.lock().await.snapshot_msg() };
            send_direct(direct_tx, &snap).await;
            true
        }
        Err(RecvError::Closed) => false,
    }
}

async fn send_direct(tx: &mpsc::Sender<String>, msg: &SyncServerMsg) {
    if let Ok(encoded) = serde_json::to_string(msg) {
        let _ = tx.send(encoded).await;
    }
}
