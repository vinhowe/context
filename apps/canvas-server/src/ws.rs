use crate::AppState;
use crate::hub::{BoardRoom, PeerRegistration, RevokeEvent};
use crate::share::{
    MIN_SECRET_LEN, ShareRole, constant_time_eq, is_valid_board_id, now_unix_secs,
    sanitize_nickname,
};
use crate::tailscale::TailscalePeer;
use axum::body::Bytes;
use axum::extract::connect_info::ConnectInfo;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use canvas_schema::{BoardId, ClientId, ClientKind, SyncClientMsg, SyncServerMsg};
use canvas_sync::PushOutcome;
use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::{broadcast, mpsc};
use tokio::time::{Instant, Interval, MissedTickBehavior, Sleep};

const DIRECT_CHANNEL_CAPACITY: usize = 64;
const PING_INTERVAL_SECS: u64 = 30;
const CLOSE_CODE_EXPIRED: u16 = 4001;
const CLOSE_CODE_REVOKED: u16 = 4003;
const CLOSE_CODE_BOARD_DELETED: u16 = 4004;

/// Per-connection authorization & lifecycle policy (owner vs Cloudflare Worker guest).
#[derive(Debug, Clone)]
pub struct SocketPolicy {
    pub is_guest: bool,
    pub can_write: bool,
    pub expires_at_unix: Option<u64>,
    pub share_jti: Option<String>,
    pub nickname: Option<String>,
    pub device_name: Option<String>,
    #[expect(dead_code, reason = "Tailscale peer identity field")]
    pub device_id: Option<String>,
}

impl SocketPolicy {
    #[must_use]
    pub fn owner_with_peer(peer: Option<TailscalePeer>) -> Self {
        let (device_name, device_id) = match peer {
            Some(p) => (
                Some(p.device_name),
                (!p.stable_id.is_empty()).then_some(p.stable_id),
            ),
            None => (None, None),
        };
        Self {
            is_guest: false,
            can_write: true,
            expires_at_unix: None,
            share_jti: None,
            nickname: None,
            device_name,
            device_id,
        }
    }
}

struct HelloArgs {
    client_id: ClientId,
    last_seen_seq: u64,
    display_name: String,
    is_agent: bool,
    client_kind: ClientKind,
}

struct PresenceUpdate {
    cursor: Option<canvas_math::Vec2>,
    tool: String,
    wet_ink: Option<canvas_schema::InkStroke>,
    ephemeral: Option<canvas_schema::EphemeralScene>,
}

struct SocketSession {
    board_id: BoardId,
    state: Arc<AppState>,
    room: Arc<BoardRoom>,
    direct_tx: mpsc::Sender<String>,
    client_id: Option<ClientId>,
    policy: SocketPolicy,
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
                client_kind,
                ..
            } => {
                self.on_hello(HelloArgs {
                    client_id,
                    last_seen_seq,
                    display_name,
                    is_agent,
                    client_kind,
                })
                .await;
            }
            SyncClientMsg::PushPatch { op_id, patch } => {
                self.on_push_patch(op_id, patch).await;
            }
            SyncClientMsg::Presence {
                cursor,
                tool,
                wet_ink,
                ephemeral,
            } => {
                self.on_presence(PresenceUpdate {
                    cursor,
                    tool,
                    wet_ink: wet_ink.map(|b| *b),
                    ephemeral: ephemeral.map(|b| *b),
                })
                .await;
            }
            SyncClientMsg::TextUpdate {
                update_b64,
                agent_turn,
            } => {
                if !self.policy.can_write {
                    return;
                }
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

    async fn on_hello(&mut self, args: HelloArgs) {
        self.client_id = Some(args.client_id.clone());
        let effective_agent = if self.policy.is_guest {
            false
        } else {
            args.is_agent
        };
        let effective_kind = resolve_client_kind(&self.policy, args.client_kind, effective_agent);
        let effective_name = resolve_display_name(&self.policy, args.display_name, effective_agent);
        let replies = {
            self.room
                .state
                .lock()
                .await
                .handle_hello(args.last_seen_seq)
        };
        for reply in &replies {
            send_direct(&self.direct_tx, reply).await;
        }
        self.state
            .hub
            .register_peer(
                &self.room,
                PeerRegistration {
                    client_id: args.client_id,
                    display_name: effective_name,
                    is_agent: effective_agent,
                    client_kind: effective_kind,
                },
            )
            .await;
    }

    async fn on_push_patch(&self, op_id: canvas_schema::OpId, patch: canvas_schema::AtomicPatch) {
        if !self.policy.can_write {
            send_direct(
                &self.direct_tx,
                &SyncServerMsg::Rejected {
                    op_id,
                    reason: "read_only".to_owned(),
                },
            )
            .await;
            return;
        }
        match self
            .state
            .hub
            .push_patch(&self.board_id, op_id, patch)
            .await
        {
            PushOutcome::Broadcast(_) => {
                self.clear_peer_ephemeral().await;
            }
            PushOutcome::IdempotentAck(reply) | PushOutcome::Rejected(reply) => {
                send_direct(&self.direct_tx, &reply).await;
            }
        }
    }

    async fn clear_peer_ephemeral(&self) {
        let Some(cid) = self.client_id.as_ref() else {
            return;
        };
        let cleared = {
            let mut peers = self.room.peers.lock().await;
            peers.get_mut(cid).is_some_and(|entry| {
                let had_wet = entry.wet_ink.take().is_some();
                let had_eph = entry.ephemeral.take().is_some();
                had_wet || had_eph
            })
        };
        if cleared {
            self.room.broadcast_presence().await;
        }
    }

    async fn on_presence(&self, update: PresenceUpdate) {
        let Some(cid) = self.client_id.as_ref() else {
            return;
        };
        let (allowed_wet_ink, allowed_ephemeral, allowed_tool) = if self.policy.can_write {
            (update.wet_ink, update.ephemeral, update.tool)
        } else {
            (None, None, "select".to_owned())
        };
        {
            let mut peers = self.room.peers.lock().await;
            if let Some(entry) = peers.get_mut(cid) {
                entry.cursor = update.cursor;
                entry.tool = allowed_tool;
                entry.wet_ink = allowed_wet_ink;
                entry.ephemeral = allowed_ephemeral;
            }
        }
        self.room.broadcast_presence().await;
    }

    fn revoke_close_frame(&self, event: &RevokeEvent) -> Option<(u16, &'static str)> {
        match event {
            RevokeEvent::BoardDeleted(board_id) if board_id == &self.board_id => {
                Some((CLOSE_CODE_BOARD_DELETED, "board deleted"))
            }
            RevokeEvent::Jti(jti)
                if self.policy.is_guest
                    && self.policy.share_jti.as_deref() == Some(jti.as_str()) =>
            {
                Some((CLOSE_CODE_REVOKED, "share link revoked"))
            }
            RevokeEvent::Board(board_id) if self.policy.is_guest && board_id == &self.board_id => {
                Some((CLOSE_CODE_REVOKED, "share link revoked"))
            }
            _ => None,
        }
    }

    async fn cleanup(self) {
        if let Some(cid) = self.client_id {
            self.room.peers.lock().await.remove(&cid);
            self.room.broadcast_presence().await;
        }
    }
}

pub fn resolve_display_name(policy: &SocketPolicy, incoming: String, is_agent: bool) -> String {
    if policy.is_guest {
        if let Some(nick) = &policy.nickname {
            return nick.clone();
        }
        let trimmed = incoming.trim();
        if trimmed.is_empty() || trimmed == "Web" {
            return "Guest".to_owned();
        }
        return trimmed.chars().take(48).collect();
    }
    if is_agent {
        return incoming;
    }
    if let Some(device_name) = policy
        .device_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return device_name.to_owned();
    }
    incoming
}

#[must_use]
pub const fn resolve_client_kind(
    policy: &SocketPolicy,
    incoming: ClientKind,
    is_agent: bool,
) -> ClientKind {
    if policy.is_guest {
        ClientKind::Guest
    } else if is_agent {
        ClientKind::Agent
    } else {
        match incoming {
            ClientKind::Ipad => ClientKind::Ipad,
            ClientKind::Desktop => ClientKind::Desktop,
            ClientKind::Web | ClientKind::Agent | ClientKind::Guest => ClientKind::Web,
        }
    }
}

/// Validate all Layer-4 Worker-injected headers on the dedicated guest listener.
///
/// # Errors
/// Returns an HTTP error status code if any required header is missing, mismatched, or expired.
pub fn validate_guest_headers(
    headers: &HeaderMap,
    board_id: &str,
    expected_secret: Option<&str>,
    now_secs: u64,
    is_revoked: impl Fn(&str) -> bool,
) -> Result<SocketPolicy, StatusCode> {
    if !is_valid_board_id(board_id) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let Some(secret) = expected_secret.filter(|s| s.len() >= MIN_SECRET_LEN) else {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    };
    let provided_secret =
        header_str(headers, "x-canvas-origin-secret").ok_or(StatusCode::UNAUTHORIZED)?;
    if !constant_time_eq(provided_secret.as_bytes(), secret.as_bytes()) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    if header_str(headers, "x-canvas-guest") != Some("1") {
        return Err(StatusCode::FORBIDDEN);
    }
    if header_str(headers, "x-canvas-board-id") != Some(board_id) {
        return Err(StatusCode::FORBIDDEN);
    }
    let role = header_str(headers, "x-canvas-role")
        .and_then(ShareRole::parse)
        .ok_or(StatusCode::FORBIDDEN)?;
    let exp: u64 = header_str(headers, "x-canvas-share-exp")
        .and_then(|s| s.parse().ok())
        .ok_or(StatusCode::UNAUTHORIZED)?;
    if exp <= now_secs {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let jti = header_str(headers, "x-canvas-share-jti")
        .filter(|s| !s.is_empty() && s.len() <= 64 && is_valid_board_id(s))
        .ok_or(StatusCode::UNAUTHORIZED)?;
    if is_revoked(jti) {
        return Err(StatusCode::FORBIDDEN);
    }
    let nickname = sanitize_nickname(header_str(headers, "x-canvas-nickname"));
    Ok(SocketPolicy {
        is_guest: true,
        can_write: role == ShareRole::Edit,
        expires_at_unix: Some(exp),
        share_jti: Some(jti.to_owned()),
        nickname,
        device_name: None,
        device_id: None,
    })
}

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
}

/// Upgrade owner `/ws/board/{id}` to a live bidirectional `SyncClientMsg` / `SyncServerMsg` socket.
pub async fn board_ws_handler(
    Path(board_id): Path<String>,
    ConnectInfo(remote_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
) -> Response {
    if !is_valid_board_id(&board_id) {
        return (StatusCode::BAD_REQUEST, "invalid board_id").into_response();
    }
    let board = BoardId(board_id);
    if state.hub.is_deleted(&board).await {
        return (StatusCode::NOT_FOUND, "board deleted").into_response();
    }
    let peer = state.tailscale.resolve_request(remote_addr, &headers).await;
    let policy = SocketPolicy::owner_with_peer(peer);
    ws.on_upgrade(move |socket| handle_socket(socket, board, state, policy))
}

/// Upgrade Cloudflare-Worker-verified guest `/ws/board/{id}` on the dedicated guest loopback port.
pub async fn guest_ws_handler(
    Path(board_id): Path<String>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
) -> Response {
    let policy = match validate_guest_headers(
        &headers,
        &board_id,
        state.config.origin_secret.as_deref(),
        now_unix_secs(),
        |jti| state.store.is_share_revoked(jti),
    ) {
        Ok(p) => p,
        Err(status) => return status.into_response(),
    };
    let board = BoardId(board_id);
    if state.hub.is_deleted(&board).await || !state.store.board_exists(&board) {
        return StatusCode::NOT_FOUND.into_response();
    }
    ws.on_upgrade(move |socket| handle_socket(socket, board, state, policy))
}

async fn handle_socket(
    mut socket: WebSocket,
    board_id: BoardId,
    state: Arc<AppState>,
    policy: SocketPolicy,
) {
    let mut revoke_rx = state.hub.subscribe_revocations();
    let room = state.hub.room(&board_id).await;
    if state.hub.is_deleted(&board_id).await || room.deleted.load(Ordering::Acquire) {
        send_close_frame(&mut socket, CLOSE_CODE_BOARD_DELETED, "board deleted").await;
        return;
    }
    let mut bcast_rx = room.tx.subscribe();
    let (direct_tx, mut direct_rx) = mpsc::channel::<String>(DIRECT_CHANNEL_CAPACITY);
    let mut ping_interval = tokio::time::interval(Duration::from_secs(PING_INTERVAL_SECS));
    ping_interval.set_missed_tick_behavior(MissedTickBehavior::Delay);
    // Skip immediate first tick at t=0.
    ping_interval.tick().await;

    let expiry_sleep = build_expiry_sleep(policy.expires_at_unix);
    tokio::pin!(expiry_sleep);

    let mut session = SocketSession {
        board_id,
        state,
        room: Arc::clone(&room),
        direct_tx: direct_tx.clone(),
        client_id: None,
        policy,
    };

    let mut channels = SocketChannels {
        direct_rx: &mut direct_rx,
        bcast_rx: &mut bcast_rx,
        revoke_rx: &mut revoke_rx,
        ping_interval: &mut ping_interval,
    };
    while pump_once(
        &mut socket,
        &mut session,
        &mut channels,
        expiry_sleep.as_mut(),
    )
    .await
    {}
    session.cleanup().await;
}

fn build_expiry_sleep(expires_at_unix: Option<u64>) -> Option<Sleep> {
    let exp = expires_at_unix?;
    let remaining = exp.saturating_sub(now_unix_secs());
    Some(tokio::time::sleep_until(
        Instant::now() + Duration::from_secs(remaining),
    ))
}

struct SocketChannels<'a> {
    direct_rx: &'a mut mpsc::Receiver<String>,
    bcast_rx: &'a mut broadcast::Receiver<String>,
    revoke_rx: &'a mut broadcast::Receiver<RevokeEvent>,
    ping_interval: &'a mut Interval,
}

enum SocketEvent {
    Direct(Option<String>),
    Broadcast(Result<String, RecvError>),
    Revoke(Result<RevokeEvent, RecvError>),
    Ping,
    Expired,
    Incoming(Option<Result<Message, axum::Error>>),
}

async fn next_socket_event(
    socket: &mut WebSocket,
    ch: &mut SocketChannels<'_>,
    expiry_sleep: std::pin::Pin<&mut Option<Sleep>>,
) -> SocketEvent {
    tokio::select! {
        msg = ch.direct_rx.recv() => SocketEvent::Direct(msg),
        res = ch.bcast_rx.recv() => SocketEvent::Broadcast(res),
        res = ch.revoke_rx.recv() => SocketEvent::Revoke(res),
        _ = ch.ping_interval.tick() => SocketEvent::Ping,
        () = await_optional_sleep(expiry_sleep) => SocketEvent::Expired,
        msg = socket.recv() => SocketEvent::Incoming(msg),
    }
}

async fn pump_once(
    socket: &mut WebSocket,
    session: &mut SocketSession,
    ch: &mut SocketChannels<'_>,
    expiry_sleep: std::pin::Pin<&mut Option<Sleep>>,
) -> bool {
    match next_socket_event(socket, ch, expiry_sleep).await {
        SocketEvent::Direct(maybe_direct) => forward_text(socket, maybe_direct).await,
        SocketEvent::Broadcast(res) => {
            forward_broadcast(socket, res, &session.room, &session.direct_tx).await
        }
        SocketEvent::Revoke(res) => handle_revoke(socket, session, res).await,
        SocketEvent::Ping => socket.send(Message::Ping(Bytes::new())).await.is_ok(),
        SocketEvent::Expired => {
            send_close_frame(socket, CLOSE_CODE_EXPIRED, "share link expired").await;
            false
        }
        SocketEvent::Incoming(incoming) => {
            handle_socket_reply(socket, session.handle_incoming(incoming).await).await
        }
    }
}

async fn await_optional_sleep(sleep: std::pin::Pin<&mut Option<Sleep>>) {
    match sleep.as_pin_mut() {
        Some(s) => s.await,
        None => std::future::pending().await,
    }
}

async fn handle_revoke(
    socket: &mut WebSocket,
    session: &SocketSession,
    res: Result<RevokeEvent, RecvError>,
) -> bool {
    match res {
        Ok(event) => {
            if let Some((code, reason)) = session.revoke_close_frame(&event) {
                send_close_frame(socket, code, reason).await;
                return false;
            }
            true
        }
        Err(RecvError::Lagged(_)) => true,
        Err(RecvError::Closed) => false,
    }
}

async fn send_close_frame(socket: &mut WebSocket, code: u16, reason: &'static str) {
    let _ = socket
        .send(Message::Close(Some(CloseFrame {
            code,
            reason: reason.into(),
        })))
        .await;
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

#[cfg(test)]
mod tests {
    use super::*;
    use canvas_schema::deterministic_peer_hue;

    #[test]
    fn resolve_display_name_and_client_kind_precedence() {
        let tailnet_owner = SocketPolicy::owner_with_peer(Some(TailscalePeer {
            device_name: "muon".to_owned(),
            stable_id: "nMuOn".to_owned(),
            login_name: Some("user@github".to_owned()),
        }));
        // Owner tailnet device overrides generic "iPad" / "Web" with canonical Tailscale name.
        assert_eq!(
            resolve_display_name(&tailnet_owner, "iPad".to_owned(), false),
            "muon"
        );
        assert_eq!(
            resolve_client_kind(&tailnet_owner, ClientKind::Ipad, false),
            ClientKind::Ipad
        );
        assert_eq!(
            resolve_client_kind(&tailnet_owner, ClientKind::Desktop, false),
            ClientKind::Desktop
        );
        // AI agents keep their explicit display name and ClientKind::Agent.
        assert_eq!(
            resolve_display_name(&tailnet_owner, "Claude".to_owned(), true),
            "Claude"
        );
        assert_eq!(
            resolve_client_kind(&tailnet_owner, ClientKind::Web, true),
            ClientKind::Agent
        );

        // Fallback to incoming display_name when Tailscale WhoIs did not resolve.
        let unresolved_owner = SocketPolicy::owner_with_peer(None);
        assert_eq!(
            resolve_display_name(&unresolved_owner, "Web".to_owned(), false),
            "Web"
        );

        // Guest policy always resolves to Guest kind and Cloudflare nickname (or "Guest").
        let guest_named = SocketPolicy {
            is_guest: true,
            can_write: false,
            expires_at_unix: Some(2_000_000_000),
            share_jti: Some("jti".to_owned()),
            nickname: Some("Ada".to_owned()),
            device_name: Some("muon".to_owned()),
            device_id: None,
        };
        assert_eq!(
            resolve_display_name(&guest_named, "Spoof".to_owned(), false),
            "Ada"
        );
        assert_eq!(
            resolve_client_kind(&guest_named, ClientKind::Ipad, true),
            ClientKind::Guest
        );

        let guest_unnamed = SocketPolicy {
            nickname: None,
            ..guest_named
        };
        assert_eq!(
            resolve_display_name(&guest_unnamed, "Web".to_owned(), false),
            "Guest"
        );
    }

    #[test]
    fn legacy_hello_without_client_kind_defaults_safely_and_sessions_keep_distinct_hues() {
        let raw_web = r#"{"type":"hello","board_id":"home","client_id":"web-aaa","last_seen_seq":0,"display_name":"Web","is_agent":false}"#;
        let parsed: SyncClientMsg = serde_json::from_str(raw_web).unwrap();
        let SyncClientMsg::Hello {
            client_kind,
            is_agent,
            ..
        } = parsed
        else {
            panic!("expected hello");
        };
        assert_eq!(client_kind, ClientKind::Web);
        assert!(!is_agent);

        let raw_agent = r#"{"type":"hello","board_id":"home","client_id":"mcp-1","last_seen_seq":0,"display_name":"Agent","is_agent":true}"#;
        let parsed_agent: SyncClientMsg = serde_json::from_str(raw_agent).unwrap();
        let SyncClientMsg::Hello {
            client_kind: kind_a,
            is_agent: agent_a,
            ..
        } = parsed_agent
        else {
            panic!("expected hello");
        };
        let policy = SocketPolicy::owner_with_peer(Some(TailscalePeer {
            device_name: "neutron".to_owned(),
            stable_id: String::new(),
            login_name: None,
        }));
        assert_eq!(
            resolve_client_kind(&policy, kind_a, agent_a),
            ClientKind::Agent
        );

        let hue1 = deterministic_peer_hue(&ClientId("web-session-1".to_owned()));
        let hue2 = deterministic_peer_hue(&ClientId("web-session-2".to_owned()));
        assert!((hue1 - hue2).abs() > 1.0);
    }
}
