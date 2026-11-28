//! Self-hosted authoritative canvas sync server (Neutron over Tailscale).
//! Enforces strict Dev/Prod data isolation via `CANVAS_ENV`, WAL-mode `SQLite` persistence,
//! live WebSocket board sync + presence, and a Streamable HTTP MCP endpoint for AI peers.

mod hub;
mod mcp;
mod store;
mod ws;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use canvas_schema::{BoardId, ToolPreferences};
use hub::BoardHub;
use serde::Serialize;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use store::{BoardStore, BoardSummary};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AppEnv {
    Dev,
    Prod,
}

#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub env: AppEnv,
    pub addr: SocketAddr,
    pub data_dir: PathBuf,
    pub agent_token: Option<String>,
}

#[derive(Debug)]
pub struct AppState {
    pub config: ServerConfig,
    pub default_board_id: BoardId,
    pub store: Arc<BoardStore>,
    pub hub: BoardHub,
}

#[derive(Debug, Serialize)]
struct HealthResponse {
    ok: bool,
    env: AppEnv,
    default_board: String,
    data_dir: String,
    active_peers: usize,
    boards: usize,
}

#[derive(Debug, Serialize)]
struct BoardsResponse {
    boards: Vec<BoardSummary>,
}

fn load_config() -> ServerConfig {
    let env = match std::env::var("CANVAS_ENV").as_deref() {
        Ok("prod") => AppEnv::Prod,
        _ => AppEnv::Dev,
    };
    let default_port: u16 = if env == AppEnv::Prod { 4510 } else { 4511 };
    let port: u16 = std::env::var("CANVAS_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(default_port);
    let data_dir = PathBuf::from(
        std::env::var("CANVAS_DATA_DIR").unwrap_or_else(|_| match env {
            AppEnv::Prod => "/var/lib/canvas-prod".to_owned(),
            AppEnv::Dev => ".local/canvas-dev".to_owned(),
        }),
    );
    let agent_token = std::env::var("CANVAS_AGENT_TOKEN")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    ServerConfig {
        env,
        addr,
        data_dir,
        agent_token,
    }
}

async fn health(State(state): State<Arc<AppState>>) -> Json<HealthResponse> {
    let boards = state.hub.list_boards().await.len();
    let active_peers = state.hub.active_peer_count().await;
    Json(HealthResponse {
        ok: true,
        env: state.config.env,
        default_board: state.default_board_id.0.clone(),
        data_dir: state.config.data_dir.display().to_string(),
        active_peers,
        boards,
    })
}

async fn list_boards(State(state): State<Arc<AppState>>) -> Json<BoardsResponse> {
    let boards = state.hub.list_boards().await;
    Json(BoardsResponse { boards })
}

fn resolve_prefs_user(headers: &HeaderMap) -> Option<String> {
    if headers
        .get("x-canvas-guest")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
    {
        return None;
    }
    if let Some(login) = headers
        .get("tailscale-user-login")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(login.to_owned());
    }
    Some("owner".to_owned())
}

async fn get_user_prefs(
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
) -> Json<ToolPreferences> {
    let Some(user_id) = resolve_prefs_user(&headers) else {
        return Json(ToolPreferences::default());
    };
    Json(state.store.load_user_prefs(&user_id))
}

async fn put_user_prefs(
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
    Json(prefs): Json<ToolPreferences>,
) -> (StatusCode, Json<ToolPreferences>) {
    let Some(user_id) = resolve_prefs_user(&headers) else {
        return (StatusCode::OK, Json(prefs));
    };
    if state.store.save_user_prefs(&user_id, &prefs).is_err() {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(prefs));
    }
    (StatusCode::OK, Json(prefs))
}

pub fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/api/boards", get(list_boards))
        .route("/api/prefs", get(get_user_prefs).put(put_user_prefs))
        .route("/ws/board/{id}", get(ws::board_ws_handler))
        .route("/mcp", post(mcp::mcp_handler))
        .with_state(state)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config = load_config();
    std::fs::create_dir_all(&config.data_dir)?;
    let db_path = config.data_dir.join("canvas.sqlite");
    let store = Arc::new(BoardStore::open(&db_path)?);
    let hub = BoardHub::new(Arc::clone(&store));
    let default_board_id = BoardId("home".to_owned());
    let _ = hub.room(&default_board_id).await;

    let state = Arc::new(AppState {
        config: config.clone(),
        default_board_id,
        store,
        hub,
    });
    let app = build_router(state);

    let listener = tokio::net::TcpListener::bind(config.addr).await?;
    println!(
        "[canvas-server] env={:?} listening on http://{} db={}",
        config.env,
        config.addr,
        db_path.display()
    );
    axum::serve(listener, app).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use canvas_math::{Oklch, Rect};
    use canvas_schema::{AgentTurnId, Command, Node, NodeId, NodeKind};
    use std::collections::BTreeMap;

    #[tokio::test]
    async fn hub_persists_to_sqlite_and_supports_agent_turn_undo() {
        let store = Arc::new(BoardStore::open_in_memory().unwrap());
        let hub = BoardHub::new(Arc::clone(&store));
        let board_id = BoardId("test-board".to_owned());
        let turn = AgentTurnId("agent-turn-1".to_owned());

        let node = Node {
            id: NodeId("card-ai-1".to_owned()),
            parent: None,
            bounds: Rect::new(20.0, 40.0, 240.0, 120.0),
            rotation_rad: 0.0,
            z_order: "a00001".to_owned(),
            kind: NodeKind::Card {
                text_key: "AI Summary".to_owned(),
                fill: Oklch::new(0.7, 0.1, 240.0, 1.0),
                style: canvas_schema::CardStyle::default(),
            },
            extra: BTreeMap::new(),
        };
        let (seq, ops) = hub
            .dispatch_agent_command(
                &board_id,
                &Command::CreateNode {
                    node,
                    agent_turn: Some(turn.clone()),
                },
            )
            .await
            .unwrap();
        assert_eq!(seq, 1);
        assert_eq!(ops, 1);

        // Reloading from SQLite in a fresh BoardHub restores the exact committed board.
        let reloaded = store.load_board(&board_id);
        assert_eq!(reloaded.server_seq, 1);
        assert_eq!(reloaded.doc.nodes.len(), 1);

        let (tree_seq, tree) = hub.semantic_tree(&board_id).await;
        assert_eq!(tree_seq, 1);
        assert_eq!(tree.reading_order.len(), 1);

        // 1-click AI-turn undo clears the AI card.
        let undo_seq = hub.undo_agent_turn(&board_id, &turn).await.unwrap();
        assert_eq!(undo_seq, 2);
        let (_, after_tree) = hub.semantic_tree(&board_id).await;
        assert!(after_tree.reading_order.is_empty());
    }

    #[test]
    fn user_prefs_persist_per_user_and_isolate_share_guests() {
        let store = BoardStore::open_in_memory().unwrap();
        assert!(!store.load_user_prefs("owner").vim_mode);

        let prefs = ToolPreferences {
            vim_mode: true,
            ..ToolPreferences::default()
        };
        store.save_user_prefs("owner", &prefs).unwrap();
        assert!(store.load_user_prefs("owner").vim_mode);
        // Other users / guests keep clean defaults.
        assert!(!store.load_user_prefs("friend@example.com").vim_mode);

        let mut guest_headers = HeaderMap::new();
        guest_headers.insert("x-canvas-guest", "1".parse().unwrap());
        assert_eq!(resolve_prefs_user(&guest_headers), None);

        let mut ts_headers = HeaderMap::new();
        ts_headers.insert("tailscale-user-login", "vin@example.com".parse().unwrap());
        assert_eq!(
            resolve_prefs_user(&ts_headers).as_deref(),
            Some("vin@example.com")
        );
    }
}
