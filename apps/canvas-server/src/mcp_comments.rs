use super::presence::AgentCursorPulse;
use super::{non_empty_trimmed, parse_board_args, to_agent_turn};
use crate::AppState;
use crate::hub::BoardHub;
use canvas_engine::resolve_comment_world_pos_doc;
use canvas_math::{Rect, Vec2};
use canvas_schema::{
    AgentTurnId, BoardId, ClientId, Command, CommentAnchor, CommentMessage, CommentThread,
    MAX_COMMENT_BODY_BYTES, MAX_COMMENT_MESSAGES, Node, NodeId, NodeKind,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

fn validate_comment_body(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("comment `body` must not be empty".to_owned());
    }
    if trimmed.len() > MAX_COMMENT_BODY_BYTES {
        return Err(format!(
            "comment `body` exceeds {MAX_COMMENT_BODY_BYTES} bytes"
        ));
    }
    Ok(trimmed.to_owned())
}

#[derive(Deserialize)]
struct ListCommentsArgs {
    status: Option<String>,
}

#[derive(Deserialize)]
struct AddCommentArgs {
    body: String,
    target_node_id: Option<String>,
    x: Option<f64>,
    y: Option<f64>,
    u: Option<f64>,
    v: Option<f64>,
    author: Option<String>,
    agent_id: Option<String>,
    agent_turn: Option<String>,
}

#[derive(Deserialize)]
struct ReplyCommentArgs {
    node_id: String,
    body: String,
    author: Option<String>,
    agent_id: Option<String>,
    agent_turn: Option<String>,
}

#[derive(Deserialize)]
struct ResolveCommentArgs {
    node_id: String,
    resolved: Option<bool>,
    author: Option<String>,
    agent_turn: Option<String>,
}

impl BoardHub {
    /// Read all comment threads on a board with resolved live world positions.
    pub async fn list_board_comments(
        &self,
        board_id: &BoardId,
        status_filter: Option<&str>,
    ) -> (u64, usize, usize, Vec<Value>) {
        let room = self.room(board_id).await;
        let state = room.state.lock().await;
        let mode = status_filter.unwrap_or("all");
        let mut open_count = 0usize;
        let mut resolved_count = 0usize;
        let mut threads: Vec<(i64, String, Value)> = Vec::new();

        for node in state.doc.nodes.values() {
            let NodeKind::Comment(thread) = &node.kind else {
                continue;
            };
            if thread.resolved {
                resolved_count = resolved_count.saturating_add(1);
            } else {
                open_count = open_count.saturating_add(1);
            }
            match mode {
                "open" if thread.resolved => continue,
                "resolved" if !thread.resolved => continue,
                _ => {}
            }
            let pos = resolve_comment_world_pos_doc(&state.doc, node, thread);
            let updated_at_ms = thread
                .messages
                .iter()
                .map(|m| m.edited_at_ms.unwrap_or(m.created_at_ms))
                .chain(thread.resolved_at_ms)
                .max()
                .unwrap_or(0);
            threads.push((
                updated_at_ms,
                node.id.0.clone(),
                json!({
                    "node_id": node.id.0,
                    "anchor": thread.anchor,
                    "world_x": pos.x,
                    "world_y": pos.y,
                    "resolved": thread.resolved,
                    "resolved_by": thread.resolved_by,
                    "resolved_at_ms": thread.resolved_at_ms,
                    "messages": thread.messages,
                }),
            ));
        }
        threads.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        let list = threads.into_iter().map(|(_, _, v)| v).collect();
        (state.server_seq, open_count, resolved_count, list)
    }
}

pub(super) async fn call_list_comments(
    args: &Value,
    state: &Arc<AppState>,
) -> Result<Value, String> {
    let (board_id, parsed) = parse_board_args::<ListCommentsArgs>(args, state).await?;
    let (server_seq, open_count, resolved_count, comments) = state
        .hub
        .list_board_comments(&board_id, parsed.status.as_deref())
        .await;
    Ok(json!({
        "board_id": board_id.0,
        "server_seq": server_seq,
        "open_count": open_count,
        "resolved_count": resolved_count,
        "comments": comments
    }))
}

pub(super) async fn call_add_comment(args: &Value, state: &Arc<AppState>) -> Result<Value, String> {
    let (board_id, parsed) = parse_board_args::<AddCommentArgs>(args, state).await?;
    let body = validate_comment_body(&parsed.body)?;
    let author_name = non_empty_trimmed(parsed.author).unwrap_or_else(|| "AI Agent".to_owned());
    let author_id = ClientId(format!(
        "agent:{}",
        parsed.agent_id.as_deref().unwrap_or("default")
    ));
    let agent_turn = to_agent_turn(parsed.agent_turn)
        .unwrap_or_else(|| AgentTurnId(state.hub.next_agent_node_id("turn").0));
    let comment_id = state.hub.next_agent_node_id("comment");
    let msg_id = state.hub.next_agent_node_id("msg").0;
    let now_ms = now_unix_ms();
    let target_id = non_empty_trimmed(parsed.target_node_id).map(NodeId);

    let (server_seq, _, world_pos) = state
        .hub
        .commit_agent_cmd(&board_id, |room_state| {
            let (anchor, world_pos) = if let Some(tid) = &target_id {
                let target = room_state
                    .doc
                    .nodes
                    .get(tid)
                    .filter(|n| !n.is_comment())
                    .ok_or_else(|| format!("target node not found: {}", tid.0))?;
                let u = parsed.u.unwrap_or(0.85).clamp(0.0, 1.0);
                let v = parsed.v.unwrap_or(0.15).clamp(0.0, 1.0);
                let anchor = CommentAnchor::Node {
                    node_id: tid.clone(),
                    offset: Vec2::new(u, v),
                };
                let fallback = Vec2::new(
                    target.bounds.x + target.bounds.width * u,
                    target.bounds.y + target.bounds.height * v,
                );
                let pos = anchor.resolve_world_pos_rotated(
                    Some(target.bounds),
                    target.rotation_rad,
                    fallback,
                );
                (anchor, pos)
            } else {
                let x = parsed.x.unwrap_or(160.0);
                let y = parsed.y.unwrap_or(160.0);
                if !x.is_finite() || !y.is_finite() {
                    return Err("comment coordinates must be finite".to_owned());
                }
                let pos = Vec2::new(x, y);
                (CommentAnchor::World { pos }, pos)
            };

            let thread = CommentThread {
                anchor,
                anchor_rev: 0,
                messages: vec![CommentMessage {
                    id: msg_id.clone(),
                    author_id: author_id.clone(),
                    author_name: author_name.clone(),
                    body: body.clone(),
                    created_at_ms: now_ms,
                    edited_at_ms: None,
                    body_rev: 0,
                    reactions: BTreeMap::new(),
                    reactions_rev: 0,
                    reaction_revs: BTreeMap::new(),
                }],
                deleted_message_ids: BTreeSet::new(),
                resolved: false,
                resolved_by: None,
                resolved_at_ms: None,
                resolved_rev: 0,
            };
            let node = Node::new(
                comment_id.clone(),
                Rect::new(world_pos.x, world_pos.y, 0.0, 0.0),
                format!("z{}", comment_id.0),
                NodeKind::Comment(thread),
            );
            Ok((
                Command::create(node).with_agent_turn(Some(agent_turn.clone())),
                world_pos,
            ))
        })
        .await?;

    state
        .hub
        .pulse_agent_cursor(
            &board_id,
            AgentCursorPulse {
                agent_id: parsed.agent_id.as_deref(),
                display_name: Some(&author_name),
                cursor: world_pos,
                tool: "comment",
            },
        )
        .await;

    Ok(json!({
        "board_id": board_id.0,
        "node_id": comment_id.0,
        "message_id": msg_id,
        "world_x": world_pos.x,
        "world_y": world_pos.y,
        "agent_turn": agent_turn.0,
        "server_seq": server_seq
    }))
}

pub(super) async fn call_reply_comment(
    args: &Value,
    state: &Arc<AppState>,
) -> Result<Value, String> {
    let (board_id, parsed) = parse_board_args::<ReplyCommentArgs>(args, state).await?;
    if parsed.node_id.trim().is_empty() {
        return Err("missing `node_id` argument".to_owned());
    }
    let body = validate_comment_body(&parsed.body)?;
    let author_name = non_empty_trimmed(parsed.author).unwrap_or_else(|| "AI Agent".to_owned());
    let author_id = ClientId(format!(
        "agent:{}",
        parsed.agent_id.as_deref().unwrap_or("default")
    ));
    let agent_turn = to_agent_turn(parsed.agent_turn)
        .unwrap_or_else(|| AgentTurnId(state.hub.next_agent_node_id("turn").0));
    let node_id = NodeId(parsed.node_id);
    let msg_id = state.hub.next_agent_node_id("msg").0;
    let now_ms = now_unix_ms();

    let (server_seq, _, world_pos) = state
        .hub
        .commit_agent_cmd(&board_id, |room_state| {
            let mut next = room_state
                .doc
                .nodes
                .get(&node_id)
                .cloned()
                .ok_or_else(|| format!("comment thread not found: {}", node_id.0))?;
            let world_pos = {
                let NodeKind::Comment(thread) = &next.kind else {
                    return Err(format!("node {} is not a comment thread", node_id.0));
                };
                resolve_comment_world_pos_doc(&room_state.doc, &next, thread)
            };
            let NodeKind::Comment(thread) = &mut next.kind else {
                return Err(format!("node {} is not a comment thread", node_id.0));
            };
            if thread.messages.len() >= MAX_COMMENT_MESSAGES {
                return Err("comment thread reached maximum message limit".to_owned());
            }
            thread.messages.push(CommentMessage {
                id: msg_id.clone(),
                author_id: author_id.clone(),
                author_name: author_name.clone(),
                body: body.clone(),
                created_at_ms: now_ms,
                edited_at_ms: None,
                body_rev: 0,
                reactions: BTreeMap::new(),
                reactions_rev: 0,
                reaction_revs: BTreeMap::new(),
            });
            Ok((
                Command::update(vec![next]).with_agent_turn(Some(agent_turn.clone())),
                world_pos,
            ))
        })
        .await?;

    state
        .hub
        .pulse_agent_cursor(
            &board_id,
            AgentCursorPulse {
                agent_id: parsed.agent_id.as_deref(),
                display_name: Some(&author_name),
                cursor: world_pos,
                tool: "comment",
            },
        )
        .await;

    Ok(json!({
        "board_id": board_id.0,
        "node_id": node_id.0,
        "message_id": msg_id,
        "agent_turn": agent_turn.0,
        "server_seq": server_seq
    }))
}

pub(super) async fn call_resolve_comment(
    args: &Value,
    state: &Arc<AppState>,
) -> Result<Value, String> {
    let (board_id, parsed) = parse_board_args::<ResolveCommentArgs>(args, state).await?;
    if parsed.node_id.trim().is_empty() {
        return Err("missing `node_id` argument".to_owned());
    }
    let resolved = parsed.resolved.unwrap_or(true);
    let author_name = non_empty_trimmed(parsed.author).unwrap_or_else(|| "AI Agent".to_owned());
    let agent_turn = to_agent_turn(parsed.agent_turn);
    let node_id = NodeId(parsed.node_id);
    let now_ms = now_unix_ms();

    let (server_seq, _, ()) = state
        .hub
        .commit_agent_cmd(&board_id, |room_state| {
            let mut next = room_state
                .doc
                .nodes
                .get(&node_id)
                .cloned()
                .ok_or_else(|| format!("comment thread not found: {}", node_id.0))?;
            let NodeKind::Comment(thread) = &mut next.kind else {
                return Err(format!("node {} is not a comment thread", node_id.0));
            };
            thread.resolved = resolved;
            thread.resolved_by = resolved.then(|| author_name.clone());
            thread.resolved_at_ms = resolved.then_some(now_ms);
            thread.resolved_rev = thread.resolved_rev.saturating_add(1);
            Ok((Command::update(vec![next]).with_agent_turn(agent_turn), ()))
        })
        .await?;

    Ok(json!({
        "board_id": board_id.0,
        "node_id": node_id.0,
        "resolved": resolved,
        "server_seq": server_seq
    }))
}
