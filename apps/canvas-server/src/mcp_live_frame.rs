use super::presence::AgentCursorPulse;
use super::{rect_center, rect_is_finite};
use crate::AppState;
use crate::hub::BoardHub;
use crate::mcp::{
    BoundsArgs, non_empty_trimmed, parse_args, resolve_existing_board_id, to_agent_turn,
};
use canvas_math::Rect;
use canvas_schema::{AgentTurnId, BoardId, Command, Node, NodeId, NodeKind};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;

const LIVE_APP_FRAME_BUNDLE_ID: &str = "app.frame";

#[derive(Debug, Clone)]
pub struct LiveFrameUpsertSpec {
    pub node_id: Option<NodeId>,
    pub url: String,
    pub title: Option<String>,
    pub bounds: Rect,
    pub agent_id: Option<String>,
    pub agent_turn: Option<AgentTurnId>,
}

/// Validate Live App Frame URLs strictly (`https://...` or loopback `http://localhost|127.0.0.1|[::1]`).
#[must_use]
pub fn is_allowed_live_frame_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 || trimmed.bytes().any(|b| b <= 0x20 || b == 0x7F)
    {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("https://") {
        let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
        return !authority.is_empty() && !authority.contains('@');
    }
    if let Some(rest) = lower.strip_prefix("http://") {
        let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
        if authority.is_empty() || authority.contains('@') {
            return false;
        }
        let host = if let Some(after) = authority.strip_prefix('[') {
            after.split(']').next().unwrap_or("")
        } else {
            authority.split(':').next().unwrap_or("")
        };
        return matches!(host, "localhost" | "127.0.0.1" | "::1");
    }
    false
}

fn live_frame_preset_size(preset: Option<&str>) -> (f64, f64) {
    match preset.map(str::trim) {
        Some(s) if s.eq_ignore_ascii_case("ipad") || s.eq_ignore_ascii_case("tablet") => {
            (820.0, 1180.0)
        }
        Some(s) if s.eq_ignore_ascii_case("desktop") => (1280.0, 800.0),
        _ => (390.0, 844.0),
    }
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "finite and clamped 120..=4096"
)]
#[expect(clippy::cast_sign_loss, reason = "finite and clamped >= 120")]
pub(super) fn clamp_viewport_dim(v: f64) -> u32 {
    if !v.is_finite() {
        return 120;
    }
    v.round().clamp(120.0, 4096.0) as u32
}

impl BoardHub {
    /// Create or update an Electron Live App Frame (`bundle_id === "app.frame"`) widget node.
    ///
    /// # Errors
    /// Returns an error if the URL is disallowed, bounds are non-finite, or the board is deleted.
    pub async fn upsert_live_frame(
        &self,
        board_id: &BoardId,
        spec: &LiveFrameUpsertSpec,
    ) -> Result<(NodeId, u64), String> {
        if !is_allowed_live_frame_url(&spec.url) {
            return Err("URL must be https:// or http://localhost|127.0.0.1|[::1]".to_owned());
        }
        if !rect_is_finite(spec.bounds) || spec.bounds.width < 120.0 || spec.bounds.height < 120.0 {
            return Err("invalid live frame bounds (min 120x120)".to_owned());
        }
        let (server_seq, _, (node_id, center)) = self
            .commit_agent_cmd(board_id, |state| {
                let existing = spec
                    .node_id
                    .as_ref()
                    .and_then(|id| state.doc.nodes.get(id).cloned());
                let (node_id, cmd, bounds) = self.build_live_frame_command(existing, spec)?;
                Ok((cmd, (node_id, rect_center(bounds))))
            })
            .await?;
        self.pulse_agent_cursor(
            board_id,
            AgentCursorPulse {
                agent_id: spec.agent_id.as_deref(),
                display_name: None,
                cursor: center,
                tool: "live_frame",
            },
        )
        .await;
        Ok((node_id, server_seq))
    }

    fn build_live_frame_command(
        &self,
        existing: Option<Node>,
        spec: &LiveFrameUpsertSpec,
    ) -> Result<(NodeId, Command, Rect), String> {
        let state_json = json!({
            "url": spec.url.trim(),
            "viewport": {
                "width": clamp_viewport_dim(spec.bounds.width),
                "height": clamp_viewport_dim(spec.bounds.height)
            }
        })
        .to_string();
        let default_title = spec
            .title
            .clone()
            .unwrap_or_else(|| spec.url.trim().to_owned());
        if let Some(mut node) = existing {
            let NodeKind::Widget {
                bundle_id,
                state_json: sj,
                title,
                summary,
                ..
            } = &mut node.kind
            else {
                return Err(format!("node is not a widget: {}", node.id.0));
            };
            if bundle_id != LIVE_APP_FRAME_BUNDLE_ID {
                return Err(format!("widget is not a live app frame: {}", node.id.0));
            }
            *sj = state_json;
            if spec.title.is_some() {
                *title = Some(default_title);
            }
            *summary = Some(spec.url.trim().to_owned());
            node.bounds = spec.bounds;
            let id = node.id.clone();
            let b = node.bounds;
            return Ok((
                id,
                Command::UpdateNodes {
                    nodes: vec![node],
                    agent_turn: spec.agent_turn.clone(),
                },
                b,
            ));
        }
        let id = spec
            .node_id
            .clone()
            .unwrap_or_else(|| self.next_agent_node_id("live-frame"));
        let node = Node {
            id: id.clone(),
            parent: None,
            bounds: spec.bounds,
            rotation_rad: 0.0,
            z_order: format!("z{}", id.0),
            kind: NodeKind::Widget {
                bundle_id: LIVE_APP_FRAME_BUNDLE_ID.to_owned(),
                state_json,
                title: Some(default_title),
                html: None,
                snapshot_data_url: None,
                summary: Some(spec.url.trim().to_owned()),
                error_message: None,
            },
            extra: BTreeMap::new(),
        };
        Ok((
            id,
            Command::CreateNode {
                node,
                agent_turn: spec.agent_turn.clone(),
            },
            spec.bounds,
        ))
    }
}

#[derive(Deserialize)]
struct UpsertLiveFrameArgs {
    board_id: Option<String>,
    node_id: Option<String>,
    url: String,
    title: Option<String>,
    preset: Option<String>,
    #[serde(flatten)]
    bounds: BoundsArgs,
    agent_id: Option<String>,
    agent_turn: Option<String>,
}

pub(super) async fn call_upsert_live_frame(
    args: &Value,
    state: &Arc<AppState>,
) -> Result<Value, String> {
    let parsed: UpsertLiveFrameArgs = parse_args(args)?;
    let board_id = resolve_existing_board_id(parsed.board_id.as_deref(), state).await?;
    if parsed.url.trim().is_empty() {
        return Err("missing `url` argument".to_owned());
    }
    let (pw, ph) = live_frame_preset_size(parsed.preset.as_deref());
    let bounds = parsed.bounds.resolve(pw, ph);
    let (node_id, server_seq) = state
        .hub
        .upsert_live_frame(
            &board_id,
            &LiveFrameUpsertSpec {
                node_id: non_empty_trimmed(parsed.node_id).map(NodeId),
                url: parsed.url.clone(),
                title: parsed.title,
                bounds,
                agent_id: parsed.agent_id,
                agent_turn: to_agent_turn(parsed.agent_turn),
            },
        )
        .await?;
    Ok(json!({
        "board_id": board_id.0,
        "node_id": node_id.0,
        "url": parsed.url,
        "bounds": bounds,
        "server_seq": server_seq
    }))
}
