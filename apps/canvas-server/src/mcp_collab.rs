//! Slice 9 real-time AI peer co-presence, anchored spatial critiques, and Live App Frame MCP tools.

use crate::AppState;
use crate::hub::{BoardHub, BoardRoom, finish_agent_outcome};
use crate::mcp::{opt_str, parse_agent_turn, resolve_existing_mcp_board_id};
use crate::share::now_unix_secs;
use canvas_engine::resolve_command;
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    AgentTurnId, BoardId, CardStyle, ClientId, ClientKind, Command, ConnectorCap,
    ConnectorEndpoint, Node, NodeId, NodeKind, PeerPresence, deterministic_peer_hue,
};
use canvas_sync::Utf16Splice;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::Ordering;

const DEFAULT_AGENT_PRESENCE_TTL_SECS: u64 = 45;
const MIN_AGENT_PRESENCE_TTL_SECS: u64 = 5;
const MAX_AGENT_PRESENCE_TTL_SECS: u64 = 300;
const LIVE_APP_FRAME_BUNDLE_ID: &str = "app.frame";

#[derive(Debug, Clone)]
pub struct AgentPresenceSpec {
    pub agent_id: String,
    pub display_name: Option<String>,
    pub cursor: Option<Vec2>,
    pub tool: Option<String>,
    pub visible: bool,
    pub ttl_secs: Option<u64>,
}

struct AgentCursorPulse<'a> {
    agent_id: Option<&'a str>,
    display_name: Option<&'a str>,
    cursor: Vec2,
    tool: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CritiqueSeverity {
    Info,
    Warn,
    Error,
}

impl CritiqueSeverity {
    fn parse(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            Some(s) if s.eq_ignore_ascii_case("error") || s.eq_ignore_ascii_case("critical") => {
                Self::Error
            }
            Some(s) if s.eq_ignore_ascii_case("warn") || s.eq_ignore_ascii_case("warning") => {
                Self::Warn
            }
            _ => Self::Info,
        }
    }

    const fn as_str(self) -> &'static str {
        match self {
            Self::Info => "info",
            Self::Warn => "warn",
            Self::Error => "error",
        }
    }

    const fn label(self) -> &'static str {
        match self {
            Self::Info => "Note",
            Self::Warn => "Warning",
            Self::Error => "Issue",
        }
    }

    const fn card_fill(self) -> Oklch {
        match self {
            Self::Info => Oklch::new(0.96, 0.025, 240.0, 1.0),
            Self::Warn => Oklch::new(0.96, 0.045, 82.0, 1.0),
            Self::Error => Oklch::new(0.95, 0.045, 25.0, 1.0),
        }
    }

    const fn connector_color(self) -> Oklch {
        match self {
            Self::Info => Oklch::new(0.55, 0.14, 245.0, 1.0),
            Self::Warn => Oklch::new(0.62, 0.16, 70.0, 1.0),
            Self::Error => Oklch::new(0.56, 0.20, 25.0, 1.0),
        }
    }
}

#[derive(Debug, Clone)]
pub struct SpatialCritiqueSpec {
    pub body: String,
    pub severity: CritiqueSeverity,
    pub target_node_id: Option<NodeId>,
    pub pos: Option<Vec2>,
    pub anchor: Option<Vec2>,
    pub author: String,
    pub agent_id: Option<String>,
    pub agent_turn: AgentTurnId,
}

#[derive(Debug, Clone)]
pub struct SpatialCritiqueOutcome {
    pub node_id: NodeId,
    pub connector_id: Option<NodeId>,
    pub bounds: Rect,
    pub agent_turn: AgentTurnId,
    pub server_seq: u64,
}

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

fn rect_is_finite(r: Rect) -> bool {
    r.x.is_finite() && r.y.is_finite() && r.width.is_finite() && r.height.is_finite()
}

fn rect_center(r: Rect) -> Vec2 {
    Vec2::new(r.x + r.width * 0.5, r.y + r.height * 0.5)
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

fn critique_card_height(body: &str) -> f64 {
    let lines = body
        .lines()
        .map(|l| (l.chars().count() / 32) + 1)
        .sum::<usize>()
        .clamp(1, 20);
    let lines_f = f64::from(u32::try_from(lines).unwrap_or(20));
    (lines_f * 22.0 + 60.0).clamp(100.0, 280.0)
}

fn clamp_viewport_dim(v: f64) -> u32 {
    let rounded = v.round().clamp(120.0, 4096.0);
    // Bounded integer in [120, 4096]: string-free exact conversion via u16 range.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    {
        rounded as u32
    }
}

fn pick_critique_bounds(
    nodes: &BTreeMap<NodeId, Node>,
    target: Option<&Node>,
    explicit_pos: Option<Vec2>,
    height: f64,
) -> Rect {
    let width = 280.0;
    let (base_x, mut y) = if let Some(pos) = explicit_pos {
        (pos.x, pos.y)
    } else if let Some(t) = target {
        (t.bounds.x + t.bounds.width + 44.0, t.bounds.y)
    } else {
        (120.0, 120.0)
    };
    // Stack cleanly downward if another critique card already occupies the same slot.
    for _ in 0..16 {
        let candidate = Rect::new(base_x, y, width, height);
        let overlaps = nodes.values().any(|n| {
            n.extra.contains_key("critique")
                && candidate.x < n.bounds.x + n.bounds.width + 8.0
                && candidate.x + candidate.width + 8.0 > n.bounds.x
                && candidate.y < n.bounds.y + n.bounds.height + 8.0
                && candidate.y + candidate.height + 8.0 > n.bounds.y
        });
        if !overlaps {
            return candidate;
        }
        y += height + 16.0;
    }
    Rect::new(base_x, y, width, height)
}

impl BoardHub {
    /// Update or clear an ephemeral AI peer cursor on `board_id` with automatic TTL expiration.
    ///
    /// # Errors
    /// Returns an error if `agent_id` is empty, coordinates are non-finite, or the board is deleted.
    pub async fn set_agent_presence(
        &self,
        board_id: &BoardId,
        spec: &AgentPresenceSpec,
    ) -> Result<usize, String> {
        let clean_id = spec.agent_id.trim();
        if clean_id.is_empty() || clean_id.len() > 96 {
            return Err("invalid `agent_id`".to_owned());
        }
        if let Some(pos) = spec.cursor
            && !pos.is_finite()
        {
            return Err("non-finite cursor coordinates".to_owned());
        }
        let room = self.room(board_id).await;
        if room.deleted.load(Ordering::Acquire) {
            return Err("board deleted".to_owned());
        }
        let client_id = ClientId(format!("agent:{clean_id}"));
        let now = now_unix_secs();
        let active_count = {
            let mut peers = room.peers.lock().await;
            let mut expiries = room.agent_peer_expiries.lock().await;
            prune_room_agent_peers(&mut peers, &mut expiries, now);
            if spec.visible {
                let ttl = spec
                    .ttl_secs
                    .unwrap_or(DEFAULT_AGENT_PRESENCE_TTL_SECS)
                    .clamp(MIN_AGENT_PRESENCE_TTL_SECS, MAX_AGENT_PRESENCE_TTL_SECS);
                let display_name = spec
                    .display_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("AI Agent")
                    .to_owned();
                let tool = spec
                    .tool
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("critique")
                    .to_owned();
                let hue = deterministic_peer_hue(&client_id);
                peers.insert(
                    client_id.clone(),
                    PeerPresence {
                        client_id: client_id.clone(),
                        display_name,
                        is_agent: true,
                        client_kind: ClientKind::Agent,
                        cursor: spec.cursor,
                        tool,
                        hue,
                        wet_ink: None,
                        ephemeral: None,
                    },
                );
                expiries.insert(client_id, now.saturating_add(ttl));
            } else {
                peers.remove(&client_id);
                expiries.remove(&client_id);
            }
            peers.len()
        };
        room.broadcast_presence().await;
        Ok(active_count)
    }

    /// Remove expired ephemeral MCP AI peer cursors across all active board rooms.
    pub async fn prune_expired_agent_peers(&self) -> usize {
        let active_rooms: Vec<Arc<BoardRoom>> = {
            let rooms = self.rooms.lock().await;
            rooms.values().cloned().collect()
        };
        let now = now_unix_secs();
        let mut pruned_total = 0_usize;
        for room in active_rooms {
            let removed = {
                let mut peers = room.peers.lock().await;
                let mut expiries = room.agent_peer_expiries.lock().await;
                prune_room_agent_peers(&mut peers, &mut expiries, now)
            };
            if removed > 0 {
                pruned_total = pruned_total.saturating_add(removed);
                room.broadcast_presence().await;
            }
        }
        pruned_total
    }

    /// Create an anchored spatial critique card (+ optional bound arrow connector) atomically under one `agent_turn`.
    ///
    /// # Errors
    /// Returns an error if `body` is empty, `target_node_id` is missing, or the board is deleted.
    pub async fn add_spatial_critique(
        &self,
        board_id: &BoardId,
        spec: &SpatialCritiqueSpec,
    ) -> Result<SpatialCritiqueOutcome, String> {
        let body = spec.body.trim();
        if body.is_empty() {
            return Err("critique `body` must not be empty".to_owned());
        }
        let room = self.room(board_id).await;
        let (outcome, cursor_pos) = self
            .commit_spatial_critique_in_room(board_id, &room, body, spec)
            .await?;
        self.pulse_agent_cursor(
            board_id,
            AgentCursorPulse {
                agent_id: spec.agent_id.as_deref(),
                display_name: Some(&spec.author),
                cursor: cursor_pos,
                tool: "critique",
            },
        )
        .await;
        Ok(outcome)
    }

    async fn commit_spatial_critique_in_room(
        &self,
        board_id: &BoardId,
        room: &BoardRoom,
        body: &str,
        spec: &SpatialCritiqueSpec,
    ) -> Result<(SpatialCritiqueOutcome, Vec2), String> {
        let op_id = self.next_agent_op_id();
        let critique_id = self.next_agent_node_id("critique");
        let text_key = critique_id.0.clone();
        let height = critique_card_height(body);
        let formatted_md = format!(
            "**{} ({})**\n\n{}",
            spec.author,
            spec.severity.label(),
            body
        );

        let (outcome, seq, bounds, connector_id, text_msg, cursor_pos) = {
            let mut state = room.state.lock().await;
            if room.deleted.load(Ordering::Acquire) {
                return Err("board deleted".to_owned());
            }
            let target_node = match &spec.target_node_id {
                Some(tid) => Some(
                    state
                        .doc
                        .nodes
                        .get(tid)
                        .cloned()
                        .ok_or_else(|| format!("target node not found: {}", tid.0))?,
                ),
                None => None,
            };
            let bounds =
                pick_critique_bounds(&state.doc.nodes, target_node.as_ref(), spec.pos, height);
            let (insert, conn_id) =
                self.build_critique_nodes(&critique_id, bounds, target_node.as_ref(), spec);
            let cmd = Command::ReplaceNodes {
                remove: Vec::new(),
                insert,
                agent_turn: Some(spec.agent_turn.clone()),
            };
            let patch =
                resolve_command(&state.doc, &cmd).map_err(|r| format!("rejected: {r:?}"))?;
            let outcome = state.handle_push(op_id, patch);
            self.persist_if_broadcast(board_id, &state, &outcome);
            let text_msg = state.apply_agent_text_splice(
                &text_key,
                &Utf16Splice {
                    utf16_start: 0,
                    utf16_delete_len: 0,
                    insert_text: formatted_md,
                },
                Some(spec.agent_turn.clone()),
            );
            if text_msg.is_some()
                && let Err(err) = self.store.persist_text_snapshot(&state)
            {
                eprintln!("[canvas-server] persist critique text error: {err}");
            }
            let focus_pos = target_node
                .as_ref()
                .map_or_else(|| rect_center(bounds), |t| rect_center(t.bounds));
            (
                outcome,
                state.server_seq,
                bounds,
                conn_id,
                text_msg,
                focus_pos,
            )
        };

        let server_seq = finish_agent_outcome(room, outcome, seq)?;
        if let Some(msg) = text_msg {
            room.broadcast(&msg);
        }
        Ok((
            SpatialCritiqueOutcome {
                node_id: critique_id,
                connector_id,
                bounds,
                agent_turn: spec.agent_turn.clone(),
                server_seq,
            },
            cursor_pos,
        ))
    }

    fn build_critique_nodes(
        &self,
        critique_id: &NodeId,
        bounds: Rect,
        target_node: Option<&Node>,
        spec: &SpatialCritiqueSpec,
    ) -> (Vec<Node>, Option<NodeId>) {
        let mut extra = BTreeMap::new();
        extra.insert(
            "critique".to_owned(),
            json!({
                "severity": spec.severity.as_str(),
                "author": spec.author,
                "target_node_id": spec.target_node_id.as_ref().map(|id| id.0.as_str()),
                "resolved": false
            }),
        );
        let critique_card = Node {
            id: critique_id.clone(),
            parent: None,
            bounds,
            rotation_rad: 0.0,
            z_order: format!("z{}", critique_id.0),
            kind: NodeKind::Card {
                text_key: critique_id.0.clone(),
                fill: spec.severity.card_fill(),
                style: CardStyle::default(),
            },
            extra,
        };
        let mut insert = vec![critique_card];
        let mut conn_id = None;
        if let Some(target) = target_node {
            let cid = self.next_agent_node_id("critique-link");
            let end = (
                ConnectorEndpoint::Bound {
                    node_id: target.id.clone(),
                    anchor: Vec2::new(1.0, 0.5),
                },
                target.bounds,
            );
            insert.push(build_critique_connector(
                &cid,
                (critique_id, bounds),
                end,
                spec.severity,
            ));
            conn_id = Some(cid);
        } else if let Some(anchor) = spec.anchor
            && anchor.is_finite()
        {
            let cid = self.next_agent_node_id("critique-link");
            let end = (
                ConnectorEndpoint::Free { pos: anchor },
                Rect::new(anchor.x, anchor.y, 1.0, 1.0),
            );
            insert.push(build_critique_connector(
                &cid,
                (critique_id, bounds),
                end,
                spec.severity,
            ));
            conn_id = Some(cid);
        }
        (insert, conn_id)
    }

    async fn pulse_agent_cursor(&self, board_id: &BoardId, pulse: AgentCursorPulse<'_>) {
        let Some(id) = pulse.agent_id else {
            return;
        };
        let _ = self
            .set_agent_presence(
                board_id,
                &AgentPresenceSpec {
                    agent_id: id.to_owned(),
                    display_name: pulse.display_name.map(str::to_owned),
                    cursor: Some(pulse.cursor),
                    tool: Some(pulse.tool.to_owned()),
                    visible: true,
                    ttl_secs: None,
                },
            )
            .await;
    }

    /// Resolve/remove a spatial critique card (and any connector anchored to it) atomically.
    ///
    /// # Errors
    /// Returns an error if the critique node does not exist or the board is deleted.
    pub async fn resolve_spatial_critique(
        &self,
        board_id: &BoardId,
        node_id: &NodeId,
        agent_turn: Option<AgentTurnId>,
    ) -> Result<u64, String> {
        let room = self.room(board_id).await;
        let op_id = self.next_agent_op_id();
        let (outcome, seq) = {
            let mut state = room.state.lock().await;
            if room.deleted.load(Ordering::Acquire) {
                return Err("board deleted".to_owned());
            }
            if !state.doc.nodes.contains_key(node_id) {
                return Err(format!("critique node not found: {}", node_id.0));
            }
            let mut ids = vec![node_id.clone()];
            for candidate in state.doc.nodes.values() {
                if let NodeKind::Connector { start, end, .. } = &candidate.kind
                    && (start.bound_node_id() == Some(node_id)
                        || end.bound_node_id() == Some(node_id))
                {
                    ids.push(candidate.id.clone());
                }
            }
            let cmd = Command::DeleteNodes { ids, agent_turn };
            let patch =
                resolve_command(&state.doc, &cmd).map_err(|r| format!("rejected: {r:?}"))?;
            let outcome = state.handle_push(op_id, patch);
            self.persist_if_broadcast(board_id, &state, &outcome);
            (outcome, state.server_seq)
        };
        finish_agent_outcome(&room, outcome, seq)
    }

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
        let room = self.room(board_id).await;
        let op_id = self.next_agent_op_id();
        let (node_id, outcome, seq, center) = {
            let mut state = room.state.lock().await;
            if room.deleted.load(Ordering::Acquire) {
                return Err("board deleted".to_owned());
            }
            let existing = spec
                .node_id
                .as_ref()
                .and_then(|id| state.doc.nodes.get(id).cloned());
            let (node_id, cmd, bounds) = self.build_live_frame_command(existing, spec)?;
            let patch =
                resolve_command(&state.doc, &cmd).map_err(|r| format!("rejected: {r:?}"))?;
            let outcome = state.handle_push(op_id, patch);
            self.persist_if_broadcast(board_id, &state, &outcome);
            (node_id, outcome, state.server_seq, rect_center(bounds))
        };

        let server_seq = finish_agent_outcome(&room, outcome, seq)?;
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

fn build_critique_connector(
    id: &NodeId,
    critique: (&NodeId, Rect),
    end: (ConnectorEndpoint, Rect),
    severity: CritiqueSeverity,
) -> Node {
    let (critique_id, critique_bounds) = critique;
    let (end_ep, target_bounds) = end;
    let min_x = critique_bounds.x.min(target_bounds.x);
    let min_y = critique_bounds.y.min(target_bounds.y);
    let max_x =
        (critique_bounds.x + critique_bounds.width).max(target_bounds.x + target_bounds.width);
    let max_y =
        (critique_bounds.y + critique_bounds.height).max(target_bounds.y + target_bounds.height);
    Node {
        id: id.clone(),
        parent: None,
        bounds: Rect::new(
            min_x,
            min_y,
            (max_x - min_x).max(1.0),
            (max_y - min_y).max(1.0),
        ),
        rotation_rad: 0.0,
        z_order: format!("z{}", id.0),
        kind: NodeKind::Connector {
            start: ConnectorEndpoint::Bound {
                node_id: critique_id.clone(),
                anchor: Vec2::new(0.0, 0.5),
            },
            end: end_ep,
            color: severity.connector_color(),
            width: 2.0,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
            label: None,
        },
        extra: BTreeMap::new(),
    }
}

pub(crate) async fn dispatch_collab_tool(
    name: &str,
    args: &Value,
    state: &Arc<AppState>,
) -> Result<Value, String> {
    match name {
        "canvas_set_agent_presence" => call_set_agent_presence(args, state).await,
        "canvas_add_critique" => call_add_critique(args, state).await,
        "canvas_resolve_critique" => call_resolve_critique(args, state).await,
        "canvas_upsert_live_frame" => call_upsert_live_frame(args, state).await,
        _ => Err(format!("unknown tool: {name}")),
    }
}

fn prune_room_agent_peers(
    peers: &mut BTreeMap<ClientId, PeerPresence>,
    expiries: &mut BTreeMap<ClientId, u64>,
    now_secs: u64,
) -> usize {
    let expired: Vec<ClientId> = expiries
        .iter()
        .filter(|(_, exp)| **exp <= now_secs)
        .map(|(id, _)| id.clone())
        .collect();
    let count = expired.len();
    for id in expired {
        expiries.remove(&id);
        peers.remove(&id);
    }
    count
}

pub(crate) async fn call_set_agent_presence(
    args: &Value,
    state: &Arc<AppState>,
) -> Result<Value, String> {
    let board_id = resolve_existing_mcp_board_id(args, state).await?;
    let agent_id = opt_str(args, "agent_id")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "default".to_owned());
    let visible = args.get("visible").and_then(Value::as_bool).unwrap_or(true);
    let cursor = match (
        args.get("x").and_then(Value::as_f64),
        args.get("y").and_then(Value::as_f64),
    ) {
        (Some(x), Some(y)) => Some(Vec2::new(x, y)),
        _ => None,
    };
    let spec = AgentPresenceSpec {
        agent_id: agent_id.clone(),
        display_name: opt_str(args, "display_name"),
        cursor,
        tool: opt_str(args, "tool"),
        visible,
        ttl_secs: args.get("ttl_secs").and_then(Value::as_u64),
    };
    let active_peers = state.hub.set_agent_presence(&board_id, &spec).await?;
    Ok(json!({
        "board_id": board_id.0,
        "agent_id": agent_id,
        "visible": visible,
        "active_peers": active_peers
    }))
}

pub(crate) async fn call_add_critique(
    args: &Value,
    state: &Arc<AppState>,
) -> Result<Value, String> {
    let board_id = resolve_existing_mcp_board_id(args, state).await?;
    let body = opt_str(args, "body")
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "missing `body` argument".to_owned())?;
    let severity = CritiqueSeverity::parse(args.get("severity").and_then(Value::as_str));
    let target_node_id = opt_str(args, "target_node_id")
        .filter(|s| !s.trim().is_empty())
        .map(NodeId);
    let pos = match (
        args.get("x").and_then(Value::as_f64),
        args.get("y").and_then(Value::as_f64),
    ) {
        (Some(x), Some(y)) => Some(Vec2::new(x, y)),
        _ => None,
    };
    let anchor = match (
        args.get("anchor_x").and_then(Value::as_f64),
        args.get("anchor_y").and_then(Value::as_f64),
    ) {
        (Some(x), Some(y)) => Some(Vec2::new(x, y)),
        _ => None,
    };
    let author = opt_str(args, "author")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "AI Critique".to_owned());
    let agent_turn = parse_agent_turn(args)
        .unwrap_or_else(|| AgentTurnId(state.hub.next_agent_node_id("turn").0));
    let out = state
        .hub
        .add_spatial_critique(
            &board_id,
            &SpatialCritiqueSpec {
                body,
                severity,
                target_node_id,
                pos,
                anchor,
                author,
                agent_id: opt_str(args, "agent_id"),
                agent_turn,
            },
        )
        .await?;
    Ok(json!({
        "board_id": board_id.0,
        "node_id": out.node_id.0,
        "connector_id": out.connector_id.map(|id| id.0),
        "bounds": out.bounds,
        "agent_turn": out.agent_turn.0,
        "server_seq": out.server_seq
    }))
}

pub(crate) async fn call_resolve_critique(
    args: &Value,
    state: &Arc<AppState>,
) -> Result<Value, String> {
    let board_id = resolve_existing_mcp_board_id(args, state).await?;
    let node_id = opt_str(args, "node_id")
        .filter(|s| !s.trim().is_empty())
        .map(NodeId)
        .ok_or_else(|| "missing `node_id` argument".to_owned())?;
    let server_seq = state
        .hub
        .resolve_spatial_critique(&board_id, &node_id, parse_agent_turn(args))
        .await?;
    Ok(json!({
        "board_id": board_id.0,
        "resolved_node_id": node_id.0,
        "server_seq": server_seq
    }))
}

pub(crate) async fn call_upsert_live_frame(
    args: &Value,
    state: &Arc<AppState>,
) -> Result<Value, String> {
    let board_id = resolve_existing_mcp_board_id(args, state).await?;
    let url = opt_str(args, "url")
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "missing `url` argument".to_owned())?;
    let bounds = if let Some(b) = args.get("bounds") {
        serde_json::from_value::<Rect>(b.clone()).map_err(|e| format!("invalid `bounds`: {e}"))?
    } else {
        let (pw, ph) = live_frame_preset_size(args.get("preset").and_then(Value::as_str));
        let x = args.get("x").and_then(Value::as_f64).unwrap_or(100.0);
        let y = args.get("y").and_then(Value::as_f64).unwrap_or(100.0);
        let width = args.get("width").and_then(Value::as_f64).unwrap_or(pw);
        let height = args.get("height").and_then(Value::as_f64).unwrap_or(ph);
        Rect::new(x, y, width, height)
    };
    let (node_id, server_seq) = state
        .hub
        .upsert_live_frame(
            &board_id,
            &LiveFrameUpsertSpec {
                node_id: opt_str(args, "node_id")
                    .filter(|s| !s.trim().is_empty())
                    .map(NodeId),
                url: url.clone(),
                title: opt_str(args, "title"),
                bounds,
                agent_id: opt_str(args, "agent_id"),
                agent_turn: parse_agent_turn(args),
            },
        )
        .await?;
    Ok(json!({
        "board_id": board_id.0,
        "node_id": node_id.0,
        "url": url,
        "bounds": bounds,
        "server_seq": server_seq
    }))
}

pub(crate) fn collab_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "canvas_set_agent_presence",
            "description": "Show, move, or clear a live AI peer cursor and avatar on the board (auto-expires after TTL).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "agent_id": { "type": "string", "default": "default" },
                    "display_name": { "type": "string", "default": "AI Agent" },
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "tool": { "type": "string", "default": "critique" },
                    "visible": { "type": "boolean", "default": true },
                    "ttl_secs": { "type": "integer", "minimum": 5, "maximum": 300 }
                }
            }
        }),
        json!({
            "name": "canvas_add_critique",
            "description": "Attach a spatial critique callout (card + bound arrow connector) to a target node or coordinate under one undoable agent_turn.",
            "inputSchema": {
                "type": "object",
                "required": ["body"],
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "body": { "type": "string" },
                    "severity": { "type": "string", "enum": ["info", "warn", "error"], "default": "info" },
                    "target_node_id": { "type": "string" },
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "anchor_x": { "type": "number" },
                    "anchor_y": { "type": "number" },
                    "author": { "type": "string", "default": "AI Critique" },
                    "agent_id": { "type": "string" },
                    "agent_turn": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "canvas_resolve_critique",
            "description": "Resolve and remove a spatial critique card along with its anchor connector.",
            "inputSchema": {
                "type": "object",
                "required": ["node_id"],
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "node_id": { "type": "string" },
                    "agent_turn": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "canvas_upsert_live_frame",
            "description": "Create or update an Electron Live App Frame (bundle_id=app.frame) pointing at a local dev server (http://localhost|127.0.0.1) or https:// URL with optional phone/ipad/desktop preset.",
            "inputSchema": {
                "type": "object",
                "required": ["url"],
                "properties": {
                    "board_id": { "type": "string", "default": "home" },
                    "node_id": { "type": "string" },
                    "url": { "type": "string" },
                    "title": { "type": "string" },
                    "preset": { "type": "string", "enum": ["phone", "ipad", "desktop"] },
                    "bounds": { "type": "object" },
                    "agent_id": { "type": "string" },
                    "agent_turn": { "type": "string" }
                }
            }
        }),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::BoardStore;
    use canvas_sync::TextCrdt;

    fn temp_sqlite_path(tag: &str) -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        std::env::temp_dir().join(format!("canvas-collab-{tag}-{nanos}.sqlite"))
    }

    #[test]
    fn live_frame_url_allowlist_blocks_unsafe_and_non_loopback_http() {
        assert!(is_allowed_live_frame_url("http://localhost:5175"));
        assert!(is_allowed_live_frame_url("http://127.0.0.1:3000/app"));
        assert!(is_allowed_live_frame_url("http://[::1]:8080/"));
        assert!(is_allowed_live_frame_url("https://canvas-dev.example.test"));
        assert!(!is_allowed_live_frame_url("http://example.com"));
        assert!(!is_allowed_live_frame_url("file:///etc/passwd"));
        assert!(!is_allowed_live_frame_url("javascript:alert(1)"));
        assert!(!is_allowed_live_frame_url("https://user@example.com"));
    }

    async fn seed_frame_and_critique(
        hub: &BoardHub,
        board: &BoardId,
    ) -> (NodeId, SpatialCritiqueOutcome) {
        let (frame_id, _) = hub
            .upsert_live_frame(
                board,
                &LiveFrameUpsertSpec {
                    node_id: None,
                    url: "http://localhost:5175".to_owned(),
                    title: Some("Local Preview".to_owned()),
                    bounds: Rect::new(100.0, 100.0, 390.0, 844.0),
                    agent_id: Some("critic-1".to_owned()),
                    agent_turn: Some(AgentTurnId("turn-frame".to_owned())),
                },
            )
            .await
            .unwrap();
        let critique = hub
            .add_spatial_critique(
                board,
                &SpatialCritiqueSpec {
                    body: "Header text overflows by 12px on 390px viewport.".to_owned(),
                    severity: CritiqueSeverity::Warn,
                    target_node_id: Some(frame_id.clone()),
                    pos: None,
                    anchor: None,
                    author: "Design Critic".to_owned(),
                    agent_id: Some("critic-1".to_owned()),
                    agent_turn: AgentTurnId("turn-critique-1".to_owned()),
                },
            )
            .await
            .unwrap();
        (frame_id, critique)
    }

    #[tokio::test]
    async fn agent_presence_live_frame_and_critique_atomic_undo() {
        let db_path = temp_sqlite_path("atomic-undo");
        let store = Arc::new(BoardStore::open(&db_path).unwrap());
        let hub = BoardHub::new(store);
        let board = BoardId("home".to_owned());
        hub.bootstrap_default_board(&board).await.unwrap();

        // 1. Live AI peer cursor joins and broadcasts.
        let active = hub
            .set_agent_presence(
                &board,
                &AgentPresenceSpec {
                    agent_id: "critic-1".to_owned(),
                    display_name: Some("Design Critic".to_owned()),
                    cursor: Some(Vec2::new(220.0, 180.0)),
                    tool: Some("critique".to_owned()),
                    visible: true,
                    ttl_secs: Some(60),
                },
            )
            .await
            .unwrap();
        assert_eq!(active, 1);

        // 2-3. Upsert Live App Frame and attach an anchored spatial critique under one agent_turn.
        let (frame_id, critique) = seed_frame_and_critique(&hub, &board).await;
        let connector_id = critique.connector_id.as_ref().unwrap();

        let room = hub.room(&board).await;
        {
            let state = room.state.lock().await;
            assert!(state.doc.nodes.contains_key(&critique.node_id));
            assert!(state.doc.nodes.contains_key(connector_id));
            assert!(
                state
                    .text
                    .get_text(&critique.node_id.0)
                    .contains("Header text overflows")
            );
        }

        // 4. 1-click undo of agent_turn removes BOTH critique card and connector atomically.
        hub.undo_agent_turn(&board, &critique.agent_turn)
            .await
            .unwrap();
        {
            let state = room.state.lock().await;
            assert!(!state.doc.nodes.contains_key(&critique.node_id));
            assert!(!state.doc.nodes.contains_key(connector_id));
            assert!(state.doc.nodes.contains_key(&frame_id));
        }

        // 5. Clearing AI peer presence removes the cursor cleanly.
        let remaining = hub
            .set_agent_presence(
                &board,
                &AgentPresenceSpec {
                    agent_id: "critic-1".to_owned(),
                    display_name: None,
                    cursor: None,
                    tool: None,
                    visible: false,
                    ttl_secs: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(remaining, 0);
    }
}
