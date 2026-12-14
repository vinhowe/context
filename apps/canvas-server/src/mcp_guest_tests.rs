use crate::mcp_guest::{sanitize_guest_command_for_board, sanitize_guest_patch_for_board};
use crate::share_kv::{hash_share_token, mint_opaque_v2_token};
use crate::test_support::{
    GuestHeadersBuilder, TestApp, TestStateBuilder, raw_http, sample_media_node,
};
use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use canvas_math::Rect;
use canvas_schema::{AgentTurnId, AtomicPatch, BoardId, Command, Node, NodeId, NodeKind, NodeOp};
use serde_json::json;
use std::sync::Arc;

fn guest_mcp_headers(board_id: &str, role: &str, jti: &str) -> HeaderMap {
    GuestHeadersBuilder::new(board_id)
        .mcp()
        .role(role)
        .jti(jti)
        .nickname("Alex")
        .build()
}

fn widget_node(
    id: &str,
    z: &str,
    bundle_id: &str,
    title: Option<&str>,
    html: Option<&str>,
) -> Node {
    Node::new(
        NodeId(id.to_owned()),
        Rect::new(0.0, 0.0, 200.0, 120.0),
        z,
        NodeKind::Widget {
            bundle_id: bundle_id.to_owned(),
            state_json: "{}".to_owned(),
            title: title.map(str::to_owned),
            html: html.map(str::to_owned),
            snapshot_data_url: None,
            summary: None,
            error_message: None,
        },
    )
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
    let app = TestApp::new(TestStateBuilder::new().build_bootstrapped().await);
    let view_h = guest_mcp_headers("home", "view", "jti_view_1");
    let edit_h = guest_mcp_headers("home", "edit", "jti_edit_1");

    let (st, list_view) = app
        .call_mcp_guest(view_h.clone(), "tools/list", json!({}))
        .await;
    assert_eq!(st, StatusCode::OK);
    let view_names: Vec<&str> = list_view["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(view_names.contains(&"canvas_get_semantic_tree"));
    assert!(
        !view_names.contains(&"canvas_create_widget")
            && !view_names.contains(&"canvas_list_boards")
    );

    let (_, list_edit) = app
        .call_mcp_guest(edit_h.clone(), "tools/list", json!({}))
        .await;
    let edit_names: Vec<&str> = list_edit["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(edit_names.contains(&"canvas_create_widget"));
    for blocked in [
        "canvas_list_boards",
        "canvas_create_board",
        "canvas_upsert_live_frame",
    ] {
        assert!(!edit_names.contains(&blocked));
    }

    for (hdrs, params) in [
        (
            view_h,
            json!({ "name": "canvas_create_widget", "arguments": { "bundle_id": "ai.demo", "html": "<div>x</div>" } }),
        ),
        (
            edit_h.clone(),
            json!({ "name": "canvas_get_semantic_tree", "arguments": { "board_id": "other-board" } }),
        ),
        (
            edit_h.clone(),
            json!({ "name": "canvas_create_widget", "arguments": { "bundle_id": "app.frame", "html": "<div>nope</div>" } }),
        ),
    ] {
        let (_, res) = app.call_mcp_guest(hdrs, "tools/call", params).await;
        assert_eq!(res["result"]["isError"], json!(true));
    }

    let (_, created) = app
        .call_mcp_guest(
            edit_h,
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
    let room = app.state.hub.room(&BoardId("home".to_owned())).await;
    let guard = room.state.lock().await;
    assert!(
        guard
            .doc
            .nodes
            .get(&NodeId(node_id))
            .unwrap()
            .is_untrusted_widget()
    );
}

#[test]
fn sanitize_guest_patch_stamps_untrusted_and_rejects_app_frame() {
    let mut ok_patch = AtomicPatch::new(
        vec![NodeOp::Upsert(widget_node(
            "w-g1",
            "a0",
            "ai.calc",
            None,
            Some("<div>hi</div>"),
        ))],
        Vec::new(),
        None,
    );
    assert!(sanitize_guest_patch_for_board(&mut ok_patch, |_| true).is_ok());
    let NodeOp::Upsert(ref node) = ok_patch.ops[0] else {
        panic!("expected upsert");
    };
    assert!(node.is_untrusted_widget());

    let mut bad_patch = AtomicPatch::new(
        vec![NodeOp::Upsert(widget_node(
            "w-g2",
            "a1",
            "app.frame",
            None,
            None,
        ))],
        Vec::new(),
        None,
    );
    assert!(sanitize_guest_patch_for_board(&mut bad_patch, |_| true).is_err());
}

#[tokio::test]
async fn guest_router_rejects_unauthenticated_post_mcp_with_401() {
    let app = TestApp::guest(TestStateBuilder::new().build_bootstrapped().await).await;
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#;
    let req = format!(
        "POST /mcp HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let resp = raw_http(app.guest_addr.unwrap(), &req).await;
    assert!(resp.starts_with("HTTP/1.1 401"), "got: {resp}");
}

#[tokio::test]
async fn share_api_mint_list_and_revoke_supports_opaque_pq_and_mcp_scope() {
    let state = TestStateBuilder::new().allow_local_shares(true).build();
    let mut revoke_rx = state.hub.subscribe_revocations();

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
    assert!(listed.configured && listed.links.len() == 1);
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
    assert!(revoked.ok && revoked.revoked_count == 1);
    assert!(state.store.is_share_revoked(&created.jti));
    assert_eq!(
        revoke_rx.try_recv().unwrap(),
        crate::hub::RevokeEvent::Jti(created.jti)
    );
}

#[test]
fn sanitize_guest_patch_clears_inverse_turn_and_blocks_unattached_media() {
    let mut patch = AtomicPatch::new(
        Vec::new(),
        vec![NodeOp::Upsert(widget_node(
            "w-inv",
            "a0",
            "app.frame",
            None,
            None,
        ))],
        Some(AgentTurnId("guest:jti:evil".to_owned())),
    );
    assert!(sanitize_guest_patch_for_board(&mut patch, |_| false).is_ok());
    assert!(patch.inverse.is_empty() && patch.agent_turn.is_none());

    let foreign_sha = "a".repeat(64);
    let media_node = sample_media_node("m-probe", &foreign_sha, false);
    let mut probe_patch =
        AtomicPatch::new(vec![NodeOp::Upsert(media_node.clone())], Vec::new(), None);
    assert!(sanitize_guest_patch_for_board(&mut probe_patch, |_| false).is_err());
    assert!(sanitize_guest_patch_for_board(&mut probe_patch, |s| s == foreign_sha).is_ok());

    let mut cmd =
        Command::create(media_node).with_agent_turn(Some(AgentTurnId("owner-turn".to_owned())));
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
    let app = TestApp::new(TestStateBuilder::new().build_bootstrapped().await);
    let owner_node = widget_node(
        "w-owner",
        "a0",
        "ai.timer",
        Some("Owner"),
        Some("<div>owner</div>"),
    );
    app.state
        .hub
        .dispatch_agent_command(&BoardId("home".to_owned()), &Command::create(owner_node))
        .await
        .unwrap();

    let (status, resp) = app
        .call_mcp_guest(
            guest_mcp_headers("home", "edit", "jti_update_test"),
            "tools/call",
            json!({
                "name": "canvas_update_widget",
                "arguments": { "node_id": "w-owner", "state_json": "{\"injected\":true}" }
            }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(resp["error"].is_null());
    let room = app.state.hub.room(&BoardId("home".to_owned())).await;
    let guard = room.state.lock().await;
    assert!(
        guard
            .doc
            .nodes
            .get(&NodeId("w-owner".to_owned()))
            .unwrap()
            .is_untrusted_widget()
    );
}

#[tokio::test]
async fn guest_mcp_enforces_view_only_vs_edit_comment_permissions() {
    let app = TestApp::new(TestStateBuilder::new().build_bootstrapped().await);

    // View-only guest can read comments via canvas_list_comments.
    let (status, list_resp) = app
        .call_mcp_guest(
            guest_mcp_headers("home", "view", "jti_comment_view"),
            "tools/call",
            json!({
                "name": "canvas_list_comments",
                "arguments": {}
            }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(list_resp["error"].is_null());
    assert_eq!(
        list_resp["result"]["structuredContent"]["open_count"],
        json!(0)
    );

    // View-only guest cannot add, reply to, or resolve comments.
    for tool in [
        "canvas_add_comment",
        "canvas_reply_comment",
        "canvas_resolve_comment",
    ] {
        let (_, denied) = app
            .call_mcp_guest(
                guest_mcp_headers("home", "view", "jti_comment_view"),
                "tools/call",
                json!({
                    "name": tool,
                    "arguments": { "body": "blocked", "node_id": "comment-1" }
                }),
            )
            .await;
        assert!(
            !denied["error"].is_null() || denied["result"]["isError"] == json!(true),
            "expected view-only guest to be blocked from {tool}, got: {denied}"
        );
    }

    // Edit guest can create, reply to, and resolve a comment on its pinned board.
    let (status, added) = app
        .call_mcp_guest(
            guest_mcp_headers("home", "edit", "jti_comment_edit"),
            "tools/call",
            json!({
                "name": "canvas_add_comment",
                "arguments": { "x": 120.0, "y": 140.0, "body": "Guest feedback" }
            }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(added["error"].is_null());
    let comment_id = added["result"]["structuredContent"]["node_id"]
        .as_str()
        .expect("guest comment node_id")
        .to_owned();

    let (status, replied) = app
        .call_mcp_guest(
            guest_mcp_headers("home", "edit", "jti_comment_edit"),
            "tools/call",
            json!({
                "name": "canvas_reply_comment",
                "arguments": { "node_id": comment_id, "body": "Guest follow-up" }
            }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(replied["error"].is_null());

    let (status, resolved) = app
        .call_mcp_guest(
            guest_mcp_headers("home", "edit", "jti_comment_edit"),
            "tools/call",
            json!({
                "name": "canvas_resolve_comment",
                "arguments": { "node_id": comment_id, "resolved": true }
            }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(resolved["error"].is_null());
    assert_eq!(
        resolved["result"]["structuredContent"]["resolved"],
        json!(true)
    );
}
