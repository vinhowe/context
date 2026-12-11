use crate::test_support::{GuestHeadersBuilder, TestApp, TestStateBuilder};
use axum::http::StatusCode;
use canvas_schema::BoardId;
use serde_json::json;

#[tokio::test]
async fn http_snapshot_serves_canv1_binary_etag_304_json_fallback_and_guest_isolation() {
    let app = TestApp::both(TestStateBuilder::new().build()).await;

    assert_eq!(
        app.post_json(
            "/api/boards",
            json!({ "id": "b-snap", "title": "Snapshot Board" })
        )
        .await
        .0,
        StatusCode::CREATED
    );

    let mut eng = canvas_engine::CanvasEngine::new(BoardId("b-snap".to_owned()));
    eng.sync_connected();
    let _ = eng.drain_sync_outbox();
    let _ = eng.create_card(canvas_math::Rect::new(20.0, 20.0, 240.0, 120.0), "Hello");
    for msg in eng.drain_sync_outbox() {
        if let canvas_schema::SyncClientMsg::PushPatch { op_id, patch } = msg {
            let _ = app
                .state
                .hub
                .push_patch(&BoardId("b-snap".to_owned()), op_id, patch)
                .await;
        }
    }

    // Owner CANV1 binary + ETag + 304 + JSON fallback.
    let snap_url = app.owner_url("/api/snapshot/b-snap");
    let res = app
        .client
        .get(&snap_url)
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
    assert!(matches!(
        canvas_sync::decode_snapshot_bin(&body).unwrap(),
        canvas_schema::SyncServerMsg::Snapshot { ref board_id, ref nodes, .. }
            if board_id.0 == "b-snap" && nodes.len() == 1
    ));

    let res_304 = app
        .client
        .get(&snap_url)
        .header("Accept", canvas_sync::SNAPSHOT_BIN_MIME)
        .header("If-None-Match", &etag)
        .send()
        .await
        .unwrap();
    assert_eq!(res_304.status(), StatusCode::NOT_MODIFIED);
    assert!(res_304.bytes().await.unwrap().is_empty());

    let res_json = app
        .client
        .get(&snap_url)
        .header("Accept", "application/json")
        .send()
        .await
        .unwrap();
    assert_eq!(res_json.status(), StatusCode::OK);
    let parsed: serde_json::Value =
        serde_json::from_slice(&res_json.bytes().await.unwrap()).unwrap();
    assert_eq!(
        (&parsed["type"], &parsed["board_id"]),
        (&json!("snapshot"), &json!("b-snap"))
    );

    // Guest isolation: unauthenticated rejected, pinned board OK, wrong board FORBIDDEN.
    let unauth = app
        .client
        .get(app.guest_url("/api/snapshot/b-snap"))
        .send()
        .await
        .unwrap();
    assert!(
        unauth.status() == StatusCode::UNAUTHORIZED || unauth.status() == StatusCode::FORBIDDEN
    );

    let guest_hdrs = GuestHeadersBuilder::new("b-snap").jti("jti-snap-1");
    let guest_ok = app
        .guest_get(
            "/api/snapshot/b-snap",
            guest_hdrs
                .clone()
                .set("accept", canvas_sync::SNAPSHOT_BIN_MIME)
                .build(),
        )
        .await;
    assert_eq!(guest_ok.status(), StatusCode::OK);
    assert!(guest_ok.bytes().await.unwrap().starts_with(b"CANV\x01"));

    let guest_wrong = app
        .guest_get("/api/snapshot/home", guest_hdrs.build())
        .await;
    assert_eq!(guest_wrong.status(), StatusCode::FORBIDDEN);
}
