#[path = "mcp_comments.rs"]
mod comments;
#[path = "mcp_critique.rs"]
mod critique;
#[path = "mcp_live_frame.rs"]
mod live_frame;
#[path = "mcp_schema.rs"]
mod mcp_schema;
#[path = "mcp_widgets.rs"]
mod mcp_widgets;
#[path = "mcp_presence.rs"]
mod presence;

use crate::api::CreateBoardRequest;
use crate::mcp_guest::{GuestMcpCaller, filtered_guest_tools, prepare_guest_call};
use crate::render::{ViewportRenderRequest, render_board_viewport};
use crate::share::constant_time_eq;
use crate::store::{BoardListFilter, is_valid_resource_id};
use crate::{AppEnv, AppState};
use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use canvas_math::{Rect, Vec2};
use canvas_schema::{AgentTurnId, BoardId, Command};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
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

/// Caller identity & trust tier for unified owner/guest MCP JSON-RPC handling.
#[derive(Debug, Clone)]
pub(crate) enum McpCaller {
    Owner,
    Guest(GuestMcpCaller),
}

/// Caller trust tier passed into tool handlers (`Owner` vs board-scoped `Guest`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum McpTrust {
    Owner,
    Guest,
}

#[derive(Deserialize)]
pub(crate) struct BoundsArgs {
    pub(crate) bounds: Option<Rect>,
    pub(crate) x: Option<f64>,
    pub(crate) y: Option<f64>,
    pub(crate) width: Option<f64>,
    pub(crate) height: Option<f64>,
}

impl BoundsArgs {
    pub(crate) fn resolve(&self, default_w: f64, default_h: f64) -> Rect {
        self.bounds.unwrap_or_else(|| {
            Rect::new(
                self.x.unwrap_or(100.0),
                self.y.unwrap_or(100.0),
                self.width.unwrap_or(default_w),
                self.height.unwrap_or(default_h),
            )
        })
    }
}

#[derive(Deserialize)]
struct ToolCallParams {
    #[serde(default)]
    name: String,
    #[serde(default = "default_empty_object")]
    arguments: Value,
}

#[derive(Deserialize)]
struct BoardScopedArgs<T> {
    board_id: Option<String>,
    #[serde(flatten)]
    inner: T,
}

#[derive(Deserialize)]
struct DispatchCommandArgs {
    command: Command,
    agent_turn: Option<String>,
}

#[derive(Deserialize)]
struct EditCardTextArgs {
    node_id: String,
    #[serde(default)]
    utf16_start: usize,
    #[serde(default)]
    utf16_delete_len: usize,
    #[serde(default)]
    insert_text: String,
    agent_turn: Option<String>,
}

#[derive(Deserialize)]
struct UndoAgentTurnArgs {
    agent_turn: String,
}

fn rect_is_finite(r: Rect) -> bool {
    r.x.is_finite() && r.y.is_finite() && r.width.is_finite() && r.height.is_finite()
}

fn rect_center(r: Rect) -> Vec2 {
    Vec2::new(r.x + r.width * 0.5, r.y + r.height * 0.5)
}

fn default_empty_object() -> Value {
    json!({})
}

const SUPPORTED_PROTOCOL_VERSIONS: &[&str] =
    &["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
const DEFAULT_PROTOCOL_VERSION: &str = "2025-03-26";

fn negotiate_protocol_version(params: &Value) -> &'static str {
    let requested = params.get("protocolVersion").and_then(Value::as_str);
    requested
        .and_then(|v| {
            SUPPORTED_PROTOCOL_VERSIONS
                .iter()
                .copied()
                .find(|&s| s == v)
        })
        .unwrap_or(DEFAULT_PROTOCOL_VERSION)
}

/// Streamable HTTP MCP JSON-RPC 2.0 endpoint (`POST /mcp`) for AI peer reads & command writes.
pub async fn mcp_handler(
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
    Json(req): Json<JsonRpcRequest>,
) -> Response {
    if !is_authorized(
        &headers,
        state.config.agent_token.as_deref(),
        state.config.env,
    ) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(err_response(req.id, -32001, "unauthorized")),
        )
            .into_response();
    }
    handle_mcp_rpc(req, &McpCaller::Owner, &state).await
}

/// Unified JSON-RPC 2.0 MCP handler shared by owner (`POST /mcp`) and guest (`POST /mcp`) endpoints.
pub(crate) async fn handle_mcp_rpc(
    req: JsonRpcRequest,
    caller: &McpCaller,
    state: &Arc<AppState>,
) -> Response {
    // Per MCP Streamable HTTP + JSON-RPC 2.0, notifications (no `id`, e.g. `notifications/initialized`)
    // MUST return `202 Accepted` with an empty body rather than a JSON-RPC response object.
    if req.id.is_none() || req.method.starts_with("notifications/") {
        return StatusCode::ACCEPTED.into_response();
    }
    let id = req.id.unwrap_or(Value::Null);
    let resp = match req.method.as_str() {
        "initialize" => {
            let server_name = match caller {
                McpCaller::Owner => "context-canvas",
                McpCaller::Guest(_) => "context-canvas-guest",
            };
            let protocol_version = negotiate_protocol_version(&req.params);
            ok_response(
                id,
                json!({
                    "protocolVersion": protocol_version,
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": server_name, "version": "0.1.0" }
                }),
            )
        }
        "ping" => ok_response(id, json!({})),
        "tools/list" => {
            let tools = match caller {
                McpCaller::Owner => mcp_schema::tool_definitions(),
                McpCaller::Guest(guest) => filtered_guest_tools(guest.can_write),
            };
            ok_response(id, json!({ "tools": tools }))
        }
        "tools/call" => handle_tool_call(id, req.params, caller, state).await,
        other => err_response(Some(id), -32601, &format!("method not found: {other}")),
    };
    (StatusCode::OK, Json(resp)).into_response()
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

pub(crate) fn tool_definitions() -> Value {
    mcp_schema::tool_definitions()
}

async fn handle_tool_call(
    id: Value,
    params: Value,
    caller: &McpCaller,
    state: &Arc<AppState>,
) -> JsonRpcResponse {
    let call: ToolCallParams = serde_json::from_value(params).unwrap_or(ToolCallParams {
        name: String::new(),
        arguments: json!({}),
    });
    let (args, trust) = match caller {
        McpCaller::Owner => (call.arguments, McpTrust::Owner),
        McpCaller::Guest(guest) => match prepare_guest_call(&call.name, call.arguments, guest) {
            Ok(scoped) => (scoped, McpTrust::Guest),
            Err(msg) => return tool_error(id, &msg),
        },
    };

    if call.name == "canvas_render_viewport" {
        return render_viewport_response(id, &args, state).await;
    }

    match dispatch_json_tool(&call.name, &args, state, trust).await {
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
        Err(message) => tool_error(id, &message),
    }
}

async fn dispatch_json_tool(
    name: &str,
    args: &Value,
    state: &Arc<AppState>,
    trust: McpTrust,
) -> Result<Value, String> {
    match name {
        "canvas_list_boards" => {
            let boards = state.hub.list_boards(&BoardListFilter::default()).await;
            Ok(json!({ "boards": boards }))
        }
        "canvas_create_board" => call_create_board(args, state).await,
        "canvas_get_semantic_tree" => call_semantic_tree(args, state).await,
        "canvas_dispatch_command" => call_dispatch_command(args, state, trust).await,
        "canvas_edit_card_text" => call_edit_card_text(args, state).await,
        "canvas_undo_agent_turn" => call_undo_agent_turn(args, state).await,
        "canvas_create_widget" => mcp_widgets::call_create_widget(args, state, trust).await,
        "canvas_update_widget" => mcp_widgets::call_update_widget(args, state, trust).await,
        "canvas_get_widget_snapshot" => mcp_widgets::call_get_widget_snapshot(args, state).await,
        "canvas_write_ink_ocr" => mcp_widgets::call_write_ink_ocr(args, state).await,
        "canvas_set_agent_presence" => presence::call_set_agent_presence(args, state).await,
        "canvas_add_critique" => critique::call_add_critique(args, state).await,
        "canvas_resolve_critique" => critique::call_resolve_critique(args, state).await,
        "canvas_list_comments" => comments::call_list_comments(args, state).await,
        "canvas_add_comment" => comments::call_add_comment(args, state).await,
        "canvas_reply_comment" => comments::call_reply_comment(args, state).await,
        "canvas_resolve_comment" => comments::call_resolve_comment(args, state).await,
        "canvas_upsert_live_frame" => live_frame::call_upsert_live_frame(args, state).await,
        _ => Err(format!("unknown tool: {name}")),
    }
}

pub(crate) fn parse_args<T: DeserializeOwned>(args: &Value) -> Result<T, String> {
    serde_json::from_value(args.clone()).map_err(|e| format!("invalid arguments: {e}"))
}

async fn parse_board_args<T: DeserializeOwned>(
    args: &Value,
    state: &AppState,
) -> Result<(BoardId, T), String> {
    let scoped: BoardScopedArgs<T> = parse_args(args)?;
    let board_id = resolve_existing_board_id(scoped.board_id.as_deref(), state).await?;
    Ok((board_id, scoped.inner))
}

pub(crate) fn non_empty_trimmed(raw: Option<String>) -> Option<String> {
    raw.filter(|s| !s.trim().is_empty())
}

pub(crate) fn to_agent_turn(raw: Option<String>) -> Option<AgentTurnId> {
    raw.filter(|s| !s.is_empty()).map(AgentTurnId)
}

pub(crate) async fn resolve_existing_board_id(
    board_id: Option<&str>,
    state: &AppState,
) -> Result<BoardId, String> {
    let raw = board_id.unwrap_or(state.default_board_id.0.as_str());
    if !is_valid_resource_id(raw) {
        return Err("invalid board_id".to_owned());
    }
    let id = BoardId(raw.to_owned());
    if state.hub.is_deleted(&id).await {
        return Err("board deleted".to_owned());
    }
    if !state.store.board_exists(&id) {
        return Err("board not found".to_owned());
    }
    Ok(id)
}

async fn call_create_board(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let input = parse_args::<CreateBoardRequest>(args)?
        .into_input(true)
        .map_err(|(_, Json(body))| body.error)?;
    let board = state
        .hub
        .create_board(&input)
        .await
        .map_err(|e| e.to_string())?;
    Ok(json!({ "board": board }))
}

async fn call_semantic_tree(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let board_id =
        resolve_existing_board_id(args.get("board_id").and_then(Value::as_str), state).await?;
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
        Err(message) => tool_error(id, &message),
    }
}

async fn call_render_viewport(
    args: &Value,
    state: &Arc<AppState>,
) -> Result<crate::render::RenderedViewport, String> {
    let (board_id, req) = parse_board_args::<ViewportRenderRequest>(args, state).await?;
    render_board_viewport(state, &board_id, req).await
}

async fn call_dispatch_command(
    args: &Value,
    state: &Arc<AppState>,
    trust: McpTrust,
) -> Result<Value, String> {
    let (board_id, mut parsed) = parse_board_args::<DispatchCommandArgs>(args, state).await?;
    if trust == McpTrust::Guest {
        let scoped_turn = to_agent_turn(parsed.agent_turn);
        crate::mcp_guest::prepare_guest_dispatch_command(
            scoped_turn.as_ref(),
            &board_id.0,
            &mut parsed.command,
            state,
        )?;
    }
    let (server_seq, ops_applied) = state
        .hub
        .dispatch_agent_command(&board_id, &parsed.command)
        .await?;
    Ok(json!({
        "board_id": board_id.0,
        "server_seq": server_seq,
        "ops_applied": ops_applied
    }))
}

async fn call_edit_card_text(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let (board_id, parsed) = parse_board_args::<EditCardTextArgs>(args, state).await?;
    if parsed.node_id.is_empty() {
        return Err("missing `node_id` argument".to_owned());
    }
    let text = state
        .hub
        .edit_agent_card_text(
            &board_id,
            &parsed.node_id,
            &canvas_sync::Utf16Splice {
                utf16_start: parsed.utf16_start,
                utf16_delete_len: parsed.utf16_delete_len,
                insert_text: parsed.insert_text,
            },
            to_agent_turn(parsed.agent_turn),
        )
        .await?;
    Ok(json!({
        "board_id": board_id.0,
        "node_id": parsed.node_id,
        "text": text
    }))
}

async fn call_undo_agent_turn(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let (board_id, parsed) = parse_board_args::<UndoAgentTurnArgs>(args, state).await?;
    if parsed.agent_turn.is_empty() {
        return Err("missing `agent_turn` argument".to_owned());
    }
    let server_seq = state
        .hub
        .undo_agent_turn(&board_id, &AgentTurnId(parsed.agent_turn.clone()))
        .await?;
    Ok(json!({
        "board_id": board_id.0,
        "agent_turn": parsed.agent_turn,
        "server_seq": server_seq
    }))
}

fn tool_error(id: Value, message: &str) -> JsonRpcResponse {
    ok_response(
        id,
        json!({
            "isError": true,
            "content": [{ "type": "text", "text": message }]
        }),
    )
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
#[path = "mcp_collab_tests.rs"]
mod collab_tests;
#[cfg(test)]
#[path = "mcp_tests.rs"]
mod tests;
#[cfg(test)]
#[path = "mcp_widget_ocr_tests.rs"]
mod widget_ocr_tests;
