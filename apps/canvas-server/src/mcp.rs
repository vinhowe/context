#[path = "mcp_schema.rs"]
mod mcp_schema;
#[path = "mcp_widgets.rs"]
mod mcp_widgets;

use crate::share::{constant_time_eq, is_valid_board_id};
use crate::store::{BoardListFilter, CreateBoardInput, is_valid_resource_id};
use crate::{AppEnv, AppState};
use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use canvas_schema::{AgentTurnId, BoardId, Command, FolderId};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fmt::Write as _;
use std::sync::Arc;

#[derive(Debug, Deserialize)]
pub struct JsonRpcRequest {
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
        "tools/list" => ok_response(id, json!({ "tools": mcp_schema::tool_definitions() })),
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

/// Caller trust tier for MCP tool execution (`Owner` vs board-scoped `Guest`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum McpTrust {
    Owner,
    Guest,
}

pub(crate) fn tool_definitions() -> Value {
    mcp_schema::tool_definitions()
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

    match dispatch_json_tool(name, &args, state, McpTrust::Owner).await {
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

pub(crate) async fn dispatch_json_tool(
    name: &str,
    args: &Value,
    state: &Arc<AppState>,
    trust: McpTrust,
) -> Result<Value, String> {
    if let Some(res) = dispatch_core_tool(name, args, state, trust).await {
        return res;
    }
    match name {
        "canvas_create_widget" => mcp_widgets::call_create_widget(args, state, trust).await,
        "canvas_update_widget" => mcp_widgets::call_update_widget(args, state, trust).await,
        "canvas_get_widget_snapshot" => mcp_widgets::call_get_widget_snapshot(args, state).await,
        "canvas_write_ink_ocr" => mcp_widgets::call_write_ink_ocr(args, state).await,
        other => crate::mcp_collab::dispatch_collab_tool(other, args, state).await,
    }
}

async fn dispatch_core_tool(
    name: &str,
    args: &Value,
    state: &Arc<AppState>,
    trust: McpTrust,
) -> Option<Result<Value, String>> {
    match name {
        "canvas_list_boards" => {
            let boards = state.hub.list_boards(&BoardListFilter::default()).await;
            Some(Ok(json!({ "boards": boards })))
        }
        "canvas_create_board" => Some(call_create_board(args, state).await),
        "canvas_get_semantic_tree" => Some(call_semantic_tree(args, state).await),
        "canvas_dispatch_command" => Some(call_dispatch_command(args, state, trust).await),
        "canvas_edit_card_text" => Some(call_edit_card_text(args, state).await),
        "canvas_undo_agent_turn" => Some(call_undo_agent_turn(args, state).await),
        _ => None,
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

async fn call_create_board(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let id = match opt_str(args, "id") {
        Some(raw) => {
            let trimmed = raw.trim();
            if !is_valid_resource_id(trimmed) {
                return Err("invalid board id".to_owned());
            }
            trimmed.to_owned()
        }
        None => generate_board_id()?,
    };
    let title = opt_str(args, "title")
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Untitled Board".to_owned());
    let parent_folder_id = match opt_str(args, "parent_folder_id") {
        Some(raw) if !raw.trim().is_empty() => {
            let trimmed = raw.trim();
            if !is_valid_resource_id(trimmed) {
                return Err("invalid parent_folder_id".to_owned());
            }
            Some(FolderId(trimmed.to_owned()))
        }
        _ => None,
    };
    let tags: Vec<String> = args
        .get("tags")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let input = CreateBoardInput {
        board_id: BoardId(id),
        title,
        parent_folder_id,
        tags,
    };
    let board = state
        .hub
        .create_board(&input)
        .await
        .map_err(|e| e.to_string())?;
    Ok(json!({ "board": board }))
}

fn generate_board_id() -> Result<String, String> {
    let mut bytes = [0_u8; 8];
    getrandom::fill(&mut bytes).map_err(|e| format!("rng failed: {e}"))?;
    let mut out = String::with_capacity(20);
    out.push_str("brd_");
    for b in bytes {
        let _ = write!(out, "{b:02x}");
    }
    Ok(out)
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

pub(crate) async fn render_viewport_response(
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

async fn call_dispatch_command(
    args: &Value,
    state: &Arc<AppState>,
    trust: McpTrust,
) -> Result<Value, String> {
    let board_id = resolve_existing_mcp_board_id(args, state).await?;
    let cmd_val = args
        .get("command")
        .ok_or_else(|| "missing `command` argument".to_owned())?;
    let mut cmd: Command =
        serde_json::from_value(cmd_val.clone()).map_err(|e| format!("invalid command: {e}"))?;
    if trust == McpTrust::Guest {
        crate::mcp_guest::prepare_guest_dispatch_command(args, &board_id.0, &mut cmd, state)?;
    }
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

pub(crate) fn parse_agent_turn(args: &Value) -> Option<AgentTurnId> {
    args.get("agent_turn")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|s| AgentTurnId(s.to_owned()))
}

pub(crate) fn opt_str(args: &Value, key: &str) -> Option<String> {
    args.get(key).and_then(Value::as_str).map(str::to_owned)
}

pub(crate) fn ok_response(id: Value, result: Value) -> JsonRpcResponse {
    JsonRpcResponse {
        jsonrpc: "2.0",
        id,
        result: Some(result),
        error: None,
    }
}

pub(crate) fn err_response(id: Option<Value>, code: i32, message: &str) -> JsonRpcResponse {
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
#[path = "mcp_tests.rs"]
mod tests;
#[cfg(test)]
#[path = "mcp_widget_ocr_tests.rs"]
mod widget_ocr_tests;
