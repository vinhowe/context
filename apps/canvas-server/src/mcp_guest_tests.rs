use crate::AppState;
use crate::hub::BoardHub;
use crate::mcp::JsonRpcRequest;
use crate::mcp_guest::{guest_mcp_handler, sanitize_guest_patch_for_board};
use crate::share::{ShareConfig, now_unix_secs};
use crate::share_kv::{hash_share_token, mint_opaque_v2_token};
use crate::store::BoardStore;
use crate::tailscale::TailscaleResolver;
use crate::{AppEnv, ServerConfig};
use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use canvas_math::Rect;
use canvas_schema::{AtomicPatch, BoardId, Node, NodeId, NodeKind, NodeOp};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

const TEST_ORIGIN_SECRET: &str = "origin-secret-at-least-32-bytes-long!!";

async fn make_test_state() -> Arc<AppState> {
    let store = Arc::new(BoardStore::open_in_memory().unwrap());
    let hub = BoardHub::new(Arc::clone(&store));
    let default_board_id = BoardId("home".to_owned());
    hub.bootstrap_default_board(&default_board_id)
        .await
        .unwrap();
    Arc::new(AppState {
        config: ServerConfig {
            env: AppEnv::Dev,
            addr: SocketAddr::from(([127, 0, 0, 1], 0)),
            guest_addr: None,
            origin_secret: Some(TEST_ORIGIN_SECRET.to_owned()),
            data_dir: PathBuf::from(".local/test"),
            agent_token: None,
            share: ShareConfig {
                share_origin: "https://share-dev.example.test".to_owned(),
                active_kid: "k1".to_owned(),
                signing_key_b64: None,
                kv_account_id: None,
                kv_namespace_id: None,
                kv_api_token: None,
            },
            blob_gc_grace_ms: crate::blobs::DEFAULT_BLOB_GC_GRACE_MS,
        },
        default_board_id,
        store,
        hub,
        http_client: reqwest::Client::new(),
        tailscale: TailscaleResolver::with_config(PathBuf::from("/nonexistent.sock"), None),
        blob_io_lock: Arc::new(tokio::sync::Mutex::new(())),
    })
}

fn guest_headers(board_id: &str, role: &str, jti: &str) -> HeaderMap {
    let mut h = HeaderMap::new();
    h.insert(
        "x-canvas-origin-secret",
        TEST_ORIGIN_SECRET.parse().unwrap(),
    );
    h.insert("x-canvas-guest", "1".parse().unwrap());
    h.insert("x-canvas-share-mcp", "1".parse().unwrap());
    h.insert("x-canvas-board-id", board_id.parse().unwrap());
    h.insert("x-canvas-role", role.parse().unwrap());
    h.insert("x-canvas-share-jti", jti.parse().unwrap());
    h.insert(
        "x-canvas-share-exp",
        (now_unix_secs() + 3600).to_string().parse().unwrap(),
    );
    h.insert("x-canvas-nickname", "Alex".parse().unwrap());
    h
}

async fn call_guest(
    state: &Arc<AppState>,
    headers: HeaderMap,
    method: &str,
    params: Value,
) -> (StatusCode, Value) {
    let (status, Json(resp)) = guest_mcp_handler(
        headers,
        State(Arc::clone(state)),
        Json(JsonRpcRequest {
            jsonrpc: Some("2.0".to_owned()),
            id: Some(json!(1)),
            method: method.to_owned(),
            params,
        }),
    )
    .await;
    (status, serde_json::to_value(resp).unwrap())
}

#[test]
fn opaque_v2_token_has_256_bit_format_and_deterministic_sha256() {
    let (token, hash) = mint_opaque_v2_token().unwrap();
    assert!(token.starts_with("ctx_s2_"));
    assert_eq!(token.len(), 7 + 43);
    assert_eq!(hash.len(), 64);
    assert_eq!(hash, hash_share_token(&token));
}

#[tokio::test]
async fn guest_mcp_enforces_tool_allowlist_board_pinning_and_untrusted_widgets() {
    let state = make_test_state().await;
    let view_h = guest_headers("home", "view", "jti_view_1");
    let edit_h = guest_headers("home", "edit", "jti_edit_1");

    // View-only MCP exposes only read tools and blocks writes.
    let (st, list_view) = call_guest(&state, view_h.clone(), "tools/list", json!({})).await;
    assert_eq!(st, StatusCode::OK);
    let view_names: Vec<&str> = list_view["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(view_names.contains(&"canvas_get_semantic_tree"));
    assert!(!view_names.contains(&"canvas_create_widget"));
    assert!(!view_names.contains(&"canvas_list_boards"));

    let (_, denied_write) = call_guest(
        &state,
        view_h,
        "tools/call",
        json!({ "name": "canvas_create_widget", "arguments": { "bundle_id": "ai.demo", "html": "<div>x</div>" } }),
    )
    .await;
    assert_eq!(denied_write["result"]["isError"], json!(true));

    // Edit MCP blocks workspace-wide and live-frame tools + cross-board access.
    let (_, list_edit) = call_guest(&state, edit_h.clone(), "tools/list", json!({})).await;
    let edit_names: Vec<&str> = list_edit["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(edit_names.contains(&"canvas_create_widget"));
    assert!(!edit_names.contains(&"canvas_list_boards"));
    assert!(!edit_names.contains(&"canvas_create_board"));
    assert!(!edit_names.contains(&"canvas_upsert_live_frame"));

    let (_, wrong_board) = call_guest(
        &state,
        edit_h.clone(),
        "tools/call",
        json!({ "name": "canvas_get_semantic_tree", "arguments": { "board_id": "other-board" } }),
    )
    .await;
    assert_eq!(wrong_board["result"]["isError"], json!(true));

    // Creating app.frame via guest MCP is rejected.
    let (_, app_frame_err) = call_guest(
        &state,
        edit_h.clone(),
        "tools/call",
        json!({ "name": "canvas_create_widget", "arguments": { "bundle_id": "app.frame", "html": "<div>nope</div>" } }),
    )
    .await;
    assert_eq!(app_frame_err["result"]["isError"], json!(true));

    // Creating an HTML widget succeeds and stamps untrusted_html = true on the persisted node.
    let (_, created) = call_guest(
        &state,
        edit_h.clone(),
        "tools/call",
        json!({
            "name": "canvas_create_widget",
            "arguments": {
                "bundle_id": "ai.demo",
                "title": "Guest Demo",
                "html": "<div>Hello from external agent</div>"
            }
        }),
    )
    .await;
    assert!(created["result"]["isError"].is_null());
    let node_id = created["result"]["structuredContent"]["node_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let room = state.hub.room(&BoardId("home".to_owned())).await;
    let guard = room.state.lock().await;
    let node = guard.doc.nodes.get(&NodeId(node_id)).unwrap();
    assert!(node.is_untrusted_widget());
}

#[test]
fn sanitize_guest_patch_stamps_untrusted_and_rejects_app_frame() {
    let mut ok_patch = AtomicPatch {
        ops: vec![NodeOp::Upsert(Node {
            id: NodeId("w-g1".to_owned()),
            parent: None,
            bounds: Rect::new(0.0, 0.0, 200.0, 120.0),
            rotation_rad: 0.0,
            z_order: "a0".to_owned(),
            kind: NodeKind::Widget {
                bundle_id: "ai.calc".to_owned(),
                state_json: "{}".to_owned(),
                title: None,
                html: Some("<div>hi</div>".to_owned()),
                snapshot_data_url: None,
                summary: None,
                error_message: None,
            },
            extra: BTreeMap::new(),
        })],
        inverse: Vec::new(),
        agent_turn: None,
    };
    assert!(sanitize_guest_patch_for_board(&mut ok_patch, |_| true).is_ok());
    let NodeOp::Upsert(ref node) = ok_patch.ops[0] else {
        panic!("expected upsert");
    };
    assert!(node.is_untrusted_widget());

    let mut bad_patch = AtomicPatch {
        ops: vec![NodeOp::Upsert(Node {
            id: NodeId("w-g2".to_owned()),
            parent: None,
            bounds: Rect::new(0.0, 0.0, 200.0, 120.0),
            rotation_rad: 0.0,
            z_order: "a1".to_owned(),
            kind: NodeKind::Widget {
                bundle_id: "app.frame".to_owned(),
                state_json: "{}".to_owned(),
                title: None,
                html: None,
                snapshot_data_url: None,
                summary: None,
                error_message: None,
            },
            extra: BTreeMap::new(),
        })],
        inverse: Vec::new(),
        agent_turn: None,
    };
    assert!(sanitize_guest_patch_for_board(&mut bad_patch, |_| true).is_err());
}

#[tokio::test]
async fn guest_router_rejects_unauthenticated_post_mcp_with_401() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let state = make_test_state().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, crate::build_guest_router(state)).await;
    });
    let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#;
    let req = format!(
        "POST /mcp HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).await.unwrap();
    let resp = String::from_utf8_lossy(&buf);
    assert!(resp.starts_with("HTTP/1.1 401"), "got: {resp}");
    task.abort();
}

#[tokio::test]
async fn share_api_mint_list_and_revoke_supports_opaque_pq_and_mcp_scope() {
    let store = Arc::new(BoardStore::open_in_memory().unwrap());
    let hub = BoardHub::new(Arc::clone(&store));
    let mut revoke_rx = hub.subscribe_revocations();
    let state = Arc::new(AppState {
        config: ServerConfig {
            env: AppEnv::Dev,
            addr: SocketAddr::from(([127, 0, 0, 1], 0)),
            guest_addr: None,
            origin_secret: Some(TEST_ORIGIN_SECRET.to_owned()),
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
            blob_gc_grace_ms: crate::blobs::DEFAULT_BLOB_GC_GRACE_MS,
        },
        default_board_id: BoardId("home".to_owned()),
        store: Arc::clone(&store),
        hub,
        http_client: reqwest::Client::new(),
        tailscale: TailscaleResolver::with_config(PathBuf::from("/nonexistent.sock"), None),
        blob_io_lock: Arc::new(tokio::sync::Mutex::new(())),
    });

    let (status, Json(created)) = crate::share::create_share_handler(
        State(Arc::clone(&state)),
        Json(crate::share::CreateShareRequest {
            board_id: "home".to_owned(),
            role: crate::share::ShareRole::Edit,
            mcp: true,
            ttl_secs: Some(3600),
            nickname: Some("Reviewer".to_owned()),
        }),
    )
    .await
    .unwrap();
    assert_eq!(status, StatusCode::CREATED);
    assert!(
        created
            .url
            .starts_with("https://share.example.test/s/ctx_s2_")
    );
    assert!(created.token.starts_with("ctx_s2_"));
    assert!(created.mcp);
    assert_eq!(
        created.mcp_url.as_deref(),
        Some("https://share.example.test/mcp")
    );
    assert_eq!(created.nickname.as_deref(), Some("Reviewer"));

    let Json(listed) = crate::share::list_shares_handler(
        axum::extract::Query(crate::share::ListSharesQuery {
            board_id: "home".to_owned(),
        }),
        State(Arc::clone(&state)),
    )
    .await
    .unwrap();
    assert!(listed.configured);
    assert_eq!(listed.links.len(), 1);
    assert_eq!(listed.links[0].jti, created.jti);
    assert!(listed.links[0].mcp);

    let Json(revoked) = crate::share::revoke_share_handler(
        State(Arc::clone(&state)),
        Json(crate::share::RevokeShareRequest {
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
        crate::hub::RevokeEvent::Jti(created.jti)
    );
}

#[test]
fn sanitize_guest_patch_clears_inverse_turn_and_blocks_unattached_media() {
    use crate::mcp_guest::{sanitize_guest_command_for_board, sanitize_guest_patch_for_board};
    use canvas_schema::{AgentTurnId, BlobHash, Command, MediaSource};

    let mut patch = AtomicPatch {
        ops: Vec::new(),
        inverse: vec![NodeOp::Upsert(Node {
            id: NodeId("w-inv".to_owned()),
            parent: None,
            bounds: Rect::new(0.0, 0.0, 100.0, 100.0),
            rotation_rad: 0.0,
            z_order: "a0".to_owned(),
            kind: NodeKind::Widget {
                bundle_id: "app.frame".to_owned(),
                state_json: "{}".to_owned(),
                title: None,
                html: None,
                snapshot_data_url: None,
                summary: None,
                error_message: None,
            },
            extra: BTreeMap::new(),
        })],
        agent_turn: Some(AgentTurnId("guest:jti:evil".to_owned())),
    };
    assert!(sanitize_guest_patch_for_board(&mut patch, |_| false).is_ok());
    assert!(patch.inverse.is_empty());
    assert!(patch.agent_turn.is_none());

    let foreign_sha = "a".repeat(64);
    let media_node = Node {
        id: NodeId("m-probe".to_owned()),
        parent: None,
        bounds: Rect::new(0.0, 0.0, 100.0, 100.0),
        rotation_rad: 0.0,
        z_order: "a1".to_owned(),
        kind: NodeKind::Media {
            source: MediaSource::Image {
                blob: BlobHash(foreign_sha.clone()),
                mime: "image/png".to_owned(),
            },
            is_locked: false,
        },
        extra: BTreeMap::new(),
    };
    let mut probe_patch = AtomicPatch {
        ops: vec![NodeOp::Upsert(media_node.clone())],
        inverse: Vec::new(),
        agent_turn: None,
    };
    assert!(sanitize_guest_patch_for_board(&mut probe_patch, |_| false).is_err());
    assert!(sanitize_guest_patch_for_board(&mut probe_patch, |s| s == foreign_sha).is_ok());

    let mut cmd = Command::CreateNode {
        node: media_node,
        agent_turn: Some(AgentTurnId("owner-turn".to_owned())),
    };
    let scoped = AgentTurnId("guest:jti:t1".to_owned());
    assert!(sanitize_guest_command_for_board(&mut cmd, Some(&scoped), |_| false).is_err());
    assert!(
        sanitize_guest_command_for_board(&mut cmd, Some(&scoped), |s| s == foreign_sha).is_ok()
    );
    let Command::CreateNode { agent_turn, .. } = cmd else {
        panic!("expected CreateNode");
    };
    assert_eq!(agent_turn, Some(scoped));
}

#[tokio::test]
async fn guest_update_widget_without_html_still_marks_owner_widget_untrusted() {
    let state = make_test_state().await;
    let owner_node = Node {
        id: NodeId("w-owner".to_owned()),
        parent: None,
        bounds: Rect::new(0.0, 0.0, 200.0, 120.0),
        rotation_rad: 0.0,
        z_order: "a0".to_owned(),
        kind: NodeKind::Widget {
            bundle_id: "ai.timer".to_owned(),
            state_json: "{}".to_owned(),
            title: Some("Owner".to_owned()),
            html: Some("<div>owner</div>".to_owned()),
            snapshot_data_url: None,
            summary: None,
            error_message: None,
        },
        extra: BTreeMap::new(),
    };
    state
        .hub
        .dispatch_agent_command(
            &BoardId("home".to_owned()),
            &canvas_schema::Command::CreateNode {
                node: owner_node,
                agent_turn: None,
            },
        )
        .await
        .unwrap();

    let req = JsonRpcRequest {
        jsonrpc: Some("2.0".to_owned()),
        id: Some(json!(2)),
        method: "tools/call".to_owned(),
        params: json!({
            "name": "canvas_update_widget",
            "arguments": {
                "node_id": "w-owner",
                "state_json": "{\"injected\":true}"
            }
        }),
    };
    let (status, Json(resp)) = guest_mcp_handler(
        guest_headers("home", "edit", "jti_update_test"),
        State(Arc::clone(&state)),
        Json(req),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(resp.error.is_none());
    let room = state.hub.room(&BoardId("home".to_owned())).await;
    let guard = room.state.lock().await;
    let updated = guard.doc.nodes.get(&NodeId("w-owner".to_owned())).unwrap();
    assert!(updated.is_untrusted_widget());
}
