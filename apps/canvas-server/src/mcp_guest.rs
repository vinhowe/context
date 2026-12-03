//! Board-scoped guest MCP endpoint (`POST /mcp` on the dedicated guest listener) + guest widget sanitization.

use crate::AppState;
use crate::mcp::{
    JsonRpcRequest, JsonRpcResponse, McpTrust, dispatch_json_tool, err_response, ok_response,
    render_viewport_response, tool_definitions,
};
use crate::share::{
    MIN_SECRET_LEN, ShareRole, constant_time_eq, is_valid_board_id, now_unix_secs,
    sanitize_nickname,
};
use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use canvas_schema::{AtomicPatch, BoardId, Command, Node, NodeKind, NodeOp};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

/// Max raw HTML byte length accepted from external guests/agents per widget.
pub const MAX_GUEST_WIDGET_HTML_BYTES: usize = 256 * 1024;

const GUEST_READ_TOOLS: &[&str] = &[
    "canvas_get_semantic_tree",
    "canvas_render_viewport",
    "canvas_get_widget_snapshot",
];

const GUEST_WRITE_TOOLS: &[&str] = &[
    "canvas_dispatch_command",
    "canvas_edit_card_text",
    "canvas_create_widget",
    "canvas_update_widget",
    "canvas_set_agent_presence",
    "canvas_add_critique",
    "canvas_resolve_critique",
    "canvas_undo_agent_turn",
];

static GUEST_TURN_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone)]
pub struct GuestMcpCaller {
    pub board_id: BoardId,
    pub can_write: bool,
    pub jti: String,
    pub nickname: Option<String>,
}

/// Sanitize a single node submitted by an external guest (blocks `app.frame`, caps HTML, stamps `untrusted_html`).
///
/// # Errors
/// Returns an error message if a guest attempts to create/modify an `app.frame` or oversized HTML widget.
pub fn sanitize_guest_node(node: &mut Node) -> Result<(), String> {
    let NodeKind::Widget {
        bundle_id, html, ..
    } = &node.kind
    else {
        return Ok(());
    };
    if bundle_id.eq_ignore_ascii_case("app.frame") {
        return Err("guests cannot create or modify live app frames".to_owned());
    }
    if html
        .as_ref()
        .is_some_and(|h| h.len() > MAX_GUEST_WIDGET_HTML_BYTES)
    {
        return Err("guest widget HTML exceeds 256 KB limit".to_owned());
    }
    node.set_untrusted_widget(true);
    Ok(())
}

/// Sanitize a guest WebSocket `AtomicPatch` before applying it to the board room.
///
/// # Errors
/// Returns an error reason if any upserted node violates guest widget rules.
pub fn sanitize_guest_patch(patch: &mut AtomicPatch) -> Result<(), String> {
    for op in &mut patch.ops {
        if let NodeOp::Upsert(node) = op {
            sanitize_guest_node(node)?;
        }
    }
    Ok(())
}

/// Sanitize a guest MCP `Command` (`CreateNode`, `UpdateNodes`, `ReplaceNodes`).
///
/// # Errors
/// Returns an error if the command violates guest widget rules.
pub fn sanitize_guest_command(cmd: &mut Command) -> Result<(), String> {
    match cmd {
        Command::CreateNode { node, .. } => sanitize_guest_node(node),
        Command::UpdateNodes { nodes, .. } => {
            for node in nodes {
                sanitize_guest_node(node)?;
            }
            Ok(())
        }
        Command::ReplaceNodes { insert, .. } => {
            for node in insert {
                sanitize_guest_node(node)?;
            }
            Ok(())
        }
        Command::DeleteNodes { .. }
        | Command::TranslateNodes { .. }
        | Command::TransformNodes { .. }
        | Command::ReparentNode { .. } => Ok(()),
    }
}

/// Validate Layer-4 Cloudflare Worker headers for `POST /mcp` on the dedicated guest listener.
///
/// # Errors
/// Returns an HTTP status code when origin secret, guest flag, MCP scope, expiry, or revocation checks fail.
pub fn validate_guest_mcp_headers(
    headers: &HeaderMap,
    expected_secret: Option<&str>,
    now_secs: u64,
    is_revoked: impl FnOnce(&str) -> bool,
) -> Result<GuestMcpCaller, StatusCode> {
    let Some(secret) = expected_secret.filter(|s| s.len() >= MIN_SECRET_LEN) else {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    };
    let provided = header_str(headers, "x-canvas-origin-secret").ok_or(StatusCode::UNAUTHORIZED)?;
    if !constant_time_eq(provided.as_bytes(), secret.as_bytes()) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    if header_str(headers, "x-canvas-guest") != Some("1")
        || header_str(headers, "x-canvas-share-mcp") != Some("1")
    {
        return Err(StatusCode::FORBIDDEN);
    }
    let board_raw = header_str(headers, "x-canvas-board-id").ok_or(StatusCode::FORBIDDEN)?;
    if !is_valid_board_id(board_raw) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let role = header_str(headers, "x-canvas-role")
        .and_then(ShareRole::parse)
        .ok_or(StatusCode::FORBIDDEN)?;
    let jti = header_str(headers, "x-canvas-share-jti")
        .filter(|s| !s.is_empty() && s.len() <= 64 && is_valid_board_id(s))
        .ok_or(StatusCode::FORBIDDEN)?;
    let exp: u64 = header_str(headers, "x-canvas-share-exp")
        .and_then(|s| s.parse().ok())
        .ok_or(StatusCode::UNAUTHORIZED)?;
    if exp <= now_secs {
        return Err(StatusCode::UNAUTHORIZED);
    }
    if is_revoked(jti) {
        return Err(StatusCode::FORBIDDEN);
    }
    let nickname = sanitize_nickname(header_str(headers, "x-canvas-nickname"));
    Ok(GuestMcpCaller {
        board_id: BoardId(board_raw.to_owned()),
        can_write: role == ShareRole::Edit,
        jti: jti.to_owned(),
        nickname,
    })
}

/// Guest MCP endpoint (`POST /mcp`) mounted exclusively on `build_guest_router`.
pub async fn guest_mcp_handler(
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
    Json(req): Json<JsonRpcRequest>,
) -> (StatusCode, Json<JsonRpcResponse>) {
    let caller = match validate_guest_mcp_headers(
        &headers,
        state.config.origin_secret.as_deref(),
        now_unix_secs(),
        |jti| state.store.is_share_revoked(jti),
    ) {
        Ok(c) => c,
        Err(status) => {
            return (
                status,
                Json(err_response(req.id, -32001, "unauthorized guest mcp")),
            );
        }
    };

    let id = req.id.unwrap_or(Value::Null);
    let resp = match req.method.as_str() {
        "initialize" => ok_response(
            id,
            json!({
                "protocolVersion": "2024-11-05",
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "context-canvas-guest", "version": "0.1.0" }
            }),
        ),
        "notifications/initialized" => ok_response(id, json!({})),
        "tools/list" => ok_response(
            id,
            json!({ "tools": filtered_guest_tools(caller.can_write) }),
        ),
        "tools/call" => handle_guest_tool_call(id, &req.params, &caller, &state).await,
        other => err_response(Some(id), -32601, &format!("method not found: {other}")),
    };
    (StatusCode::OK, Json(resp))
}

fn is_tool_allowed(name: &str, can_write: bool) -> bool {
    GUEST_READ_TOOLS.contains(&name) || (can_write && GUEST_WRITE_TOOLS.contains(&name))
}

fn filtered_guest_tools(can_write: bool) -> Value {
    let tools = tool_definitions()
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|t| {
            t.get("name")
                .and_then(Value::as_str)
                .is_some_and(|name| is_tool_allowed(name, can_write))
        })
        .collect::<Vec<_>>();
    Value::Array(tools)
}

async fn handle_guest_tool_call(
    id: Value,
    params: &Value,
    caller: &GuestMcpCaller,
    state: &Arc<AppState>,
) -> JsonRpcResponse {
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if !is_tool_allowed(name, caller.can_write) {
        let msg = if GUEST_WRITE_TOOLS.contains(&name) {
            format!("share link is view-only: tool `{name}` requires edit access")
        } else {
            format!("tool `{name}` is not available on board-scoped guest links")
        };
        return tool_error(id, &msg);
    }

    let raw_args = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let scoped_args = match scope_guest_args(name, raw_args, caller) {
        Ok(a) => a,
        Err(msg) => return tool_error(id, &msg),
    };

    if name == "canvas_render_viewport" {
        return render_viewport_response(id, &scoped_args, state).await;
    }

    match dispatch_json_tool(name, &scoped_args, state, McpTrust::Guest).await {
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

fn scope_guest_args(name: &str, args: Value, caller: &GuestMcpCaller) -> Result<Value, String> {
    let Value::Object(mut map) = args else {
        return Err("tool arguments must be a JSON object".to_owned());
    };
    if let Some(requested) = map.get("board_id").and_then(Value::as_str)
        && requested != caller.board_id.0
    {
        return Err("board_id does not match this share link's board".to_owned());
    }
    map.insert(
        "board_id".to_owned(),
        Value::String(caller.board_id.0.clone()),
    );

    let turn_prefix = format!("guest:{}:", caller.jti);
    if name == "canvas_undo_agent_turn" {
        let turn = map
            .get("agent_turn")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "missing `agent_turn` argument".to_owned())?;
        let scoped_turn = if turn.starts_with(&turn_prefix) {
            turn.to_owned()
        } else {
            format!("{turn_prefix}{turn}")
        };
        map.insert("agent_turn".to_owned(), Value::String(scoped_turn));
    } else if GUEST_WRITE_TOOLS.contains(&name) {
        let suffix = map
            .get("agent_turn")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map_or_else(
                || format!("t{}", GUEST_TURN_SEQ.fetch_add(1, Ordering::Relaxed)),
                |s| s.strip_prefix(&turn_prefix).unwrap_or(s).to_owned(),
            );
        map.insert(
            "agent_turn".to_owned(),
            Value::String(format!("{turn_prefix}{suffix}")),
        );
    }

    let label = format!("{} (Agent)", caller.nickname.as_deref().unwrap_or("Guest"));
    if name == "canvas_set_agent_presence" {
        map.insert(
            "agent_id".to_owned(),
            Value::String(format!("guest-agent:{}", caller.jti)),
        );
        map.insert("display_name".to_owned(), Value::String(label));
    } else if name == "canvas_add_critique" {
        map.insert(
            "agent_id".to_owned(),
            Value::String(format!("guest-agent:{}", caller.jti)),
        );
        map.insert("author".to_owned(), Value::String(label));
    }
    Ok(Value::Object(map))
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

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}
