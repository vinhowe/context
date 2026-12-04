use crate::build_guest_router;
use crate::store;
use crate::test_support::{call_json, make_test_state, spawn_owner};
use axum::http::StatusCode;
use canvas_schema::BoardId;
use std::net::SocketAddr;
use std::sync::Arc;

async fn assert_owner_canv1_and_etag(client: &reqwest::Client, owner_addr: SocketAddr) -> String {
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
