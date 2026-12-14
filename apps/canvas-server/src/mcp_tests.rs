use super::*;
use crate::api::{SearchQuery, search_handler};
use crate::test_support::{
    TempDirGuard, TestApp, TestStateBuilder, sample_card_node, seed_ink_stroke,
};
use axum::extract::Query;
use canvas_math::Rect;

pub(super) fn test_app() -> TestApp {
    TestApp::new(TestStateBuilder::new().origin_secret(None).build())
}

pub(super) async fn search_api_board_ids(state: &Arc<AppState>, q: &str) -> Vec<String> {
    let res = search_handler(
        Query(SearchQuery {
            q: q.to_owned(),
            limit: Some(10),
            include_archived: false,
            folder_id: None,
        }),
        State(Arc::clone(state)),
    )
    .await
    .unwrap()
    .0;
    res.results.into_iter().map(|h| h.board_id).collect()
}

#[tokio::test]
async fn mcp_handshake_negotiates_version_and_accepts_notifications_with_202() {
    let app = test_app();
    let init = app
        .call_mcp_owner_raw(
            "initialize",
            json!({ "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": { "name": "codex", "version": "1" } }),
        )
        .await;
    assert_eq!(init["protocolVersion"], json!("2025-03-26"));
    assert_eq!(init["serverInfo"]["name"], json!("context-canvas"));

    let notif = mcp_handler(
        HeaderMap::new(),
        State(Arc::clone(&app.state)),
        Json(JsonRpcRequest {
            id: None,
            method: "notifications/initialized".to_owned(),
            params: Value::Null,
        }),
    )
    .await;
    assert_eq!(notif.status(), StatusCode::ACCEPTED);
    let notif_body = axum::body::to_bytes(notif.into_body(), 1024).await.unwrap();
    assert!(notif_body.is_empty());

    let ping = app.call_mcp_owner_raw("ping", Value::Null).await;
    assert_eq!(ping, json!({}));
}

#[tokio::test]
async fn mcp_tools_list_includes_widget_and_ocr_tools() {
    let app = test_app();
    let result = app.call_mcp_owner_raw("tools/list", Value::Null).await;
    let tools = result["tools"].as_array().unwrap();
    let tool_names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
    for expected in [
        "canvas_create_board",
        "canvas_create_widget",
        "canvas_update_widget",
        "canvas_get_widget_snapshot",
        "canvas_write_ink_ocr",
        "canvas_render_viewport",
    ] {
        assert!(tool_names.contains(&expected));
    }
    for tool in tools {
        let ann = tool.get("annotations").expect("tool annotations");
        assert!(ann["readOnlyHint"].is_boolean());
        assert!(ann["destructiveHint"].is_boolean());
        assert!(ann["idempotentHint"].is_boolean());
        assert_eq!(ann["openWorldHint"], json!(false));
    }
    let list_tool = tools
        .iter()
        .find(|t| t["name"] == json!("canvas_list_boards"))
        .unwrap();
    assert_eq!(list_tool["annotations"]["readOnlyHint"], json!(true));
}

#[tokio::test]
async fn mcp_create_board_supports_explicit_and_generated_ids() {
    let app = test_app();
    let created = app
        .call_mcp_owner(
            "canvas_create_board",
            json!({ "id": "demo-3d-board", "title": "3D Demos", "tags": ["3d", "webgl2"] }),
        )
        .await;
    assert!(created.get("isError").is_none());
    assert_eq!(
        created["structuredContent"]["board"]["id"],
        json!("demo-3d-board")
    );
    assert_eq!(
        created["structuredContent"]["board"]["title"],
        json!("3D Demos")
    );

    for args in [
        json!({ "id": "demo-3d-board", "title": "Duplicate" }),
        json!({ "id": "../bad/id" }),
    ] {
        assert_eq!(
            app.call_mcp_owner("canvas_create_board", args).await["isError"],
            json!(true)
        );
    }

    let generated = app.call_mcp_owner("canvas_create_board", json!({})).await;
    assert!(generated.get("isError").is_none());
    assert!(
        generated["structuredContent"]["board"]["id"]
            .as_str()
            .unwrap()
            .starts_with("brd_")
    );
    assert_eq!(
        generated["structuredContent"]["board"]["title"],
        json!("Untitled Board")
    );
}

#[tokio::test]
async fn mcp_existing_node_tools_fail_closed_without_phantom_board_creation() {
    let app = test_app();
    let missing_id = "missing-board-xyz";
    let missing_board = BoardId(missing_id.to_owned());
    assert!(!app.state.store.board_exists(&missing_board));

    let cases = [
        (
            "canvas_get_semantic_tree",
            json!({ "board_id": missing_id }),
        ),
        (
            "canvas_dispatch_command",
            json!({
                "board_id": missing_id,
                "command": { "cmd": "delete_nodes", "ids": ["missing-node"], "agent_turn": null }
            }),
        ),
        (
            "canvas_create_widget",
            json!({ "board_id": missing_id, "bundle_id": "ai.phantom" }),
        ),
        (
            "canvas_edit_card_text",
            json!({ "board_id": missing_id, "node_id": "card-missing", "insert_text": "Phantom edit" }),
        ),
        (
            "canvas_undo_agent_turn",
            json!({ "board_id": missing_id, "agent_turn": "turn-missing" }),
        ),
        (
            "canvas_update_widget",
            json!({ "board_id": missing_id, "node_id": "w-missing", "title": "Phantom" }),
        ),
        (
            "canvas_get_widget_snapshot",
            json!({ "board_id": missing_id }),
        ),
        (
            "canvas_write_ink_ocr",
            json!({ "board_id": missing_id, "node_id": "ink-missing", "ocr_text": "Phantom OCR" }),
        ),
        (
            "canvas_render_viewport",
            json!({ "board_id": missing_id, "width": 320, "height": 200 }),
        ),
    ];

    for (tool, args) in cases {
        let res = app.call_mcp_owner(tool, args).await;
        assert_eq!(res["isError"], json!(true), "expected error for {tool}");
        assert_eq!(
            res["content"][0]["text"],
            json!("board not found"),
            "expected board not found for {tool}"
        );
    }

    assert!(!app.state.store.board_exists(&missing_board));
    assert!(
        app.state
            .store
            .list_persisted_boards(&BoardListFilter::default())
            .is_empty()
    );
    assert!(
        search_api_board_ids(&app.state, "missing-board-xyz")
            .await
            .is_empty()
    );
}

#[tokio::test]
async fn mcp_render_viewport_returns_valid_png_with_cards_and_ink() {
    use base64::Engine as _;
    let app = test_app();
    let _ = app
        .state
        .hub
        .bootstrap_default_board(&BoardId("home".to_owned()))
        .await;
    seed_ink_stroke(&app.state, "home", "ink-render-1").await;
    let card = sample_card_node(
        "card-render-1",
        "card:render1",
        Rect::new(40.0, 40.0, 280.0, 140.0),
        "a0",
    );
    app.state
        .hub
        .dispatch_agent_command(&BoardId("home".to_owned()), &Command::create(card))
        .await
        .unwrap();
    let _ = app
        .call_mcp_owner(
            "canvas_edit_card_text",
            json!({
                "board_id": "home",
                "node_id": "card-render-1",
                "utf16_start": 0,
                "utf16_delete_len": 0,
                "insert_text": "# Slice 6B\nHeadless GPU-parity PNG"
            }),
        )
        .await;

    let res = app
        .call_mcp_owner(
            "canvas_render_viewport",
            json!({ "board_id": "home", "width": 640, "height": 400, "is_dark": false }),
        )
        .await;
    assert_eq!(res["content"][0]["type"], json!("image"));
    assert_eq!(res["content"][0]["mimeType"], json!("image/png"));
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(res["content"][0]["data"].as_str().unwrap())
        .unwrap();
    assert!(bytes.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]));
    assert_eq!(
        u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]),
        640
    );
    assert_eq!(
        u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]),
        400
    );
    assert_eq!(res["structuredContent"]["node_count"], json!(2));
    assert!(res["structuredContent"]["draw_ops"].as_u64().unwrap() >= 2);
}

#[tokio::test]
async fn mcp_comment_tools_create_reply_resolve_list_and_index_fts() {
    let app = test_app();
    let card = sample_card_node(
        "card-c1",
        "text-c1",
        Rect::new(100.0, 200.0, 240.0, 140.0),
        "a0",
    );
    app.state
        .hub
        .dispatch_agent_command(&BoardId("home".to_owned()), &Command::create(card))
        .await
        .unwrap();

    let added = app
        .call_mcp_owner(
            "canvas_add_comment",
            json!({
                "board_id": "home",
                "target_node_id": "card-c1",
                "body": "Review concentric corner radius for xylophone card",
                "author": "Reviewer"
            }),
        )
        .await;
    assert!(added.get("isError").is_none());
    let comment_id = added["structuredContent"]["node_id"]
        .as_str()
        .unwrap()
        .to_owned();

    let replied = app
        .call_mcp_owner(
            "canvas_reply_comment",
            json!({
                "board_id": "home",
                "node_id": comment_id,
                "body": "Looks crisp after tightening padding"
            }),
        )
        .await;
    assert!(replied.get("isError").is_none());
    assert!(
        replied["structuredContent"]["message_id"]
            .as_str()
            .is_some()
    );

    let hits = search_api_board_ids(&app.state, "xylophone").await;
    assert_eq!(hits, vec!["home".to_owned()]);

    let open_list = app
        .call_mcp_owner(
            "canvas_list_comments",
            json!({ "board_id": "home", "status": "open" }),
        )
        .await;
    assert_eq!(open_list["structuredContent"]["open_count"], json!(1));
    assert_eq!(open_list["structuredContent"]["resolved_count"], json!(0));
    assert_eq!(
        open_list["structuredContent"]["comments"][0]["messages"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    let resolved = app
        .call_mcp_owner(
            "canvas_resolve_comment",
            json!({ "board_id": "home", "node_id": comment_id, "resolved": true }),
        )
        .await;
    assert!(resolved.get("isError").is_none());
    assert_eq!(resolved["structuredContent"]["resolved"], json!(true));

    let after = app
        .call_mcp_owner(
            "canvas_list_comments",
            json!({ "board_id": "home", "status": "resolved" }),
        )
        .await;
    assert_eq!(after["structuredContent"]["open_count"], json!(0));
    assert_eq!(after["structuredContent"]["resolved_count"], json!(1));
    assert_eq!(
        after["structuredContent"]["comments"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn mcp_writes_persist_across_server_restart_without_op_id_collision() {
    let dir = TempDirGuard::new("mcp-restart");

    let first_seq = {
        let app1 = TestApp::new(
            TestStateBuilder::new()
                .disk(&dir.0)
                .origin_secret(None)
                .build_bootstrapped()
                .await,
        );
        let added = app1
            .call_mcp_owner(
                "canvas_add_comment",
                json!({ "board_id": "home", "x": 100.0, "y": 100.0, "body": "Before restart" }),
            )
            .await;
        assert!(added.get("isError").is_none(), "first add failed: {added}");
        added["structuredContent"]["server_seq"].as_u64().unwrap()
    };

    // Simulate a server restart: fresh BoardHub against the same persisted SQLite DB.
    let second_seq = {
        let app2 = TestApp::new(
            TestStateBuilder::new()
                .disk(&dir.0)
                .origin_secret(None)
                .build_bootstrapped()
                .await,
        );
        let added2 = app2
            .call_mcp_owner(
                "canvas_add_comment",
                json!({ "board_id": "home", "x": 200.0, "y": 200.0, "body": "After restart" }),
            )
            .await;
        assert!(
            added2.get("isError").is_none(),
            "post-restart add failed: {added2}"
        );
        let seq2 = added2["structuredContent"]["server_seq"].as_u64().unwrap();
        assert!(
            seq2 > first_seq,
            "post-restart MCP write must advance server_seq ({seq2} <= {first_seq})"
        );
        let listed = app2
            .call_mcp_owner(
                "canvas_list_comments",
                json!({ "board_id": "home", "status": "open" }),
            )
            .await;
        assert_eq!(listed["structuredContent"]["open_count"], json!(2));
        seq2
    };

    // Reopen a third time to verify both pre- and post-restart writes persisted to SQLite.
    let app3 = TestApp::new(
        TestStateBuilder::new()
            .disk(&dir.0)
            .origin_secret(None)
            .build_bootstrapped()
            .await,
    );
    let listed = app3
        .call_mcp_owner(
            "canvas_list_comments",
            json!({ "board_id": "home", "status": "open" }),
        )
        .await;
    assert_eq!(listed["structuredContent"]["server_seq"], json!(second_seq));
    assert_eq!(listed["structuredContent"]["open_count"], json!(2));
}
