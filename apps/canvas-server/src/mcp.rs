use crate::hub::{InkOcrWriteback, WidgetUpdateSpec};
use crate::share::{constant_time_eq, is_valid_board_id};
use crate::store::BoardListFilter;
use crate::{AppEnv, AppState};
use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use canvas_math::Rect;
use canvas_schema::{AgentTurnId, BoardId, Command, Node, NodeId, NodeKind};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;

#[derive(Debug, Deserialize)]
pub struct JsonRpcRequest {
    #[expect(dead_code, reason = "deserialized JSON-RPC wire field")]
    pub jsonrpc: Option<String>,
    pub id: Option<Value>,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Serialize)]
pub struct JsonRpcResponse {
    pub jsonrpc: &'static str,
    pub id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
}

#[derive(Debug, Serialize)]
pub struct JsonRpcError {
    pub code: i32,
    pub message: String,
}

/// Streamable HTTP MCP JSON-RPC 2.0 endpoint (`POST /mcp`) for AI peer reads & command writes.
pub async fn mcp_handler(
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
    Json(req): Json<JsonRpcRequest>,
) -> (StatusCode, Json<JsonRpcResponse>) {
    if !is_authorized(
        &headers,
        state.config.agent_token.as_deref(),
        state.config.env,
    ) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(err_response(req.id, -32001, "unauthorized")),
        );
    }

    let id = req.id.unwrap_or(Value::Null);
    let resp = match req.method.as_str() {
        "initialize" => ok_response(
            id,
            json!({
                "protocolVersion": "2024-11-05",
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "context-canvas", "version": "0.1.0" }
            }),
        ),
        "notifications/initialized" => ok_response(id, json!({})),
        "tools/list" => ok_response(id, json!({ "tools": tool_definitions() })),
        "tools/call" => handle_tool_call(id, &req.params, &state).await,
        other => err_response(Some(id), -32601, &format!("method not found: {other}")),
    };
    (StatusCode::OK, Json(resp))
}

pub(crate) fn is_authorized(headers: &HeaderMap, expected: Option<&str>, env: AppEnv) -> bool {
    let Some(token) = expected else {
        return env == AppEnv::Dev;
    };
    let Some(raw) = headers.get("authorization").and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let Some(provided) = raw.strip_prefix("Bearer ") else {
        return false;
    };
    constant_time_eq(provided.as_bytes(), token.as_bytes())
}

async fn handle_tool_call(id: Value, params: &Value, state: &Arc<AppState>) -> JsonRpcResponse {
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let args = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));

    if name == "canvas_render_viewport" {
        return render_viewport_response(id, &args, state).await;
    }

    match dispatch_json_tool(name, &args, state).await {
        Ok(payload) => ok_response(
            id,
            json!({
                "content": [{
                    "type": "text",
                    "text": serde_json::to_string_pretty(&payload).unwrap_or_default()
                }],
                "structuredContent": payload
            }),
        ),
        Err(message) => ok_response(
            id,
            json!({
                "isError": true,
                "content": [{ "type": "text", "text": message }]
            }),
        ),
    }
}

async fn dispatch_json_tool(
    name: &str,
    args: &Value,
    state: &Arc<AppState>,
) -> Result<Value, String> {
    match name {
        "canvas_list_boards" => {
            let boards = state.hub.list_boards(&BoardListFilter::default()).await;
            Ok(json!({ "boards": boards }))
        }
        "canvas_get_semantic_tree" => call_semantic_tree(args, state).await,
        "canvas_dispatch_command" => call_dispatch_command(args, state).await,
        "canvas_edit_card_text" => call_edit_card_text(args, state).await,
        "canvas_undo_agent_turn" => call_undo_agent_turn(args, state).await,
        "canvas_create_widget" => call_create_widget(args, state).await,
        "canvas_update_widget" => call_update_widget(args, state).await,
        "canvas_get_widget_snapshot" => call_get_widget_snapshot(args, state).await,
        "canvas_write_ink_ocr" => call_write_ink_ocr(args, state).await,
        other => crate::mcp_collab::dispatch_collab_tool(other, args, state).await,
    }
}

async fn resolve_mcp_board_id(args: &Value, state: &AppState) -> Result<BoardId, String> {
    let raw = args
        .get("board_id")
        .and_then(Value::as_str)
        .unwrap_or(state.default_board_id.0.as_str());
    if !is_valid_board_id(raw) {
        return Err("invalid board_id".to_owned());
    }
    let board_id = BoardId(raw.to_owned());
    if state.hub.is_deleted(&board_id).await {
        return Err("board deleted".to_owned());
    }
    Ok(board_id)
}

pub(crate) async fn resolve_existing_mcp_board_id(
    args: &Value,
    state: &AppState,
) -> Result<BoardId, String> {
    let board_id = resolve_mcp_board_id(args, state).await?;
    if !state.store.board_exists(&board_id) {
        return Err("board not found".to_owned());
    }
    Ok(board_id)
}

async fn call_semantic_tree(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let board_id = resolve_existing_mcp_board_id(args, state).await?;
    let (server_seq, tree) = state.hub.semantic_tree(&board_id).await;
    Ok(json!({
        "board_id": board_id.0,
        "server_seq": server_seq,
        "node_count": tree.reading_order.len(),
        "semantic_tree": tree
    }))
}

async fn render_viewport_response(
    id: Value,
    args: &Value,
    state: &Arc<AppState>,
) -> JsonRpcResponse {
    match call_render_viewport(args, state).await {
        Ok(rendered) => {
            let meta_val = serde_json::to_value(&rendered.meta).unwrap_or_else(|_| json!({}));
            ok_response(
                id,
                json!({
                    "content": [
                        {
                            "type": "image",
                            "data": rendered.png_base64,
                            "mimeType": "image/png"
                        },
                        {
                            "type": "text",
                            "text": serde_json::to_string_pretty(&meta_val).unwrap_or_default()
                        }
                    ],
                    "structuredContent": meta_val
                }),
            )
        }
        Err(message) => ok_response(
            id,
            json!({
                "isError": true,
                "content": [{ "type": "text", "text": message }]
            }),
        ),
    }
}

async fn call_render_viewport(
    args: &Value,
    state: &Arc<AppState>,
) -> Result<crate::render::RenderedViewport, String> {
    let board_id = resolve_existing_mcp_board_id(args, state).await?;
    let defaults = crate::render::ViewportRenderRequest::default();
    let width = args
        .get("width")
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok())
        .unwrap_or(defaults.width);
    let height = args
        .get("height")
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok())
        .unwrap_or(defaults.height);
    let req = crate::render::ViewportRenderRequest {
        width,
        height,
        camera_x: args.get("camera_x").and_then(Value::as_f64),
        camera_y: args.get("camera_y").and_then(Value::as_f64),
        zoom: args.get("zoom").and_then(Value::as_f64),
        is_dark: args
            .get("is_dark")
            .and_then(Value::as_bool)
            .unwrap_or(defaults.is_dark),
        show_grid: args
            .get("show_grid")
            .and_then(Value::as_bool)
            .unwrap_or(defaults.show_grid),
    };
    crate::render::render_board_viewport(state, &board_id, req).await
}

async fn call_dispatch_command(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let board_id = resolve_existing_mcp_board_id(args, state).await?;
    let cmd_val = args
        .get("command")
        .ok_or_else(|| "missing `command` argument".to_owned())?;
    let cmd: Command =
        serde_json::from_value(cmd_val.clone()).map_err(|e| format!("invalid command: {e}"))?;
    let (server_seq, ops_applied) = state.hub.dispatch_agent_command(&board_id, &cmd).await?;
    Ok(json!({
        "board_id": board_id.0,
        "server_seq": server_seq,
        "ops_applied": ops_applied
    }))
}

async fn call_edit_card_text(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let board_id = resolve_existing_mcp_board_id(args, state).await?;
    let node_id = args
        .get("node_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "missing `node_id` argument".to_owned())?;
    let utf16_start =
        usize::try_from(args.get("utf16_start").and_then(Value::as_u64).unwrap_or(0)).unwrap_or(0);
    let utf16_delete_len = usize::try_from(
        args.get("utf16_delete_len")
            .and_then(Value::as_u64)
            .unwrap_or(0),
    )
    .unwrap_or(0);
    let insert_text = args
        .get("insert_text")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let agent_turn = args
        .get("agent_turn")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|s| AgentTurnId(s.to_owned()));
    let text = state
        .hub
        .edit_agent_card_text(
            &board_id,
            node_id,
            &canvas_sync::Utf16Splice {
                utf16_start,
                utf16_delete_len,
                insert_text,
            },
            agent_turn,
        )
        .await?;
    Ok(json!({
        "board_id": board_id.0,
        "node_id": node_id,
        "text": text
    }))
}

async fn call_undo_agent_turn(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let board_id = resolve_existing_mcp_board_id(args, state).await?;
    let turn = args
        .get("agent_turn")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "missing `agent_turn` argument".to_owned())?;
    let server_seq = state
        .hub
        .undo_agent_turn(&board_id, &AgentTurnId(turn.to_owned()))
        .await?;
    Ok(json!({
        "board_id": board_id.0,
        "agent_turn": turn,
        "server_seq": server_seq
    }))
}

async fn call_create_widget(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let board_id = resolve_existing_mcp_board_id(args, state).await?;
    let bundle_id = args
        .get("bundle_id")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "missing `bundle_id` argument".to_owned())?
        .to_owned();
    let node_id = args
        .get("node_id")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map_or_else(
            || state.hub.next_agent_node_id("widget"),
            |s| NodeId(s.to_owned()),
        );
    let bounds = parse_widget_bounds(args)?;
    let state_json = parse_optional_state_json(args)?.unwrap_or_else(|| "{}".to_owned());
    let agent_turn = parse_agent_turn(args);
    let node = Node {
        id: node_id.clone(),
        parent: None,
        bounds,
        rotation_rad: 0.0,
        z_order: format!("z{}", node_id.0),
        kind: NodeKind::Widget {
            bundle_id,
            state_json,
            title: opt_str(args, "title"),
            html: opt_str(args, "html"),
            snapshot_data_url: None,
            summary: opt_str(args, "summary"),
            error_message: None,
        },
        extra: BTreeMap::new(),
    };
    let (server_seq, _) = state
        .hub
        .dispatch_agent_command(&board_id, &Command::CreateNode { node, agent_turn })
        .await?;
    Ok(json!({
        "board_id": board_id.0,
        "node_id": node_id.0,
        "server_seq": server_seq
    }))
}

async fn call_update_widget(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let board_id = resolve_existing_mcp_board_id(args, state).await?;
    let node_id = args
        .get("node_id")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "missing `node_id` argument".to_owned())?
        .to_owned();
    let spec = WidgetUpdateSpec {
        node_id: node_id.clone(),
        title: opt_str(args, "title"),
        html: opt_str(args, "html"),
        state_json: parse_optional_state_json(args)?,
        summary: opt_str(args, "summary"),
        snapshot_data_url: opt_str(args, "snapshot_data_url"),
        error_message: opt_str(args, "error_message"),
        agent_turn: parse_agent_turn(args),
    };
    let server_seq = state.hub.update_agent_widget(&board_id, &spec).await?;
    Ok(json!({
        "board_id": board_id.0,
        "node_id": node_id,
        "server_seq": server_seq
    }))
}

async fn call_get_widget_snapshot(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let board_id = resolve_existing_mcp_board_id(args, state).await?;
    let target_id = args
        .get("node_id")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(|s| NodeId(s.to_owned()));
    let (seq, tree) = state.hub.semantic_tree(&board_id).await;
    let (snap_seq, widgets) = state
        .hub
        .widget_snapshots(&board_id, target_id.as_ref())
        .await;
    Ok(json!({
        "board_id": board_id.0,
        "server_seq": snap_seq.max(seq),
        "semantic_tree": tree,
        "widgets": widgets
    }))
}

async fn call_write_ink_ocr(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let board_id = resolve_existing_mcp_board_id(args, state).await?;
    let agent_turn = parse_agent_turn(args);
    let updates: Vec<InkOcrWriteback> = if let Some(arr) = args.get("updates") {
        serde_json::from_value(arr.clone()).map_err(|e| format!("invalid `updates`: {e}"))?
    } else {
        let single: InkOcrWriteback = serde_json::from_value(args.clone())
            .map_err(|e| format!("invalid OCR payload: {e}"))?;
        vec![single]
    };
    let (server_seq, updated_count) = state
        .hub
        .write_ink_ocr(&board_id, &updates, agent_turn)
        .await?;
    Ok(json!({
        "board_id": board_id.0,
        "server_seq": server_seq,
        "updated_count": updated_count
    }))
}

pub(crate) fn parse_agent_turn(args: &Value) -> Option<AgentTurnId> {
    args.get("agent_turn")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|s| AgentTurnId(s.to_owned()))
}

pub(crate) fn opt_str(args: &Value, key: &str) -> Option<String> {
    args.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn parse_optional_state_json(args: &Value) -> Result<Option<String>, String> {
    let Some(val) = args.get("state_json") else {
        return Ok(None);
    };
    match val {
        Value::String(s) => {
            if serde_json::from_str::<Value>(s).is_err() {
                return Err("`state_json` string must be valid JSON".to_owned());
            }
            Ok(Some(s.clone()))
        }
        other => Ok(Some(other.to_string())),
    }
}

fn parse_widget_bounds(args: &Value) -> Result<Rect, String> {
    if let Some(b) = args.get("bounds") {
        return serde_json::from_value::<Rect>(b.clone())
            .map_err(|e| format!("invalid `bounds`: {e}"));
    }
    let x = args.get("x").and_then(Value::as_f64).unwrap_or(100.0);
    let y = args.get("y").and_then(Value::as_f64).unwrap_or(100.0);
    let width = args.get("width").and_then(Value::as_f64).unwrap_or(320.0);
    let height = args.get("height").and_then(Value::as_f64).unwrap_or(220.0);
    Ok(Rect::new(x, y, width, height))
}

fn tool_definitions() -> Value {
    let mut defs = core_tool_definitions();
    defs.extend(widget_ocr_tool_definitions());
    defs.extend(crate::mcp_collab::collab_tool_definitions());
    Value::Array(defs)
}

fn core_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "canvas_list_boards",
            "description": "List available infinite canvas boards with their server sequence and node counts.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "canvas_get_semantic_tree",
            "description": "Read the canonical Semantic Tree of a canvas board in spatial reading order.",
            "inputSchema": {
                "type": "object",
                "properties": { "board_id": { "type": "string", "default": "home" } }
            }
        }),
        json!({
            "name": "canvas_dispatch_command",
            "description": "Apply a typed canvas Command through the authoritative sync engine and broadcast live to all connected Web and iPad peers.",
            "inputSchema": {
                "type": "object",
                "required": ["command"],
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "command": { "type": "object" }
                }
            }
        }),
        json!({
            "name": "canvas_edit_card_text",
            "description": "Collaboratively splice Markdown or LaTeX text inside a card via the board's Loro text CRDT, merging live with active human editors.",
            "inputSchema": {
                "type": "object",
                "required": ["node_id", "insert_text"],
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "node_id": { "type": "string" },
                    "utf16_start": { "type": "integer", "default": 0 },
                    "utf16_delete_len": { "type": "integer", "default": 0 },
                    "insert_text": { "type": "string" },
                    "agent_turn": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "canvas_undo_agent_turn",
            "description": "Atomically undo every mutation committed under a given agent_turn ID.",
            "inputSchema": {
                "type": "object",
                "required": ["agent_turn"],
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "agent_turn": { "type": "string" }
                }
            }
        }),
    ]
}

fn widget_ocr_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "canvas_create_widget",
            "description": "Create a sandboxed AI HTML/JS widget node on the canvas board with explicit bounds and initial JSON state.",
            "inputSchema": {
                "type": "object",
                "required": ["bundle_id"],
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "node_id": { "type": "string" },
                    "bundle_id": { "type": "string" },
                    "title": { "type": "string" },
                    "html": { "type": "string" },
                    "state_json": { "type": ["string", "object"] },
                    "summary": { "type": "string" },
                    "bounds": { "type": "object" },
                    "agent_turn": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "canvas_update_widget",
            "description": "Update an existing AI widget's title, HTML, JSON state, summary, cached snapshot data URL, or error message.",
            "inputSchema": {
                "type": "object",
                "required": ["node_id"],
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "node_id": { "type": "string" },
                    "title": { "type": "string" },
                    "html": { "type": "string" },
                    "state_json": { "type": ["string", "object"] },
                    "summary": { "type": "string" },
                    "snapshot_data_url": { "type": "string" },
                    "error_message": { "type": "string" },
                    "agent_turn": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "canvas_get_widget_snapshot",
            "description": "Read the board's canonical SemanticTree along with cached widget snapshot(s), state, and error status (pure Rust, no browser).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "node_id": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "canvas_write_ink_ocr",
            "description": "Write recognized handwriting OCR text and metadata back onto one or more ink stroke nodes.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "node_id": { "type": "string" },
                    "ocr_text": { "type": "string" },
                    "ocr_confidence": { "type": "number" },
                    "ocr_lang": { "type": "string" },
                    "ocr_updated_at_ms": { "type": "integer" },
                    "updates": { "type": "array" },
                    "agent_turn": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "canvas_render_viewport",
            "description": "Render the board viewport headlessly in pure Rust (cards, Slug vector typography/math, ink, connectors, sections) and return a base64 PNG image + viewport metadata for visual AI inspection without Chromium.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "width": { "type": "integer", "default": 1280, "minimum": 64, "maximum": 1920 },
                    "height": { "type": "integer", "default": 800, "minimum": 64, "maximum": 1440 },
                    "camera_x": { "type": "number" },
                    "camera_y": { "type": "number" },
                    "zoom": { "type": "number" },
                    "is_dark": { "type": "boolean", "default": false },
                    "show_grid": { "type": "boolean", "default": true }
                }
            }
        }),
    ]
}

fn ok_response(id: Value, result: Value) -> JsonRpcResponse {
    JsonRpcResponse {
        jsonrpc: "2.0",
        id,
        result: Some(result),
        error: None,
    }
}

fn err_response(id: Option<Value>, code: i32, message: &str) -> JsonRpcResponse {
    JsonRpcResponse {
        jsonrpc: "2.0",
        id: id.unwrap_or(Value::Null),
        result: None,
        error: Some(JsonRpcError {
            code,
            message: message.to_owned(),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hub::BoardHub;
    use crate::store::BoardStore;
    use crate::{ServerConfig, ShareConfig};
    use canvas_math::{Oklch, Vec2};
    use canvas_schema::{InkPointDelta, InkStroke};
    use std::net::SocketAddr;
    use std::path::PathBuf;

    fn test_state() -> Arc<AppState> {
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

    async fn call_tool(state: &Arc<AppState>, name: &str, arguments: Value) -> Value {
        let (_, Json(resp)) = mcp_handler(
            HeaderMap::new(),
            State(Arc::clone(state)),
            Json(JsonRpcRequest {
                jsonrpc: Some("2.0".to_owned()),
                id: Some(json!(1)),
                method: "tools/call".to_owned(),
                params: json!({ "name": name, "arguments": arguments }),
            }),
        )
        .await;
        resp.result.unwrap()
    }

    #[tokio::test]
    async fn mcp_tools_list_includes_widget_and_ocr_tools() {
        let state = test_state();
        let (_, Json(list_resp)) = mcp_handler(
            HeaderMap::new(),
            State(Arc::clone(&state)),
            Json(JsonRpcRequest {
                jsonrpc: Some("2.0".to_owned()),
                id: Some(json!(1)),
                method: "tools/list".to_owned(),
                params: Value::Null,
            }),
        )
        .await;
        let result = list_resp.result.unwrap();
        let tool_names: Vec<&str> = result["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert!(tool_names.contains(&"canvas_create_widget"));
        assert!(tool_names.contains(&"canvas_update_widget"));
        assert!(tool_names.contains(&"canvas_get_widget_snapshot"));
        assert!(tool_names.contains(&"canvas_write_ink_ocr"));
        assert!(tool_names.contains(&"canvas_render_viewport"));
    }

    #[tokio::test]
    async fn mcp_widget_create_update_and_snapshot_round_trip() {
        let state = test_state();
        state
            .hub
            .bootstrap_default_board(&BoardId("home".to_owned()))
            .await
            .unwrap();
        let created = call_tool(
            &state,
            "canvas_create_widget",
            json!({
                "board_id": "home",
                "bundle_id": "ai.budget",
                "title": "Q4 Budget",
                "html": "<div>$10k</div>",
                "state_json": { "total": 10000 },
                "summary": "$10k allocated",
                "bounds": { "x": 10.0, "y": 20.0, "width": 320.0, "height": 220.0 },
                "agent_turn": "turn-w1"
            }),
        )
        .await;
        let widget_id = created["structuredContent"]["node_id"]
            .as_str()
            .unwrap()
            .to_owned();

        let bad_update = call_tool(
            &state,
            "canvas_update_widget",
            json!({
                "board_id": "home",
                "node_id": widget_id,
                "snapshot_data_url": "data:text/html,<script>evil()</script>"
            }),
        )
        .await;
        assert_eq!(bad_update["isError"], json!(true));

        let ok_update = call_tool(
            &state,
            "canvas_update_widget",
            json!({
                "board_id": "home",
                "node_id": widget_id,
                "state_json": { "total": 12500 },
                "summary": "$12.5k allocated",
                "snapshot_data_url": "data:image/png;base64,iVBORw0KGgo="
            }),
        )
        .await;
        assert!(ok_update.get("isError").is_none());

        let snap = call_tool(
            &state,
            "canvas_get_widget_snapshot",
            json!({ "board_id": "home", "node_id": widget_id }),
        )
        .await;
        let sc = &snap["structuredContent"];
        assert_eq!(
            sc["widgets"][0]["snapshot_data_url"],
            json!("data:image/png;base64,iVBORw0KGgo=")
        );
        let tree_str = serde_json::to_string(&sc["semantic_tree"]).unwrap();
        assert!(tree_str.contains("Q4 Budget: $12.5k allocated"));
    }

    #[tokio::test]
    async fn mcp_write_ink_ocr_projects_into_semantic_tree() {
        let state = test_state();
        state
            .hub
            .dispatch_agent_command(
                &BoardId("home".to_owned()),
                &Command::CreateNode {
                    node: Node {
                        id: NodeId("ink-1".to_owned()),
                        parent: None,
                        bounds: Rect::new(400.0, 20.0, 120.0, 40.0),
                        rotation_rad: 0.0,
                        z_order: "z-ink".to_owned(),
                        kind: NodeKind::Ink(InkStroke {
                            origin: Vec2::new(400.0, 20.0),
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

        let ocr_resp = call_tool(
            &state,
            "canvas_write_ink_ocr",
            json!({
                "board_id": "home",
                "node_id": "ink-1",
                "ocr_text": "Approve budget",
                "ocr_confidence": 0.96,
                "ocr_lang": "en-US",
                "ocr_updated_at_ms": 500
            }),
        )
        .await;
        assert_eq!(ocr_resp["structuredContent"]["updated_count"], json!(1));

        let snap = call_tool(
            &state,
            "canvas_get_widget_snapshot",
            json!({ "board_id": "home" }),
        )
        .await;
        let tree_str = serde_json::to_string(&snap["structuredContent"]["semantic_tree"]).unwrap();
        assert!(tree_str.contains("Handwriting: Approve budget"));
    }

    async fn seed_ink_stroke(state: &Arc<AppState>, board_id: &str, node_id: &str) {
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

    async fn search_api_board_ids(state: &Arc<AppState>, q: &str) -> Vec<String> {
        use crate::api::{SearchQuery, search_handler};
        use axum::extract::Query;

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

    async fn assert_deleted_board_rejects_widget_and_ocr(
        state: &Arc<AppState>,
        board_id: &str,
        widget_id: String,
    ) {
        assert!(
            state
                .hub
                .delete_board(&BoardId(board_id.to_owned()))
                .await
                .unwrap()
        );
        let deleted_create = call_tool(
            state,
            "canvas_create_widget",
            json!({ "board_id": board_id, "bundle_id": "ai.x" }),
        )
        .await;
        assert_eq!(deleted_create["isError"], json!(true));
        let deleted_snap = call_tool(
            state,
            "canvas_get_widget_snapshot",
            json!({ "board_id": board_id }),
        )
        .await;
        assert_eq!(deleted_snap["isError"], json!(true));
        assert!(
            state
                .hub
                .update_agent_widget(
                    &BoardId(board_id.to_owned()),
                    &WidgetUpdateSpec {
                        node_id: widget_id,
                        title: Some("Ghost".to_owned()),
                        html: None,
                        state_json: None,
                        summary: None,
                        snapshot_data_url: None,
                        error_message: None,
                        agent_turn: None,
                    },
                )
                .await
                .is_err()
        );
        assert!(
            state
                .hub
                .write_ink_ocr(
                    &BoardId(board_id.to_owned()),
                    &[InkOcrWriteback {
                        node_id: "ink-fts-1".to_owned(),
                        ocr_text: "Ghost".to_owned(),
                        ocr_confidence: Some(0.5),
                        ocr_lang: None,
                        ocr_updated_at_ms: None,
                    }],
                    None,
                )
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn mcp_widget_and_ocr_updates_index_into_fts5_and_respect_deleted_boards() {
        use crate::store::{CreateBoardInput, FolderFilter};

        let state = test_state();
        state
            .hub
            .create_board(&CreateBoardInput {
                board_id: BoardId("b-fts-w".to_owned()),
                title: "Q4 Planning".to_owned(),
                parent_folder_id: None,
                tags: vec!["widgets".to_owned()],
            })
            .await
            .unwrap();

        let created = call_tool(
            &state,
            "canvas_create_widget",
            json!({
                "board_id": "b-fts-w",
                "bundle_id": "ai.tracker",
                "title": "Launch Tracker",
                "summary": "Milestone Alpha Ready",
                "state_json": { "phase": "alpha" },
                "bounds": { "x": 10.0, "y": 20.0, "width": 300.0, "height": 200.0 }
            }),
        )
        .await;
        let widget_id = created["structuredContent"]["node_id"]
            .as_str()
            .unwrap()
            .to_owned();

        let hits = state
            .store
            .search_boards("Milestone", false, &FolderFilter::All, 10)
            .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].board_id, "b-fts-w");

        let updated = call_tool(
            &state,
            "canvas_update_widget",
            json!({
                "board_id": "b-fts-w",
                "node_id": widget_id,
                "summary": "Zeta Shipped",
                "state_json": { "phase": "zeta" }
            }),
        )
        .await;
        assert!(updated.get("isError").is_none());
        assert_eq!(search_api_board_ids(&state, "Zeta").await, vec!["b-fts-w"]);

        seed_ink_stroke(&state, "b-fts-w", "ink-fts-1").await;
        let ocr_resp = call_tool(
            &state,
            "canvas_write_ink_ocr",
            json!({
                "board_id": "b-fts-w",
                "node_id": "ink-fts-1",
                "ocr_text": "Quantum Telemetry Note",
                "ocr_confidence": 0.94,
                "ocr_lang": "en-US",
                "ocr_updated_at_ms": 600
            }),
        )
        .await;
        assert_eq!(ocr_resp["structuredContent"]["updated_count"], json!(1));
        assert_eq!(
            search_api_board_ids(&state, "Telemetry").await,
            vec!["b-fts-w"]
        );

        assert_deleted_board_rejects_widget_and_ocr(&state, "b-fts-w", widget_id).await;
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
                            style: canvas_schema::CardStyle::default(),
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
        let _ = std::fs::write("/tmp/slice6b-preview.png", &bytes);
    }
}
