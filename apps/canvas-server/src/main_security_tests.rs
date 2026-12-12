use crate::hub::BoardHub;
use crate::store::BoardStore;
use crate::test_support::{
    GuestHeadersBuilder, TestApp, TestStateBuilder, raw_http, sample_card_node,
};
use crate::{AppEnv, mcp, resolve_prefs_user, share, ws};
use axum::http::{HeaderMap, StatusCode};
use canvas_math::Rect;
use canvas_schema::{AgentTurnId, BoardId, Command, ToolPreferences};
use std::sync::Arc;

#[tokio::test]
async fn hub_persists_to_sqlite_and_supports_agent_turn_undo() {
    let store = Arc::new(BoardStore::open_in_memory().unwrap());
    let hub = BoardHub::new(Arc::clone(&store));
    let board_id = BoardId("test-board".to_owned());
    let turn = AgentTurnId("agent-turn-1".to_owned());

    let node = sample_card_node(
        "card-ai-1",
        "AI Summary",
        Rect::new(20.0, 40.0, 240.0, 120.0),
        "a00001",
    );
    let (seq, ops) = hub
        .dispatch_agent_command(
            &board_id,
            &Command::create(node).with_agent_turn(Some(turn.clone())),
        )
        .await
        .unwrap();
    assert_eq!((seq, ops), (1, 1));

    let reloaded = store.load_board(&board_id);
    assert_eq!((reloaded.server_seq, reloaded.doc.nodes.len()), (1, 1));

    let (tree_seq, tree) = hub.semantic_tree(&board_id).await;
    assert_eq!((tree_seq, tree.reading_order.len()), (1, 1));

    assert_eq!(hub.undo_agent_turn(&board_id, &turn).await.unwrap(), 2);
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
fn guest_ws_header_validation_fails_closed() {
    let secret = "super-secret-origin-key-at-least-32-bytes";
    let now = 1_700_000_000;
    let base = || {
        GuestHeadersBuilder::new("home")
            .secret(secret)
            .exp(1_700_604_800)
            .jti("jti_123")
            .nickname("  Ada Lovelace  ")
    };

    assert_eq!(
        share::sanitize_nickname(Some("  Ada \n Lovelace \t ")).as_deref(),
        Some("Ada  Lovelace")
    );

    let policy =
        ws::validate_guest_headers(&base().build(), "home", Some(secret), now, |_| false).unwrap();
    assert!(policy.is_guest && !policy.can_write);
    assert_eq!(policy.nickname.as_deref(), Some("Ada Lovelace"));

    let cases: &[(HeaderMap, &str, u64, &str, StatusCode)] = &[
        (
            base().build(),
            "other-board",
            now,
            "",
            StatusCode::FORBIDDEN,
        ),
        (
            base().secret("wrong-secret").build(),
            "home",
            now,
            "",
            StatusCode::UNAUTHORIZED,
        ),
        (
            base().build(),
            "home",
            1_700_604_800,
            "",
            StatusCode::UNAUTHORIZED,
        ),
        (
            base().build(),
            "home",
            now,
            "jti_123",
            StatusCode::FORBIDDEN,
        ),
        (
            base().role("admin").build(),
            "home",
            now,
            "",
            StatusCode::FORBIDDEN,
        ),
    ];
    for (headers, board, ts, revoked_jti, expected) in cases {
        assert_eq!(
            ws::validate_guest_headers(headers, board, Some(secret), *ts, |j| j == *revoked_jti)
                .unwrap_err(),
            *expected
        );
    }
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
async fn guest_router_only_exposes_ws_board_route() {
    let app = TestApp::guest(TestStateBuilder::new().build()).await;
    let addr = app.guest_addr.unwrap();

    for path in [
        "/health",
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
            let req =
                format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
            let resp = raw_http(addr, &req).await;
            assert!(
                resp.starts_with("HTTP/1.1 404"),
                "expected 404 on guest router for {method} {path}, got: {resp}"
            );
        }
    }
    let blob_path = format!("/api/blobs/{}", "a".repeat(64));
    for method in ["POST", "PATCH", "DELETE"] {
        let req = format!(
            "{method} {blob_path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
        );
        let resp = raw_http(addr, &req).await;
        assert!(
            resp.starts_with("HTTP/1.1 405"),
            "expected 405 on guest router for {method} /api/blobs/{{hash}}, got: {resp}"
        );
    }
}

#[tokio::test]
async fn guest_ws_accepts_existing_board_and_rejects_missing_board() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let app = TestApp::guest(TestStateBuilder::new().build_bootstrapped().await).await;
    let addr = app.guest_addr.unwrap();

    let send_guest_ws = |board: &str| {
        let req = format!(
            "GET /ws/board/{board} HTTP/1.1\r\n\
             Host: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\
             x-canvas-origin-secret: origin-secret-at-least-32-bytes-long!\r\n\
             x-canvas-guest: 1\r\nx-canvas-board-id: {board}\r\nx-canvas-role: view\r\n\
             x-canvas-share-exp: 4102444800\r\nx-canvas-share-jti: jti_guest_ok\r\n\r\n"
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
}
