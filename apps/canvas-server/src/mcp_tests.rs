use super::*;
use crate::api::{SearchQuery, search_handler};
use crate::hub::BoardHub;
use crate::store::BoardStore;
use crate::{ServerConfig, ShareConfig};
use axum::extract::Query;
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{InkPointDelta, InkStroke, Node, NodeId, NodeKind};
use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::path::PathBuf;

pub(super) fn test_state() -> Arc<AppState> {
    let store = Arc::new(BoardStore::open_in_memory().unwrap());
    let hub = BoardHub::new(Arc::clone(&store));
    Arc::new(AppState {
        config: ServerConfig {
            env: AppEnv::Dev,
            addr: SocketAddr::from(([127, 0, 0, 1], 0)),
            guest_addr: None,
            origin_secret: None,
            data_dir: PathBuf::from(".local/test-mcp"),
            agent_token: None,
            share: ShareConfig {
                share_origin: "https://share.example.test".to_owned(),
                active_kid: "k1".to_owned(),
                signing_key_b64: None,
                kv_account_id: None,
                kv_namespace_id: None,
                kv_api_token: None,
            },
            blob_gc_grace_ms: crate::blobs::DEFAULT_BLOB_GC_GRACE_MS,
        },
        default_board_id: BoardId("home".to_owned()),
        store,
        hub,
        http_client: reqwest::Client::new(),
        tailscale: crate::tailscale::TailscaleResolver::with_config(
            PathBuf::from("/nonexistent.sock"),
            None,
        ),
        blob_io_lock: Arc::new(tokio::sync::Mutex::new(())),
    })
}

pub(super) async fn call_tool(state: &Arc<AppState>, name: &str, arguments: Value) -> Value {
    let (_, Json(resp)) = mcp_handler(
        HeaderMap::new(),
        State(Arc::clone(state)),
        Json(JsonRpcRequest {
            id: Some(json!(1)),
            method: "tools/call".to_owned(),
            params: json!({ "name": name, "arguments": arguments }),
        }),
    )
    .await;
    resp.result.unwrap()
}

pub(super) async fn seed_ink_stroke(state: &Arc<AppState>, board_id: &str, node_id: &str) {
    state
        .hub
        .dispatch_agent_command(
            &BoardId(board_id.to_owned()),
            &Command::CreateNode {
                node: Node {
                    id: NodeId(node_id.to_owned()),
                    parent: None,
                    bounds: Rect::new(360.0, 20.0, 120.0, 40.0),
                    rotation_rad: 0.0,
                    z_order: format!("z-{node_id}"),
                    kind: NodeKind::Ink(InkStroke {
                        origin: Vec2::new(360.0, 20.0),
                        created_at_ms: 100,
                        color: Oklch::new(0.2, 0.0, 0.0, 1.0),
                        base_width: 3.0,
                        points: vec![InkPointDelta {
                            dx: 0.0,
                            dy: 0.0,
                            dt_ms: 0,
                            pressure: 0.6,
                            tilt_x: 0.0,
                            tilt_y: 0.0,
                        }],
                        ocr_text: None,
                        ocr_confidence: None,
                        ocr_lang: None,
                        ocr_updated_at_ms: None,
                    }),
                    extra: BTreeMap::new(),
                },
                agent_turn: None,
            },
        )
        .await
        .unwrap();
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
async fn mcp_tools_list_includes_widget_and_ocr_tools() {
    let state = test_state();
    let (_, Json(list_resp)) = mcp_handler(
        HeaderMap::new(),
        State(Arc::clone(&state)),
        Json(JsonRpcRequest {
            id: Some(json!(1)),
            method: "tools/list".to_owned(),
            params: Value::Null,
        }),
    )
    .await;
    let result = list_resp.result.unwrap();
    let tools = result["tools"].as_array().unwrap();
    let tool_names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
    assert!(tool_names.contains(&"canvas_create_board"));
    assert!(tool_names.contains(&"canvas_create_widget"));
    assert!(tool_names.contains(&"canvas_update_widget"));
    assert!(tool_names.contains(&"canvas_get_widget_snapshot"));
    assert!(tool_names.contains(&"canvas_write_ink_ocr"));
    assert!(tool_names.contains(&"canvas_render_viewport"));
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
    let state = test_state();
    let created = call_tool(
        &state,
        "canvas_create_board",
        json!({
            "id": "demo-3d-board",
            "title": "3D Demos",
            "tags": ["3d", "webgl2"]
        }),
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

    let dup = call_tool(
        &state,
        "canvas_create_board",
        json!({ "id": "demo-3d-board", "title": "Duplicate" }),
    )
    .await;
    assert_eq!(dup["isError"], json!(true));

    let bad = call_tool(&state, "canvas_create_board", json!({ "id": "../bad/id" })).await;
    assert_eq!(bad["isError"], json!(true));

    let generated = call_tool(&state, "canvas_create_board", json!({})).await;
    assert!(generated.get("isError").is_none());
    let gen_id = generated["structuredContent"]["board"]["id"]
        .as_str()
        .unwrap();
    assert!(gen_id.starts_with("brd_"));
    assert_eq!(
        generated["structuredContent"]["board"]["title"],
        json!("Untitled Board")
    );
}

#[tokio::test]
async fn mcp_existing_node_tools_fail_closed_without_phantom_board_creation() {
    let state = test_state();
    let missing_id = "missing-board-xyz";
    let missing_board = BoardId(missing_id.to_owned());
    assert!(!state.store.board_exists(&missing_board));

    let cases = [
        (
            "canvas_get_semantic_tree",
            json!({ "board_id": missing_id }),
        ),
        (
            "canvas_dispatch_command",
            json!({
                "board_id": missing_id,
                "command": {
                    "cmd": "delete_nodes",
                    "ids": ["missing-node"],
                    "agent_turn": null
                }
            }),
        ),
        (
            "canvas_create_widget",
            json!({
                "board_id": missing_id,
                "bundle_id": "ai.phantom"
            }),
        ),
        (
            "canvas_edit_card_text",
            json!({
                "board_id": missing_id,
                "node_id": "card-missing",
                "insert_text": "Phantom edit"
            }),
        ),
        (
            "canvas_undo_agent_turn",
            json!({
                "board_id": missing_id,
                "agent_turn": "turn-missing"
            }),
        ),
        (
            "canvas_update_widget",
            json!({
                "board_id": missing_id,
                "node_id": "w-missing",
                "title": "Phantom"
            }),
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
        let res = call_tool(&state, tool, args).await;
        assert_eq!(res["isError"], json!(true), "expected error for {tool}");
        assert_eq!(
            res["content"][0]["text"],
            json!("board not found"),
            "expected board not found for {tool}"
        );
    }

    assert!(!state.store.board_exists(&missing_board));
    assert!(
        state
            .store
            .list_persisted_boards(&BoardListFilter::default())
            .is_empty()
    );
    assert!(
        search_api_board_ids(&state, "missing-board-xyz")
            .await
            .is_empty()
    );
}

#[tokio::test]
async fn mcp_render_viewport_returns_valid_png_with_cards_and_ink() {
    use base64::Engine as _;
    let state = test_state();
    let _ = state
        .hub
        .bootstrap_default_board(&BoardId("home".to_owned()))
        .await;
    seed_ink_stroke(&state, "home", "ink-render-1").await;
    state
        .hub
        .dispatch_agent_command(
            &BoardId("home".to_owned()),
            &Command::CreateNode {
                node: Node {
                    id: NodeId("card-render-1".to_owned()),
                    parent: None,
                    bounds: Rect::new(40.0, 40.0, 280.0, 140.0),
                    rotation_rad: 0.0,
                    z_order: "a0".to_owned(),
                    kind: NodeKind::Card {
                        text_key: "card:render1".to_owned(),
                        fill: Oklch::new(0.99, 0.0, 0.0, 1.0),
                        style: canvas_schema::CardStyle::card(),
                    },
                    extra: BTreeMap::new(),
                },
                agent_turn: None,
            },
        )
        .await
        .unwrap();
    let _ = call_tool(
        &state,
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

    let res = call_tool(
        &state,
        "canvas_render_viewport",
        json!({
            "board_id": "home",
            "width": 640,
            "height": 400,
            "is_dark": false
        }),
    )
    .await;
    assert_eq!(res["content"][0]["type"], json!("image"));
    assert_eq!(res["content"][0]["mimeType"], json!("image/png"));
    let b64 = res["content"][0]["data"].as_str().unwrap();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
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
