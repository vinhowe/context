use crate::AppState;
use crate::hub::{InkOcrWriteback, WidgetUpdateSpec};
use crate::mcp::{McpTrust, opt_str, parse_agent_turn, resolve_existing_mcp_board_id};
use canvas_math::Rect;
use canvas_schema::{Command, Node, NodeId, NodeKind};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;

pub(super) async fn call_create_widget(
    args: &Value,
    state: &Arc<AppState>,
    trust: McpTrust,
) -> Result<Value, String> {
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
    let mut node = Node {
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

pub(super) async fn call_update_widget(
    args: &Value,
    state: &Arc<AppState>,
    trust: McpTrust,
) -> Result<Value, String> {
    let board_id = resolve_existing_mcp_board_id(args, state).await?;
    let node_id = args
        .get("node_id")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "missing `node_id` argument".to_owned())?
        .to_owned();
    let html = opt_str(args, "html");
    if trust == McpTrust::Guest
        && html
            .as_ref()
            .is_some_and(|h| h.len() > crate::mcp_guest::MAX_GUEST_WIDGET_HTML_BYTES)
    {
        return Err("guest widget HTML exceeds 256 KB limit".to_owned());
    }
    let spec = WidgetUpdateSpec {
        node_id: node_id.clone(),
        title: opt_str(args, "title"),
        html,
        state_json: parse_optional_state_json(args)?,
        summary: opt_str(args, "summary"),
        snapshot_data_url: opt_str(args, "snapshot_data_url"),
        error_message: opt_str(args, "error_message"),
        agent_turn: parse_agent_turn(args),
        mark_untrusted: trust == McpTrust::Guest,
    };
    let server_seq = state.hub.update_agent_widget(&board_id, &spec).await?;
    Ok(json!({
        "board_id": board_id.0,
        "node_id": node_id,
        "server_seq": server_seq
    }))
}

pub(super) async fn call_get_widget_snapshot(
    args: &Value,
    state: &Arc<AppState>,
) -> Result<Value, String> {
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

pub(super) async fn call_write_ink_ocr(
    args: &Value,
    state: &Arc<AppState>,
) -> Result<Value, String> {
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
