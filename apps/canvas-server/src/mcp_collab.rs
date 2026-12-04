//! Slice 9 real-time AI peer co-presence, anchored spatial critiques, and Live App Frame MCP tools.

#[path = "mcp_critique.rs"]
mod critique;
#[path = "mcp_live_frame.rs"]
mod live_frame;
#[path = "mcp_presence.rs"]
mod presence;

#[cfg(test)]
#[path = "mcp_collab_tests.rs"]
mod tests;

use crate::AppState;
use canvas_math::{Rect, Vec2};
use serde_json::Value;
use std::sync::Arc;

pub(super) fn rect_is_finite(r: Rect) -> bool {
    r.x.is_finite() && r.y.is_finite() && r.width.is_finite() && r.height.is_finite()
}

pub(super) fn rect_center(r: Rect) -> Vec2 {
    Vec2::new(r.x + r.width * 0.5, r.y + r.height * 0.5)
}

pub(crate) async fn dispatch_collab_tool(
    name: &str,
    args: &Value,
    state: &Arc<AppState>,
) -> Result<Value, String> {
    match name {
        "canvas_set_agent_presence" => presence::call_set_agent_presence(args, state).await,
        "canvas_add_critique" => critique::call_add_critique(args, state).await,
        "canvas_resolve_critique" => critique::call_resolve_critique(args, state).await,
        "canvas_upsert_live_frame" => live_frame::call_upsert_live_frame(args, state).await,
        _ => Err(format!("unknown tool: {name}")),
    }
}
