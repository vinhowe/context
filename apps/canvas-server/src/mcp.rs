use crate::share::{constant_time_eq, is_valid_board_id};
use crate::store::BoardListFilter;
use crate::{AppEnv, AppState};
use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use canvas_schema::{AgentTurnId, BoardId, Command};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Arc;

#[derive(Debug, Deserialize)]
pub struct JsonRpcRequest {
    #[allow(dead_code)]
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

    let result = match name {
        "canvas_list_boards" => {
            let boards = state.hub.list_boards(&BoardListFilter::default()).await;
            Ok(json!({ "boards": boards }))
        }
        "canvas_get_semantic_tree" => call_semantic_tree(&args, state).await,
        "canvas_dispatch_command" => call_dispatch_command(&args, state).await,
        "canvas_edit_card_text" => call_edit_card_text(&args, state).await,
        "canvas_undo_agent_turn" => call_undo_agent_turn(&args, state).await,
        _ => Err(format!("unknown tool: {name}")),
    };

    match result {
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

async fn call_semantic_tree(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let board_id = resolve_mcp_board_id(args, state).await?;
    let (server_seq, tree) = state.hub.semantic_tree(&board_id).await;
    Ok(json!({
        "board_id": board_id.0,
        "server_seq": server_seq,
        "node_count": tree.reading_order.len(),
        "semantic_tree": tree
    }))
}

async fn call_dispatch_command(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let board_id = resolve_mcp_board_id(args, state).await?;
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
    let board_id = resolve_mcp_board_id(args, state).await?;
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
    let board_id = resolve_mcp_board_id(args, state).await?;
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

fn tool_definitions() -> Value {
    json!([
        {
            "name": "canvas_list_boards",
            "description": "List available infinite canvas boards with their server sequence and node counts.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "canvas_get_semantic_tree",
            "description": "Read the canonical Semantic Tree of a canvas board in spatial reading order.",
            "inputSchema": {
                "type": "object",
                "properties": { "board_id": { "type": "string", "default": "home" } }
            }
        },
        {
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
        },
        {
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
        },
        {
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
        }
    ])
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
