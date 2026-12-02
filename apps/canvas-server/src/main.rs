//! Self-hosted authoritative canvas sync server (Neutron over Tailscale).
//! Enforces strict Dev/Prod data isolation via `CANVAS_ENV`, WAL-mode `SQLite` persistence,
//! live WebSocket board sync + presence, and a Streamable HTTP MCP endpoint for AI peers.

mod api;
mod blobs;
mod hub;
mod mcp;
mod mcp_collab;
mod perf;
mod render;
mod share;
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
    let default_share_origin = match env {
        AppEnv::Prod => "https://share.example.test",
        AppEnv::Dev => "https://share-dev.example.test",
    };
    let share = ShareConfig {
        share_origin: env_non_empty("CANVAS_SHARE_ORIGIN")
            .unwrap_or_else(|| default_share_origin.to_owned()),
        active_kid: env_non_empty("CANVAS_SHARE_KID").unwrap_or_else(|| "k1".to_owned()),
        signing_key_b64: env_non_empty("CANVAS_SHARE_SIGNING_KEY"),
        kv_account_id: env_non_empty("CANVAS_CF_ACCOUNT_ID"),
        kv_namespace_id: env_non_empty("CANVAS_CF_KV_NAMESPACE_ID"),
        kv_api_token: env_non_empty("CANVAS_CF_KV_TOKEN"),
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
        .route("/api/snapshot/{id}", get(api::get_owner_snapshot_handler))
        .route("/ws/board/{id}", get(ws::board_ws_handler))
        .route("/mcp", post(mcp::mcp_handler))
        .with_state(state)
}

/// Fail-closed guest router (Cloudflare Tunnel loopback): authenticated board `WebSockets`, snapshots, and read-only board-scoped blobs.
pub fn build_guest_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/ws/board/{id}", get(ws::guest_ws_handler))
        .route("/api/snapshot/{id}", get(api::get_guest_snapshot_handler))
        .route("/api/blobs/{hash}", get(blobs::get_guest_blob_handler))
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

    #[test]
    fn ed25519_share_token_roundtrip_and_tamper_rejection() {
        let seed_b64 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
        let signing_key = share::parse_signing_key(seed_b64).unwrap();
        let verifying_key = signing_key.verifying_key();
        let other_key = share::parse_signing_key("f359f359f359f359f359f359f359f359f359f359f34")
            .unwrap()
            .verifying_key();
        let claims = share::ShareClaims {
            v: 1,
            b: "home".to_owned(),
            r: share::ShareRole::View,
            iat: 1_700_000_000,
            exp: 1_700_604_800,
            jti: "abc123jti".to_owned(),
            kid: "k1".to_owned(),
            n: Some("Alice".to_owned()),
        };
        let token = share::mint_token(&claims, &signing_key).unwrap();
        let verified = share::verify_token(&token, &verifying_key, 1_700_000_100).unwrap();
        assert_eq!(verified, claims);

        // Expired token rejected.
        assert!(share::verify_token(&token, &verifying_key, 1_700_604_800).is_err());
        // Wrong public key rejected.
        assert!(share::verify_token(&token, &other_key, 1_700_000_100).is_err());
        // Tampered token rejected.
        let mut tampered = token.clone();
        tampered.push('x');
        assert!(share::verify_token(&tampered, &verifying_key, 1_700_000_100).is_err());
    }

    #[test]
    fn guest_ws_header_validation_fails_closed() {
        let secret = "super-secret-origin-key-at-least-32-bytes";
        let now = 1_700_000_000;
        let base_headers = || {
            let mut h = HeaderMap::new();
            h.insert("x-canvas-origin-secret", secret.parse().unwrap());
            h.insert("x-canvas-guest", "1".parse().unwrap());
            h.insert("x-canvas-board-id", "home".parse().unwrap());
            h.insert("x-canvas-role", "view".parse().unwrap());
            h.insert("x-canvas-share-exp", "1700604800".parse().unwrap());
            h.insert("x-canvas-share-jti", "jti_123".parse().unwrap());
            h.insert("x-canvas-nickname", "  Ada Lovelace  ".parse().unwrap());
            h
        };

        assert_eq!(
            share::sanitize_nickname(Some("  Ada \n Lovelace \t ")).as_deref(),
            Some("Ada  Lovelace")
        );

        let policy =
            ws::validate_guest_headers(&base_headers(), "home", Some(secret), now, |_| false)
                .unwrap();
        assert!(policy.is_guest);
        assert!(!policy.can_write);
        assert_eq!(policy.nickname.as_deref(), Some("Ada Lovelace"));

        // Wrong board -> 403.
        assert_eq!(
            ws::validate_guest_headers(&base_headers(), "other-board", Some(secret), now, |_| {
                false
            })
            .unwrap_err(),
            StatusCode::FORBIDDEN
        );
        // Wrong secret -> 401.
        let mut bad_sec = base_headers();
        bad_sec.insert("x-canvas-origin-secret", "wrong-secret".parse().unwrap());
        assert_eq!(
            ws::validate_guest_headers(&bad_sec, "home", Some(secret), now, |_| false).unwrap_err(),
            StatusCode::UNAUTHORIZED
        );
        // Expired -> 401.
        assert_eq!(
            ws::validate_guest_headers(
                &base_headers(),
                "home",
                Some(secret),
                1_700_604_800,
                |_| false
            )
            .unwrap_err(),
            StatusCode::UNAUTHORIZED
        );
        // Locally revoked JTI -> 403.
        assert_eq!(
            ws::validate_guest_headers(&base_headers(), "home", Some(secret), now, |j| j
                == "jti_123")
            .unwrap_err(),
            StatusCode::FORBIDDEN
        );
        // Unknown role -> 403.
        let mut bad_role = base_headers();
        bad_role.insert("x-canvas-role", "admin".parse().unwrap());
        assert_eq!(
            ws::validate_guest_headers(&bad_role, "home", Some(secret), now, |_| false)
                .unwrap_err(),
            StatusCode::FORBIDDEN
        );
    }

    #[test]
    fn mcp_fails_closed_in_prod_without_token() {
        let empty = HeaderMap::new();
        assert!(mcp::is_authorized(&empty, None, AppEnv::Dev));
        assert!(!mcp::is_authorized(&empty, None, AppEnv::Prod));
        let mut authed = HeaderMap::new();
        authed.insert("authorization", "Bearer tok-123".parse().unwrap());
        assert!(mcp::is_authorized(&authed, Some("tok-123"), AppEnv::Prod));
        assert!(!mcp::is_authorized(&authed, Some("tok-999"), AppEnv::Prod));
    }

    #[tokio::test]
    async fn share_api_mint_list_and_revoke_broadcasts_live_event() {
        let store = Arc::new(BoardStore::open_in_memory().unwrap());
        let hub = BoardHub::new(Arc::clone(&store));
        let mut revoke_rx = hub.subscribe_revocations();
        let state = Arc::new(AppState {
            config: ServerConfig {
                env: AppEnv::Dev,
                addr: SocketAddr::from(([127, 0, 0, 1], 0)),
                guest_addr: None,
                origin_secret: Some("origin-secret-at-least-32-bytes-long!".to_owned()),
                data_dir: PathBuf::from(".local/test"),
                agent_token: None,
                share: ShareConfig {
                    share_origin: "https://share.example.test".to_owned(),
                    active_kid: "k1".to_owned(),
                    signing_key_b64: Some("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8".to_owned()),
                    kv_account_id: None,
                    kv_namespace_id: None,
                    kv_api_token: None,
                },
                blob_gc_grace_ms: blobs::DEFAULT_BLOB_GC_GRACE_MS,
            },
            default_board_id: BoardId("home".to_owned()),
            store: Arc::clone(&store),
            hub,
            http_client: reqwest::Client::new(),
            tailscale: TailscaleResolver::with_config(PathBuf::from("/nonexistent.sock"), None),
            blob_io_lock: Arc::new(tokio::sync::Mutex::new(())),
        });

        let (status, Json(created)) = share::create_share_handler(
            State(Arc::clone(&state)),
            Json(share::CreateShareRequest {
                board_id: "home".to_owned(),
                role: share::ShareRole::View,
                ttl_secs: Some(3600),
                nickname: Some("Reviewer".to_owned()),
            }),
        )
        .await
        .unwrap();
        assert_eq!(status, StatusCode::CREATED);
        assert!(created.url.starts_with("https://share.example.test/s/"));
        assert_eq!(created.nickname.as_deref(), Some("Reviewer"));

        let Json(listed) = share::list_shares_handler(
            axum::extract::Query(share::ListSharesQuery {
                board_id: "home".to_owned(),
            }),
            State(Arc::clone(&state)),
        )
        .await
        .unwrap();
        assert!(listed.configured);
        assert_eq!(listed.links.len(), 1);
        assert_eq!(listed.links[0].jti, created.jti);

        let Json(revoked) = share::revoke_share_handler(
            State(Arc::clone(&state)),
            Json(share::RevokeShareRequest {
                jti: Some(created.jti.clone()),
                board_id: None,
                revoke_all: false,
            }),
        )
        .await
        .unwrap();
        assert!(revoked.ok);
        assert_eq!(revoked.revoked_count, 1);
        assert!(store.is_share_revoked(&created.jti));
        assert_eq!(
            revoke_rx.try_recv().unwrap(),
            hub::RevokeEvent::Jti(created.jti)
        );
    }

    #[tokio::test]
    async fn guest_router_only_exposes_ws_board_route() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let store = Arc::new(BoardStore::open_in_memory().unwrap());
        let hub = BoardHub::new(Arc::clone(&store));
        let state = Arc::new(AppState {
            config: ServerConfig {
                env: AppEnv::Dev,
                addr: SocketAddr::from(([127, 0, 0, 1], 0)),
                guest_addr: None,
                origin_secret: Some("origin-secret-at-least-32-bytes-long!".to_owned()),
                data_dir: PathBuf::from(".local/test"),
                agent_token: None,
                share: ShareConfig {
                    share_origin: "https://share.example.test".to_owned(),
                    active_kid: "k1".to_owned(),
                    signing_key_b64: None,
                    kv_account_id: None,
                    kv_namespace_id: None,
                    kv_api_token: None,
                },
                blob_gc_grace_ms: blobs::DEFAULT_BLOB_GC_GRACE_MS,
            },
            default_board_id: BoardId("home".to_owned()),
            store,
            hub,
            http_client: reqwest::Client::new(),
            tailscale: TailscaleResolver::with_config(PathBuf::from("/nonexistent.sock"), None),
            blob_io_lock: Arc::new(tokio::sync::Mutex::new(())),
        });

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_task = tokio::spawn(async move {
            let _ = axum::serve(listener, build_guest_router(state)).await;
        });

        for path in [
            "/health",
            "/mcp",
            "/api/boards",
            "/api/boards/",
            "/api/boards/home",
            "/api/boards/home/undo-agent-turn",
            "/api/folders",
            "/api/folders/",
            "/api/folders/f1",
            "/api/search",
            "/api/search/",
            "/api/search?q=test",
            "/api/prefs",
            "/api/session",
            "/api/share",
            "/api/blobs",
            "/api/blobs/",
        ] {
            for method in ["GET", "POST", "PATCH", "DELETE"] {
                let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
                let req = format!(
                    "{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
                );
                stream.write_all(req.as_bytes()).await.unwrap();
                let mut buf = Vec::new();
                stream.read_to_end(&mut buf).await.unwrap();
                let resp = String::from_utf8_lossy(&buf);
                assert!(
                    resp.starts_with("HTTP/1.1 404"),
                    "expected 404 on guest router for {method} {path}, got: {resp}"
                );
            }
        }
        for method in ["POST", "PATCH", "DELETE"] {
            let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
            let req = format!(
                "{method} /api/blobs/{} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
                "a".repeat(64)
            );
            stream.write_all(req.as_bytes()).await.unwrap();
            let mut buf = Vec::new();
            stream.read_to_end(&mut buf).await.unwrap();
            let resp = String::from_utf8_lossy(&buf);
            assert!(
                resp.starts_with("HTTP/1.1 405"),
                "expected 405 on guest router for {method} /api/blobs/{{hash}}, got: {resp}"
            );
        }

        server_task.abort();
    }

    fn make_test_state(with_signing_key: bool) -> Arc<AppState> {
        let store = Arc::new(BoardStore::open_in_memory().unwrap());
        let hub = BoardHub::new(Arc::clone(&store));
        Arc::new(AppState {
            config: ServerConfig {
                env: AppEnv::Dev,
                addr: SocketAddr::from(([127, 0, 0, 1], 0)),
                guest_addr: None,
                origin_secret: Some("origin-secret-at-least-32-bytes-long!".to_owned()),
                data_dir: PathBuf::from(".local/test"),
                agent_token: None,
                share: ShareConfig {
                    share_origin: "https://share.example.test".to_owned(),
                    active_kid: "k1".to_owned(),
                    signing_key_b64: with_signing_key
                        .then(|| "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8".to_owned()),
                    kv_account_id: None,
                    kv_namespace_id: None,
                    kv_api_token: None,
                },
                blob_gc_grace_ms: blobs::DEFAULT_BLOB_GC_GRACE_MS,
            },
            default_board_id: BoardId("home".to_owned()),
            store,
            hub,
            http_client: reqwest::Client::new(),
            tailscale: TailscaleResolver::with_config(PathBuf::from("/nonexistent.sock"), None),
            blob_io_lock: Arc::new(tokio::sync::Mutex::new(())),
        })
    }

    async fn spawn_owner(state: Arc<AppState>) -> (SocketAddr, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                build_router(state).into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await;
        });
        (addr, handle)
    }

    async fn call_json(
        client: &reqwest::Client,
        method: reqwest::Method,
        url: &str,
        body: Option<serde_json::Value>,
    ) -> (StatusCode, serde_json::Value) {
        let mut req = client.request(method, url);
        if let Some(payload) = body {
            req = req
                .header("content-type", "application/json")
                .body(serde_json::to_vec(&payload).unwrap());
        }
        let resp = req.send().await.unwrap();
        let status = resp.status();
        let bytes = resp.bytes().await.unwrap();
        let val = serde_json::from_slice(&bytes).unwrap();
        (status, val)
    }

    #[tokio::test]
    async fn folder_crud_and_cycle_rejection_http_roundtrip() {
        let state = make_test_state(false);
        let (addr, server_task) = spawn_owner(state).await;
        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        let (st, f1) = call_json(
            &client,
            reqwest::Method::POST,
            &format!("{base}/api/folders"),
            Some(serde_json::json!({ "id": "f1", "name": "Work", "sort_order": 1 })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(f1["folder"]["id"], "f1");

        let (st, f2) = call_json(
            &client,
            reqwest::Method::POST,
            &format!("{base}/api/folders"),
            Some(serde_json::json!({ "id": "f2", "name": "Sub", "parent_folder_id": "f1" })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(f2["folder"]["parent_folder_id"], "f1");

        let (st, _) = call_json(
            &client,
            reqwest::Method::PATCH,
            &format!("{base}/api/folders/f1"),
            Some(serde_json::json!({ "parent_folder_id": "f2" })),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        let (st, list) = call_json(
            &client,
            reqwest::Method::GET,
            &format!("{base}/api/folders"),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(list["folders"].as_array().unwrap().len(), 2);

        let (st, _) = call_json(
            &client,
            reqwest::Method::DELETE,
            &format!("{base}/api/folders/f1"),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        server_task.abort();
    }

    #[tokio::test]
    async fn board_crud_move_and_null_parent_http_roundtrip() {
        let state = make_test_state(false);
        let (addr, server_task) = spawn_owner(state).await;
        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        let _ = call_json(
            &client,
            reqwest::Method::POST,
            &format!("{base}/api/folders"),
            Some(serde_json::json!({ "id": "f2", "name": "Sub" })),
        )
        .await;
        let (st, b) = call_json(
            &client,
            reqwest::Method::POST,
            &format!("{base}/api/boards"),
            Some(serde_json::json!({
                "id": "b1", "title": "Spec", "parent_folder_id": "f2", "tags": ["m1"]
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(b["board"]["parent_folder_id"], "f2");

        let (st, _) = call_json(
            &client,
            reqwest::Method::POST,
            &format!("{base}/api/boards"),
            Some(serde_json::json!({ "id": "b1", "title": "Dup" })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT);
        let (st, _) = call_json(
            &client,
            reqwest::Method::POST,
            &format!("{base}/api/boards"),
            Some(serde_json::json!({ "title": "Bad", "parent_folder_id": "missing" })),
        )
        .await;
        assert_eq!(st, StatusCode::NOT_FOUND);

        let (st, patched) = call_json(
            &client,
            reqwest::Method::PATCH,
            &format!("{base}/api/boards/b1"),
            Some(serde_json::json!({ "title": "Spec v2" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(patched["board"]["parent_folder_id"], "f2");

        let (st, unfiled) = call_json(
            &client,
            reqwest::Method::PATCH,
            &format!("{base}/api/boards/b1"),
            Some(serde_json::json!({ "parent_folder_id": null })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(
            unfiled["board"]["parent_folder_id"],
            serde_json::Value::Null
        );
        server_task.abort();
    }

    async fn seed_physics_card(hub: &BoardHub, board_id: &str) {
        let node = Node {
            id: NodeId("c1".to_owned()),
            parent: None,
            bounds: Rect::new(0.0, 0.0, 200.0, 120.0),
            rotation_rad: 0.0,
            z_order: "a0".to_owned(),
            kind: NodeKind::Card {
                text_key: "k1".to_owned(),
                fill: Oklch::new(0.9, 0.02, 0.0, 1.0),
                style: canvas_schema::CardStyle::default(),
            },
            extra: BTreeMap::new(),
        };
        let bid = BoardId(board_id.to_owned());
        hub.dispatch_agent_command(
            &bid,
            &Command::CreateNode {
                node,
                agent_turn: None,
            },
        )
        .await
        .unwrap();
        hub.edit_agent_card_text(
            &bid,
            "c1",
            &canvas_sync::Utf16Splice {
                utf16_start: 0,
                utf16_delete_len: 0,
                insert_text: "Hamiltonian energy conservation".to_owned(),
            },
            None,
        )
        .await
        .unwrap();
        hub.refresh_fts(&bid).await.unwrap();
    }

    #[tokio::test]
    async fn fts5_indexes_commits_snapshots_and_search_http_roundtrip() {
        let state = make_test_state(false);
        state
            .hub
            .bootstrap_default_board(&state.default_board_id)
            .await
            .unwrap();
        let (addr, server_task) = spawn_owner(Arc::clone(&state)).await;
        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        let (st, created) = call_json(
            &client,
            reqwest::Method::POST,
            &format!("{base}/api/boards"),
            Some(serde_json::json!({ "title": "Physics Notes", "tags": ["relativity"] })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let board_id = created["board"]["id"].as_str().unwrap().to_owned();
        seed_physics_card(&state.hub, &board_id).await;

        let (st, res) = call_json(
            &client,
            reqwest::Method::GET,
            &format!("{base}/api/search?q=Hamiltonian"),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(res["results"][0]["board_id"], board_id);

        let (st, _) = call_json(
            &client,
            reqwest::Method::GET,
            &format!("{base}/api/search?q=%24E%3Dmc%5E2%24"),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let _ = call_json(
            &client,
            reqwest::Method::PATCH,
            &format!("{base}/api/boards/{board_id}"),
            Some(serde_json::json!({ "archived": true })),
        )
        .await;
        let (_, active) = call_json(
            &client,
            reqwest::Method::GET,
            &format!("{base}/api/search?q=Hamiltonian"),
            None,
        )
        .await;
        assert!(active["results"].as_array().unwrap().is_empty());
        let (_, all) = call_json(
            &client,
            reqwest::Method::GET,
            &format!("{base}/api/search?q=Hamiltonian&include_archived=true"),
            None,
        )
        .await;
        assert_eq!(all["results"].as_array().unwrap().len(), 1);
        server_task.abort();
    }

    async fn connect_owner_ws(addr: SocketAddr, board: &str) -> tokio::net::TcpStream {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut ws_stream = tokio::net::TcpStream::connect(addr).await.unwrap();
        let req = format!(
            "GET /ws/board/{board} HTTP/1.1\r\n\
             Host: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
        );
        ws_stream.write_all(req.as_bytes()).await.unwrap();
        let mut hdr_buf = [0_u8; 512];
        let n = ws_stream.read(&mut hdr_buf).await.unwrap();
        let hdr_text = String::from_utf8_lossy(hdr_buf.get(..n).unwrap_or_default());
        assert!(hdr_text.starts_with("HTTP/1.1 101"));
        ws_stream
    }

    #[tokio::test]
    async fn delete_board_evicts_ws_revokes_shares_and_blocks_resurrection() {
        use tokio::io::AsyncReadExt;
        let state = make_test_state(true);
        let (addr, server_task) = spawn_owner(Arc::clone(&state)).await;
        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        let (st, _) = call_json(
            &client,
            reqwest::Method::POST,
            &format!("{base}/api/boards"),
            Some(serde_json::json!({ "id": "b-del", "title": "Ephemeral" })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let (_, share_res) = call_json(
            &client,
            reqwest::Method::POST,
            &format!("{base}/api/share"),
            Some(serde_json::json!({ "board_id": "b-del", "role": "view" })),
        )
        .await;
        let jti = share_res["jti"].as_str().unwrap().to_owned();
        let mut ws_stream = connect_owner_ws(addr, "b-del").await;

        let (st, del_body) = call_json(
            &client,
            reqwest::Method::DELETE,
            &format!("{base}/api/boards/b-del"),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(del_body["ok"], true);
        assert!(state.store.is_share_revoked(&jti));

        let mut frame_buf = [0_u8; 64];
        let fn_len = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            ws_stream.read(&mut frame_buf),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(fn_len >= 4);
        assert_eq!(frame_buf[0], 0x88);
        assert_eq!(u16::from_be_bytes([frame_buf[2], frame_buf[3]]), 4004);

        let reconnect = client
            .get(format!("{base}/ws/board/b-del"))
            .header("upgrade", "websocket")
            .header("connection", "Upgrade")
            .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
            .header("sec-websocket-version", "13")
            .send()
            .await
            .unwrap();
        assert_eq!(reconnect.status(), StatusCode::NOT_FOUND);
        assert!(
            state
                .hub
                .undo_agent_turn(&BoardId("b-del".to_owned()), &AgentTurnId("t1".to_owned()))
                .await
                .is_err()
        );
        assert!(!state.store.board_exists(&BoardId("b-del".to_owned())));
        server_task.abort();
    }

    #[tokio::test]
    async fn guest_ws_accepts_existing_board_and_rejects_missing_board() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let state = make_test_state(false);
        state
            .hub
            .bootstrap_default_board(&state.default_board_id)
            .await
            .unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_task = tokio::spawn(async move {
            let _ = axum::serve(listener, build_guest_router(state)).await;
        });

        let send_guest_ws = |board: &str| {
            let req = format!(
                "GET /ws/board/{board} HTTP/1.1\r\n\
                 Host: localhost\r\n\
                 Upgrade: websocket\r\n\
                 Connection: Upgrade\r\n\
                 Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
                 Sec-WebSocket-Version: 13\r\n\
                 x-canvas-origin-secret: origin-secret-at-least-32-bytes-long!\r\n\
                 x-canvas-guest: 1\r\n\
                 x-canvas-board-id: {board}\r\n\
                 x-canvas-role: view\r\n\
                 x-canvas-share-exp: 4102444800\r\n\
                 x-canvas-share-jti: jti_guest_ok\r\n\r\n"
            );
            async move {
                let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
                stream.write_all(req.as_bytes()).await.unwrap();
                let mut buf = [0_u8; 512];
                let n = stream.read(&mut buf).await.unwrap();
                String::from_utf8_lossy(buf.get(..n).unwrap_or_default()).into_owned()
            }
        };

        let ok_resp = send_guest_ws("home").await;
        assert!(ok_resp.starts_with("HTTP/1.1 101"), "got: {ok_resp}");

        let missing_resp = send_guest_ws("nonexistent").await;
        assert!(
            missing_resp.starts_with("HTTP/1.1 404"),
            "got: {missing_resp}"
        );

        server_task.abort();
    }

    struct TempDirGuard(PathBuf);
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn make_disk_test_state(db_path: &std::path::Path) -> Arc<AppState> {
        let store = Arc::new(BoardStore::open(db_path).unwrap());
        let hub = BoardHub::new(Arc::clone(&store));
        Arc::new(AppState {
            config: ServerConfig {
                env: AppEnv::Dev,
                addr: SocketAddr::from(([127, 0, 0, 1], 0)),
                guest_addr: None,
                origin_secret: Some("origin-secret-at-least-32-bytes-long!".to_owned()),
                data_dir: db_path.parent().unwrap().to_path_buf(),
                agent_token: None,
                share: ShareConfig {
                    share_origin: "https://share.example.test".to_owned(),
                    active_kid: "k1".to_owned(),
                    signing_key_b64: None,
                    kv_account_id: None,
                    kv_namespace_id: None,
                    kv_api_token: None,
                },
                blob_gc_grace_ms: blobs::DEFAULT_BLOB_GC_GRACE_MS,
            },
            default_board_id: BoardId("home".to_owned()),
            store,
            hub,
            http_client: reqwest::Client::new(),
            tailscale: TailscaleResolver::with_config(PathBuf::from("/nonexistent.sock"), None),
            blob_io_lock: Arc::new(tokio::sync::Mutex::new(())),
        })
    }

    async fn ws_upgrade_status(
        client: &reqwest::Client,
        addr: SocketAddr,
        board: &str,
    ) -> StatusCode {
        client
            .get(format!("http://{addr}/ws/board/{board}"))
            .header("upgrade", "websocket")
            .header("connection", "Upgrade")
            .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
            .header("sec-websocket-version", "13")
            .send()
            .await
            .unwrap()
            .status()
    }

    #[tokio::test]
    async fn deleted_board_tombstone_persists_across_server_restart() {
        let dir = std::env::temp_dir().join(format!(
            "canvas-h2-restart-{}-{}",
            std::process::id(),
            store::now_unix_ms()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let _guard = TempDirGuard(dir.clone());
        let db_path = dir.join("canvas.sqlite");
        let client = reqwest::Client::new();

        let state1 = make_disk_test_state(&db_path);
        state1
            .hub
            .bootstrap_default_board(&state1.default_board_id)
            .await
            .unwrap();
        let (addr1, task1) = spawn_owner(Arc::clone(&state1)).await;
        let (st, _) = call_json(
            &client,
            reqwest::Method::POST,
            &format!("http://{addr1}/api/boards"),
            Some(serde_json::json!({ "id": "b-restart-del", "title": "Doomed" })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let (st, _) = call_json(
            &client,
            reqwest::Method::DELETE,
            &format!("http://{addr1}/api/boards/b-restart-del"),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        task1.abort();
        drop(state1);

        let state2 = make_disk_test_state(&db_path);
        state2
            .hub
            .bootstrap_default_board(&state2.default_board_id)
            .await
            .unwrap();
        let deleted_id = BoardId("b-restart-del".to_owned());
        assert!(state2.hub.is_deleted(&deleted_id).await);
        assert!(
            state2
                .hub
                .room(&deleted_id)
                .await
                .deleted
                .load(std::sync::atomic::Ordering::Acquire)
        );
        assert!(!state2.store.board_exists(&deleted_id));
        assert!(state2.store.board_exists(&BoardId("home".to_owned())));

        let (addr2, task2) = spawn_owner(Arc::clone(&state2)).await;
        assert_eq!(
            ws_upgrade_status(&client, addr2, "b-restart-del").await,
            StatusCode::NOT_FOUND
        );
        let (st, boards_res) = call_json(
            &client,
            reqwest::Method::GET,
            &format!("http://{addr2}/api/boards"),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let ids: Vec<&str> = boards_res["boards"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|b| b["id"].as_str())
            .collect();
        assert_eq!(ids, vec!["home"]);

        let (st, _) = call_json(
            &client,
            reqwest::Method::POST,
            &format!("http://{addr2}/api/boards"),
            Some(serde_json::json!({ "id": "b-restart-del", "title": "Reborn" })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        assert!(!state2.hub.is_deleted(&deleted_id).await);
        drop(connect_owner_ws(addr2, "b-restart-del").await);
        task2.abort();
    }

    #[tokio::test]
    async fn deleted_home_board_does_not_resurrect_across_restart() {
        let dir = std::env::temp_dir().join(format!(
            "canvas-h2-home-{}-{}",
            std::process::id(),
            store::now_unix_ms()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let _guard = TempDirGuard(dir.clone());
        let db_path = dir.join("canvas.sqlite");

        let state1 = make_disk_test_state(&db_path);
        state1
            .hub
            .bootstrap_default_board(&state1.default_board_id)
            .await
            .unwrap();
        assert!(
            state1
                .hub
                .delete_board(&BoardId("home".to_owned()))
                .await
                .unwrap()
        );
        drop(state1);

        let state2 = make_disk_test_state(&db_path);
        state2
            .hub
            .bootstrap_default_board(&state2.default_board_id)
            .await
            .unwrap();
        let home = BoardId("home".to_owned());
        assert!(state2.hub.is_deleted(&home).await);
        assert!(!state2.store.board_exists(&home));
        assert!(
            state2
                .hub
                .room(&home)
                .await
                .deleted
                .load(std::sync::atomic::Ordering::Acquire)
        );
    }

    async fn assert_owner_canv1_and_etag(
        client: &reqwest::Client,
        owner_addr: SocketAddr,
    ) -> String {
        let res = client
            .get(format!("http://{owner_addr}/api/snapshot/b-snap"))
            .header("Accept", canvas_sync::SNAPSHOT_BIN_MIME)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let etag = res
            .headers()
            .get("etag")
            .and_then(|v| v.to_str().ok())
            .unwrap()
            .to_owned();
        let body = res.bytes().await.unwrap();
        assert!(body.starts_with(b"CANV\x01"));
        let decoded = canvas_sync::decode_snapshot_bin(&body).unwrap();
        assert!(matches!(
            decoded,
            canvas_schema::SyncServerMsg::Snapshot { ref board_id, ref nodes, .. }
                if board_id.0 == "b-snap" && nodes.len() == 1
        ));
        etag
    }

    async fn assert_owner_http_snapshot(client: &reqwest::Client, owner_addr: SocketAddr) {
        let etag = assert_owner_canv1_and_etag(client, owner_addr).await;
        let res_304 = client
            .get(format!("http://{owner_addr}/api/snapshot/b-snap"))
            .header("Accept", canvas_sync::SNAPSHOT_BIN_MIME)
            .header("If-None-Match", &etag)
            .send()
            .await
            .unwrap();
        assert_eq!(res_304.status(), StatusCode::NOT_MODIFIED);
        assert!(res_304.bytes().await.unwrap().is_empty());

        let res_json = client
            .get(format!("http://{owner_addr}/api/snapshot/b-snap"))
            .header("Accept", "application/json")
            .send()
            .await
            .unwrap();
        assert_eq!(res_json.status(), StatusCode::OK);
        let json_bytes = res_json.bytes().await.unwrap();
        let parsed: serde_json::Value = serde_json::from_slice(&json_bytes).unwrap();
        assert_eq!(parsed["type"], "snapshot");
        assert_eq!(parsed["board_id"], "b-snap");
    }

    async fn assert_guest_http_snapshot(client: &reqwest::Client, guest_addr: SocketAddr) {
        let unauth = client
            .get(format!("http://{guest_addr}/api/snapshot/b-snap"))
            .send()
            .await
            .unwrap();
        assert!(
            unauth.status() == StatusCode::UNAUTHORIZED || unauth.status() == StatusCode::FORBIDDEN
        );

        let exp = (store::now_unix_ms() / 1000 + 3600).to_string();
        let guest_ok = client
            .get(format!("http://{guest_addr}/api/snapshot/b-snap"))
            .header("Accept", canvas_sync::SNAPSHOT_BIN_MIME)
            .header(
                "X-Canvas-Origin-Secret",
                "origin-secret-at-least-32-bytes-long!",
            )
            .header("X-Canvas-Guest", "1")
            .header("X-Canvas-Board-Id", "b-snap")
            .header("X-Canvas-Role", "view")
            .header("X-Canvas-Share-Jti", "jti-snap-1")
            .header("X-Canvas-Share-Exp", &exp)
            .send()
            .await
            .unwrap();
        assert_eq!(guest_ok.status(), StatusCode::OK);
        assert!(guest_ok.bytes().await.unwrap().starts_with(b"CANV\x01"));

        let guest_wrong = client
            .get(format!("http://{guest_addr}/api/snapshot/home"))
            .header(
                "X-Canvas-Origin-Secret",
                "origin-secret-at-least-32-bytes-long!",
            )
            .header("X-Canvas-Guest", "1")
            .header("X-Canvas-Board-Id", "b-snap")
            .header("X-Canvas-Role", "view")
            .header("X-Canvas-Share-Jti", "jti-snap-1")
            .header("X-Canvas-Share-Exp", &exp)
            .send()
            .await
            .unwrap();
        assert_eq!(guest_wrong.status(), StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn http_snapshot_serves_canv1_binary_etag_304_json_fallback_and_guest_isolation() {
        let state = make_test_state(false);
        let (owner_addr, owner_task) = spawn_owner(Arc::clone(&state)).await;
        let guest_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let guest_addr = guest_listener.local_addr().unwrap();
        let guest_state = Arc::clone(&state);
        let guest_task = tokio::spawn(async move {
            let _ = axum::serve(guest_listener, build_guest_router(guest_state)).await;
        });

        let client = reqwest::Client::new();
        let (st, _) = call_json(
            &client,
            reqwest::Method::POST,
            &format!("http://{owner_addr}/api/boards"),
            Some(serde_json::json!({ "id": "b-snap", "title": "Snapshot Board" })),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);

        let mut eng = canvas_engine::CanvasEngine::new(BoardId("b-snap".to_owned()));
        eng.sync_connected();
        let _ = eng.drain_sync_outbox();
        let _ = eng.create_card(canvas_math::Rect::new(20.0, 20.0, 240.0, 120.0), "Hello");
        for msg in eng.drain_sync_outbox() {
            if let canvas_schema::SyncClientMsg::PushPatch { op_id, patch } = msg {
                let _ = state
                    .hub
                    .push_patch(&BoardId("b-snap".to_owned()), op_id, patch)
                    .await;
            }
        }

        assert_owner_http_snapshot(&client, owner_addr).await;
        assert_guest_http_snapshot(&client, guest_addr).await;

        owner_task.abort();
        guest_task.abort();
    }
}
