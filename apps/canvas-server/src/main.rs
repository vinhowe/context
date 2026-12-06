//! Self-hosted authoritative canvas sync server (Neutron over Tailscale).
//! Enforces strict Dev/Prod data isolation via `CANVAS_ENV`, WAL-mode `SQLite` persistence,
//! live WebSocket board sync + presence, and a Streamable HTTP MCP endpoint for AI peers.

mod api;
mod blobs;
mod hub;
mod links;
mod links_html;
mod mcp;
mod mcp_collab;
mod mcp_guest;
#[cfg(test)]
mod mcp_guest_tests;
mod perf;
mod render;
mod share;
mod share_kv;
mod store;
mod tailscale;
mod ws;

use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use canvas_schema::{BoardId, ToolPreferences};
use hub::BoardHub;
use serde::Serialize;
use share::{MIN_SECRET_LEN, ShareConfig};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use store::{BoardListFilter, BoardStore};
use tailscale::TailscaleResolver;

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
    pub guest_addr: Option<SocketAddr>,
    pub origin_secret: Option<String>,
    pub data_dir: PathBuf,
    pub agent_token: Option<String>,
    pub share: ShareConfig,
    pub blob_gc_grace_ms: u64,
}

#[derive(Debug)]
pub struct AppState {
    pub config: ServerConfig,
    pub default_board_id: BoardId,
    pub store: Arc<BoardStore>,
    pub hub: BoardHub,
    pub http_client: reqwest::Client,
    pub tailscale: TailscaleResolver,
    pub blob_io_lock: Arc<tokio::sync::Mutex<()>>,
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

fn env_non_empty(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
}

pub(crate) fn encode_hex_lower(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(out, "{b:02x}");
    }
    out
}

fn load_config() -> Result<ServerConfig, String> {
    let env = match std::env::var("CANVAS_ENV").as_deref() {
        Ok("prod") => AppEnv::Prod,
        _ => AppEnv::Dev,
    };
    let default_port: u16 = if env == AppEnv::Prod { 4510 } else { 4511 };
    let port: u16 = std::env::var("CANVAS_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(default_port);
    let guest_port: Option<u16> = env_non_empty("CANVAS_GUEST_PORT").and_then(|v| v.parse().ok());
    let origin_secret = env_non_empty("CANVAS_ORIGIN_SECRET");
    if guest_port.is_some()
        && origin_secret
            .as_deref()
            .is_none_or(|s| s.len() < MIN_SECRET_LEN)
    {
        return Err(
            "CANVAS_GUEST_PORT requires CANVAS_ORIGIN_SECRET (>= 32 bytes); refusing to start"
                .to_owned(),
        );
    }
    let data_dir = PathBuf::from(
        std::env::var("CANVAS_DATA_DIR").unwrap_or_else(|_| match env {
            AppEnv::Prod => "/var/lib/canvas-prod".to_owned(),
            AppEnv::Dev => ".local/canvas-dev".to_owned(),
        }),
    );
    if env == AppEnv::Prod && data_dir.to_string_lossy().contains("canvas-dev") {
        return Err(
            "CANVAS_ENV=prod refuses to share a canvas-dev data directory; set CANVAS_DATA_DIR"
                .to_owned(),
        );
    }
    let agent_token = env_non_empty("CANVAS_AGENT_TOKEN");
    let share = ShareConfig {
        share_origin: env_non_empty("CANVAS_SHARE_ORIGIN").unwrap_or_default(),
        kv_account_id: env_non_empty("CANVAS_CF_ACCOUNT_ID"),
        kv_namespace_id: env_non_empty("CANVAS_CF_KV_NAMESPACE_ID"),
        kv_api_token: env_non_empty("CANVAS_CF_KV_TOKEN"),
        #[cfg(test)]
        allow_local_only: false,
    };
    let blob_gc_grace_ms = env_non_empty("CANVAS_BLOB_GC_GRACE_MS")
        .and_then(|v| v.parse().ok())
        .unwrap_or(blobs::DEFAULT_BLOB_GC_GRACE_MS);
    Ok(ServerConfig {
        env,
        addr: SocketAddr::from(([127, 0, 0, 1], port)),
        guest_addr: guest_port.map(|p| SocketAddr::from(([127, 0, 0, 1], p))),
        origin_secret,
        data_dir,
        agent_token,
        share,
        blob_gc_grace_ms,
    })
}

async fn health(State(state): State<Arc<AppState>>) -> Json<HealthResponse> {
    let boards = state
        .hub
        .list_boards(&BoardListFilter::default())
        .await
        .len();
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

async fn owner_session() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "guest": false }))
}

/// Owner-only router (Tailscale loopback): full workspace, board, folder, search, prefs, share, and MCP APIs.
pub fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/api/session", get(owner_session))
        .route(
            "/api/boards",
            get(api::list_boards_handler).post(api::create_board_handler),
        )
        .route(
            "/api/boards/{id}",
            get(api::get_board_handler)
                .patch(api::update_board_handler)
                .delete(api::delete_board_handler),
        )
        .route(
            "/api/boards/{id}/undo-agent-turn",
            post(api::undo_agent_turn_handler),
        )
        .route(
            "/api/folders",
            get(api::list_folders_handler).post(api::create_folder_handler),
        )
        .route(
            "/api/folders/{id}",
            patch(api::update_folder_handler).delete(api::delete_folder_handler),
        )
        .route("/api/search", get(api::search_handler))
        .route("/api/prefs", get(get_user_prefs).put(put_user_prefs))
        .route(
            "/api/perf",
            post(perf::ingest_perf_handler).layer(DefaultBodyLimit::max(32 * 1024)),
        )
        .route("/api/perf/summary", get(perf::perf_summary_handler))
        .route(
            "/api/share",
            get(share::list_shares_handler).post(share::create_share_handler),
        )
        .route("/api/share/revoke", post(share::revoke_share_handler))
        .route(
            "/api/blobs",
            post(blobs::upload_blob_handler).layer(DefaultBodyLimit::disable()),
        )
        .route("/api/blobs/{hash}", get(blobs::get_owner_blob_handler))
        .route("/api/favicon", get(links::get_favicon_handler))
        .route("/api/unfurl", post(links::unfurl_link_handler))
        .route("/api/snapshot/{id}", get(api::get_owner_snapshot_handler))
        .route("/ws/board/{id}", get(ws::board_ws_handler))
        .route("/mcp", post(mcp::mcp_handler))
        .with_state(state)
}

/// Fail-closed guest router (Cloudflare Tunnel loopback): authenticated board `WebSockets`, snapshots, read-only blobs, and board-scoped guest MCP.
pub fn build_guest_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/ws/board/{id}", get(ws::guest_ws_handler))
        .route("/api/snapshot/{id}", get(api::get_guest_snapshot_handler))
        .route("/api/blobs/{hash}", get(blobs::get_guest_blob_handler))
        .route(
            "/mcp",
            post(mcp_guest::guest_mcp_handler).layer(DefaultBodyLimit::max(256 * 1024)),
        )
        .with_state(state)
}

fn spawn_blob_gc_task(state: Arc<AppState>) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(3600));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        interval.tick().await;
        loop {
            interval.tick().await;
            if let Err(err) = blobs::run_blob_gc_once(
                &state.store,
                &state.config.data_dir,
                &state.blob_io_lock,
                state.config.blob_gc_grace_ms,
                store::now_unix_ms(),
            )
            .await
            {
                eprintln!("[canvas-server] blob gc error: {err}");
            }
        }
    });
}

fn spawn_agent_presence_sweeper(state: Arc<AppState>) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(10));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        interval.tick().await;
        loop {
            interval.tick().await;
            let _ = state.hub.prune_expired_agent_peers().await;
        }
    });
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config = load_config()?;
    std::fs::create_dir_all(&config.data_dir)?;
    let db_path = config.data_dir.join("canvas.sqlite");
    let store = Arc::new(BoardStore::open(&db_path)?);
    let hub = BoardHub::new(Arc::clone(&store));
    let default_board_id = BoardId("home".to_owned());
    hub.bootstrap_default_board(&default_board_id).await?;

    let http_client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()?;
    let state = Arc::new(AppState {
        config: config.clone(),
        default_board_id,
        store,
        hub,
        http_client,
        tailscale: TailscaleResolver::new(),
        blob_io_lock: Arc::new(tokio::sync::Mutex::new(())),
    });
    spawn_blob_gc_task(Arc::clone(&state));
    spawn_agent_presence_sweeper(Arc::clone(&state));
    let owner_app = build_router(Arc::clone(&state));
    let owner_listener = tokio::net::TcpListener::bind(config.addr).await?;
    println!(
        "[canvas-server] env={:?} owner=http://{} db={}",
        config.env,
        config.addr,
        db_path.display()
    );

    let owner_service = owner_app.into_make_service_with_connect_info::<SocketAddr>();
    if let Some(guest_addr) = config.guest_addr {
        let guest_app = build_guest_router(Arc::clone(&state));
        let guest_listener = tokio::net::TcpListener::bind(guest_addr).await?;
        println!("[canvas-server] guest_ws=http://{guest_addr} (fail-closed tunnel origin)");
        let (owner_res, guest_res) = tokio::join!(
            axum::serve(owner_listener, owner_service),
            axum::serve(guest_listener, guest_app),
        );
        owner_res?;
        guest_res?;
    } else {
        axum::serve(owner_listener, owner_service).await?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "main_boards_tests.rs"]
mod boards_tests;
#[cfg(test)]
#[path = "main_security_tests.rs"]
mod security_tests;
#[cfg(test)]
#[path = "main_snapshot_tests.rs"]
mod snapshot_tests;
#[cfg(test)]
#[path = "main_test_support.rs"]
mod test_support;
