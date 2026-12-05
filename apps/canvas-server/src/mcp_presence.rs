use crate::AppState;
use crate::hub::{BoardHub, BoardRoom};
use crate::mcp::{non_empty_trimmed, parse_args, resolve_existing_board_id};
use crate::share::now_unix_secs;
use canvas_math::Vec2;
use canvas_schema::{BoardId, ClientId, ClientKind, PeerPresence, deterministic_peer_hue};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::Ordering;

const DEFAULT_AGENT_PRESENCE_TTL_SECS: u64 = 45;
const MIN_AGENT_PRESENCE_TTL_SECS: u64 = 5;
const MAX_AGENT_PRESENCE_TTL_SECS: u64 = 300;

#[derive(Debug, Clone)]
pub struct AgentPresenceSpec {
    pub agent_id: String,
    pub display_name: Option<String>,
    pub cursor: Option<Vec2>,
    pub tool: Option<String>,
    pub visible: bool,
    pub ttl_secs: Option<u64>,
}

pub(super) struct AgentCursorPulse<'a> {
    pub(super) agent_id: Option<&'a str>,
    pub(super) display_name: Option<&'a str>,
    pub(super) cursor: Vec2,
    pub(super) tool: &'a str,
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
                let mut presence =
                    PeerPresence::resting(client_id.clone(), display_name, ClientKind::Agent, hue);
                presence.cursor = spec.cursor;
                presence.tool = tool;
                peers.insert(client_id.clone(), presence);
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

    pub(super) async fn pulse_agent_cursor(&self, board_id: &BoardId, pulse: AgentCursorPulse<'_>) {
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

#[derive(Deserialize)]
struct SetAgentPresenceArgs {
    board_id: Option<String>,
    agent_id: Option<String>,
    display_name: Option<String>,
    x: Option<f64>,
    y: Option<f64>,
    tool: Option<String>,
    #[serde(default = "default_visible")]
    visible: bool,
    ttl_secs: Option<u64>,
}

const fn default_visible() -> bool {
    true
}

pub(super) async fn call_set_agent_presence(
    args: &Value,
    state: &Arc<AppState>,
) -> Result<Value, String> {
    let parsed: SetAgentPresenceArgs = parse_args(args)?;
    let board_id = resolve_existing_board_id(parsed.board_id.as_deref(), state).await?;
    let agent_id = non_empty_trimmed(parsed.agent_id).unwrap_or_else(|| "default".to_owned());
    let cursor = parsed.x.zip(parsed.y).map(|(x, y)| Vec2::new(x, y));
    let spec = AgentPresenceSpec {
        agent_id: agent_id.clone(),
        display_name: parsed.display_name,
        cursor,
        tool: parsed.tool,
        visible: parsed.visible,
        ttl_secs: parsed.ttl_secs,
    };
    let active_peers = state.hub.set_agent_presence(&board_id, &spec).await?;
    Ok(json!({
        "board_id": board_id.0,
        "agent_id": agent_id,
        "visible": parsed.visible,
        "active_peers": active_peers
    }))
}
