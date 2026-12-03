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
use canvas_schema::{
    AgentTurnId, AtomicPatch, BoardId, Command, MediaSource, Node, NodeKind, NodeOp,
};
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

/// Sanitize a single node submitted by an external guest (blocks `app.frame`, caps HTML, stamps `untrusted_html`,
/// and ensures any referenced media blob is already attached to this board).
///
/// # Errors
/// Returns an error message if a guest attempts to create/modify an `app.frame`, oversized HTML widget,
/// or a media node referencing an unattached/cross-board blob hash.
pub fn sanitize_guest_node_with_blobs(
    node: &mut Node,
    has_blob: impl Fn(&str) -> bool,
) -> Result<(), String> {
    match &node.kind {
        NodeKind::Widget {
            bundle_id, html, ..
        } => {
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
        NodeKind::Media { source, .. } => {
            let sha = match source {
                MediaSource::Image { blob, .. } | MediaSource::PdfPage { blob, .. } => &blob.0,
            };
            if !has_blob(sha) {
                return Err("guests cannot reference unattached media blobs".to_owned());
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

/// Sanitize a single node submitted by an external guest (widget-only checks; use
/// `sanitize_guest_node_with_blobs` when board blob membership is available).
///
/// # Errors
/// Returns an error message if a guest attempts to create/modify an `app.frame` or oversized HTML widget.
pub fn sanitize_guest_node(node: &mut Node) -> Result<(), String> {
    sanitize_guest_node_with_blobs(node, |_| true)
}

/// Sanitize a guest WebSocket `AtomicPatch` before applying it to the board room.
/// Clears client-supplied `agent_turn` and `inverse` so guests cannot bypass sanitization via undo,
/// and validates every upserted node against widget and board-blob rules.
///
/// # Errors
/// Returns an error reason if any upserted node violates guest widget or media-blob rules.
pub fn sanitize_guest_patch_for_board(
    patch: &mut AtomicPatch,
    has_blob: impl Fn(&str) -> bool,
) -> Result<(), String> {
    patch.agent_turn = None;
    patch.inverse.clear();
    for op in &mut patch.ops {
        if let NodeOp::Upsert(node) = op {
            sanitize_guest_node_with_blobs(node, &has_blob)?;
        }
    }
    Ok(())
}

/// Sanitize a guest MCP `Command` (`CreateNode`, `UpdateNodes`, `ReplaceNodes`, etc.):
/// enforces widget/blob rules and rewrites `agent_turn` to the server-scoped guest turn.
///
/// # Errors
/// Returns an error if the command violates guest widget or media-blob rules.
pub fn sanitize_guest_command_for_board(
    cmd: &mut Command,
    scoped_turn: Option<&AgentTurnId>,
    has_blob: impl Fn(&str) -> bool,
) -> Result<(), String> {
    let next_turn = scoped_turn.cloned();
    match cmd {
        Command::CreateNode { node, agent_turn } => {
            *agent_turn = next_turn;
            sanitize_guest_node_with_blobs(node, &has_blob)
        }
        Command::UpdateNodes { nodes, agent_turn } => {
            *agent_turn = next_turn;
            for node in nodes {
                sanitize_guest_node_with_blobs(node, &has_blob)?;
            }
            Ok(())
        }
        Command::ReplaceNodes {
            insert, agent_turn, ..
        } => {
            *agent_turn = next_turn;
            for node in insert {
                sanitize_guest_node_with_blobs(node, &has_blob)?;
            }
            Ok(())
        }
        Command::DeleteNodes { agent_turn, .. }
        | Command::TranslateNodes { agent_turn, .. }
        | Command::TransformNodes { agent_turn, .. }
        | Command::ReparentNode { agent_turn, .. } => {
            *agent_turn = next_turn;
            Ok(())
        }
    }
}

/// Sanitize a guest MCP `canvas_dispatch_command` payload against board media blobs and scoped `agent_turn`.
///
/// # Errors
/// Returns an error if the command violates guest widget or media-blob rules.
pub fn prepare_guest_dispatch_command(
    args: &Value,
    board_id: &str,
    cmd: &mut Command,
    state: &AppState,
) -> Result<(), String> {
    let scoped_turn = args
        .get("agent_turn")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|s| AgentTurnId(s.to_owned()));
    sanitize_guest_command_for_board(cmd, scoped_turn.as_ref(), |sha| {
        state
            .store
            .board_references_blob(board_id, sha)
            .unwrap_or(false)
    })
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
