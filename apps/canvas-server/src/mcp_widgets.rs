use crate::AppState;
use crate::hub::{InkOcrWriteback, WidgetUpdateSpec};
use crate::mcp::{
    BoundsArgs, McpTrust, non_empty_trimmed, parse_args, resolve_existing_board_id, to_agent_turn,
};
use canvas_schema::{Command, Node, NodeId, NodeKind};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;

#[derive(Deserialize)]
struct CreateWidgetArgs {
    board_id: Option<String>,
    bundle_id: String,
    node_id: Option<String>,
    title: Option<String>,
    html: Option<String>,
    summary: Option<String>,
    state_json: Option<Value>,
    #[serde(flatten)]
    bounds: BoundsArgs,
    agent_turn: Option<String>,
}

#[derive(Deserialize)]
struct UpdateWidgetArgs {
    board_id: Option<String>,
    node_id: String,
    title: Option<String>,
    html: Option<String>,
    state_json: Option<Value>,
    summary: Option<String>,
    snapshot_data_url: Option<String>,
    error_message: Option<String>,
    agent_turn: Option<String>,
}

#[derive(Deserialize)]
struct WidgetSnapshotArgs {
    board_id: Option<String>,
    node_id: Option<String>,
}

#[derive(Deserialize)]
struct WriteInkOcrArgs {
    board_id: Option<String>,
    agent_turn: Option<String>,
    updates: Option<Vec<InkOcrWriteback>>,
}

pub(super) async fn dispatch_widget_or_collab_tool(
    name: &str,
    args: &Value,
    state: &Arc<AppState>,
    trust: McpTrust,
) -> Result<Value, String> {
    match name {
        "canvas_create_widget" => call_create_widget(args, state, trust).await,
        "canvas_update_widget" => call_update_widget(args, state, trust).await,
        "canvas_get_widget_snapshot" => call_get_widget_snapshot(args, state).await,
        "canvas_write_ink_ocr" => call_write_ink_ocr(args, state).await,
        other => crate::mcp_collab::dispatch_collab_tool(other, args, state).await,
    }
}

async fn call_create_widget(
    args: &Value,
    state: &Arc<AppState>,
    trust: McpTrust,
) -> Result<Value, String> {
    let parsed: CreateWidgetArgs = parse_args(args)?;
    let board_id = resolve_existing_board_id(parsed.board_id.as_deref(), state).await?;
    if parsed.bundle_id.trim().is_empty() {
        return Err("missing `bundle_id` argument".to_owned());
    }
    let node_id = non_empty_trimmed(parsed.node_id)
        .map_or_else(|| state.hub.next_agent_node_id("widget"), NodeId);
    let bounds = parsed.bounds.resolve(320.0, 220.0);
    let state_json = parse_optional_state_json(parsed.state_json)?.unwrap_or_else(|| "{}".into());
    let agent_turn = to_agent_turn(parsed.agent_turn);
    let mut node = Node {
        id: node_id.clone(),
        parent: None,
        bounds,
        rotation_rad: 0.0,
        z_order: format!("z{}", node_id.0),
        kind: NodeKind::Widget {
            bundle_id: parsed.bundle_id,
            state_json,
            title: parsed.title,
            html: parsed.html,
            snapshot_data_url: None,
            summary: parsed.summary,
            error_message: None,
        },
        extra: BTreeMap::new(),
    };
    if trust == McpTrust::Guest {
        crate::mcp_guest::sanitize_guest_node(&mut node)?;
    }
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

async fn call_update_widget(
    args: &Value,
    state: &Arc<AppState>,
    trust: McpTrust,
) -> Result<Value, String> {
    let parsed: UpdateWidgetArgs = parse_args(args)?;
    let board_id = resolve_existing_board_id(parsed.board_id.as_deref(), state).await?;
    if parsed.node_id.trim().is_empty() {
        return Err("missing `node_id` argument".to_owned());
    }
    if trust == McpTrust::Guest
        && parsed
            .html
            .as_ref()
            .is_some_and(|h| h.len() > crate::mcp_guest::MAX_GUEST_WIDGET_HTML_BYTES)
    {
        return Err("guest widget HTML exceeds 256 KB limit".to_owned());
    }
    let spec = WidgetUpdateSpec {
        node_id: parsed.node_id.clone(),
        title: parsed.title,
        html: parsed.html,
        state_json: parse_optional_state_json(parsed.state_json)?,
        summary: parsed.summary,
        snapshot_data_url: parsed.snapshot_data_url,
        error_message: parsed.error_message,
        agent_turn: to_agent_turn(parsed.agent_turn),
        mark_untrusted: trust == McpTrust::Guest,
    };
    let server_seq = state.hub.update_agent_widget(&board_id, &spec).await?;
    Ok(json!({
        "board_id": board_id.0,
        "node_id": parsed.node_id,
        "server_seq": server_seq
    }))
}

async fn call_get_widget_snapshot(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let parsed: WidgetSnapshotArgs = parse_args(args)?;
    let board_id = resolve_existing_board_id(parsed.board_id.as_deref(), state).await?;
    let target_id = non_empty_trimmed(parsed.node_id).map(NodeId);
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
    let parsed: WriteInkOcrArgs = parse_args(args)?;
    let board_id = resolve_existing_board_id(parsed.board_id.as_deref(), state).await?;
    let updates = match parsed.updates {
        Some(list) => list,
        None => vec![
            serde_json::from_value::<InkOcrWriteback>(args.clone())
                .map_err(|e| format!("invalid OCR payload: {e}"))?,
        ],
    };
    let (server_seq, updated_count) = state
        .hub
        .write_ink_ocr(&board_id, &updates, to_agent_turn(parsed.agent_turn))
        .await?;
    Ok(json!({
        "board_id": board_id.0,
        "server_seq": server_seq,
        "updated_count": updated_count
    }))
}

fn parse_optional_state_json(val: Option<Value>) -> Result<Option<String>, String> {
    match val {
        None => Ok(None),
        Some(Value::String(s)) => {
            if serde_json::from_str::<Value>(&s).is_err() {
                return Err("`state_json` string must be valid JSON".to_owned());
            }
            Ok(Some(s))
        }
        Some(other) => Ok(Some(other.to_string())),
    }
}
