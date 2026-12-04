use crate::hub::BoardHub;
use crate::store::BoardStore;
use crate::test_support::make_test_state;
use crate::{AppEnv, build_guest_router, mcp, resolve_prefs_user, share, ws};
use axum::http::{HeaderMap, StatusCode};
use canvas_math::{Oklch, Rect};
use canvas_schema::{AgentTurnId, BoardId, Command, Node, NodeId, NodeKind, ToolPreferences};
use std::collections::BTreeMap;
use std::sync::Arc;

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
            style: canvas_schema::CardStyle::card(),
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

    let reloaded = store.load_board(&board_id);
    assert_eq!(reloaded.server_seq, 1);
    assert_eq!(reloaded.doc.nodes.len(), 1);

    let (tree_seq, tree) = hub.semantic_tree(&board_id).await;
    assert_eq!(tree_seq, 1);
    assert_eq!(tree.reading_order.len(), 1);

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

    assert!(share::verify_token(&token, &verifying_key, 1_700_604_800).is_err());
    assert!(share::verify_token(&token, &other_key, 1_700_000_100).is_err());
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
        ws::validate_guest_headers(&base_headers(), "home", Some(secret), now, |_| false).unwrap();
    assert!(policy.is_guest);
    assert!(!policy.can_write);
    assert_eq!(policy.nickname.as_deref(), Some("Ada Lovelace"));

    assert_eq!(
        ws::validate_guest_headers(&base_headers(), "other-board", Some(secret), now, |_| {
            false
        })
        .unwrap_err(),
        StatusCode::FORBIDDEN
    );
    let mut bad_sec = base_headers();
    bad_sec.insert("x-canvas-origin-secret", "wrong-secret".parse().unwrap());
    assert_eq!(
        ws::validate_guest_headers(&bad_sec, "home", Some(secret), now, |_| false).unwrap_err(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        ws::validate_guest_headers(&base_headers(), "home", Some(secret), 1_700_604_800, |_| {
            false
        })
        .unwrap_err(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        ws::validate_guest_headers(&base_headers(), "home", Some(secret), now, |j| j
            == "jti_123")
        .unwrap_err(),
        StatusCode::FORBIDDEN
    );
    let mut bad_role = base_headers();
    bad_role.insert("x-canvas-role", "admin".parse().unwrap());
    assert_eq!(
        ws::validate_guest_headers(&bad_role, "home", Some(secret), now, |_| false).unwrap_err(),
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
async fn guest_router_only_exposes_ws_board_route() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let state = make_test_state(false);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server_task = tokio::spawn(async move {
        let _ = axum::serve(listener, build_guest_router(state)).await;
    });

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
            let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
            let req =
                format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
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
