use super::presence::AgentCursorPulse;
use super::rect_center;
use crate::AppState;
use crate::hub::{BoardHub, BoardRoom, finish_agent_outcome};
use crate::mcp::{opt_str, parse_agent_turn, resolve_existing_mcp_board_id};
use canvas_engine::resolve_command;
use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{
    AgentTurnId, BoardId, CardStyle, Command, ConnectorCap, ConnectorEndpoint, Node, NodeId,
    NodeKind,
};
use canvas_sync::Utf16Splice;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::Ordering;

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

fn critique_card_height(body: &str) -> f64 {
    let lines = body
        .lines()
        .map(|l| (l.chars().count() / 32) + 1)
        .sum::<usize>()
        .clamp(1, 20);
    let lines_f = f64::from(u32::try_from(lines).unwrap_or(20));
    (lines_f * 22.0 + 60.0).clamp(100.0, 280.0)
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
                style: CardStyle::card(),
            },
            extra,
        };
        let mut insert = vec![critique_card];
        let mut conn_id = None;
        if let Some(target) = target_node {
            let cid = self.next_agent_node_id("critique-link");
            let end = (
                ConnectorEndpoint::bound_fixed(target.id.clone(), Vec2::new(1.0, 0.5)),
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
            start: ConnectorEndpoint::bound_fixed(critique_id.clone(), Vec2::new(0.0, 0.5)),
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

pub(super) async fn call_add_critique(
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

pub(super) async fn call_resolve_critique(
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
