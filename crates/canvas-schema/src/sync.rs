use crate::{AgentTurnId, AtomicPatch, BoardId, InkStroke, Node, NodeOp};
use canvas_math::Vec2;
use serde::{Deserialize, Serialize};

/// Globally unique identifier for a connected client session (Web, iPad, or AI peer).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct ClientId(pub String);

/// Globally unique, monotonic operation identifier for idempotent sync deduplication.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct OpId {
    pub client: ClientId,
    pub seq: u64,
}

/// Client platform or actor kind rendered as a leading icon inside remote cursor pills.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClientKind {
    #[default]
    Web,
    Ipad,
    Desktop,
    Agent,
    Guest,
}

impl ClientKind {
    #[must_use]
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "ipad" => Self::Ipad,
            "desktop" => Self::Desktop,
            "agent" => Self::Agent,
            "guest" => Self::Guest,
            _ => Self::Web,
        }
    }
}

/// Ephemeral presence state for a connected peer (never persisted to board storage).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PeerPresence {
    pub client_id: ClientId,
    pub display_name: String,
    pub is_agent: bool,
    #[serde(default)]
    pub client_kind: ClientKind,
    pub cursor: Option<Vec2>,
    pub tool: String,
    pub hue: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wet_ink: Option<InkStroke>,
}

/// Messages sent from a client (Web, iPad, or AI peer) to the authoritative sync server.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SyncClientMsg {
    Hello {
        board_id: BoardId,
        client_id: ClientId,
        last_seen_seq: u64,
        display_name: String,
        is_agent: bool,
        #[serde(default)]
        client_kind: ClientKind,
    },
    PushPatch {
        op_id: OpId,
        patch: AtomicPatch,
    },
    Presence {
        cursor: Option<Vec2>,
        tool: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        wet_ink: Option<InkStroke>,
    },
    /// Live binary `Loro` CRDT text delta (base64-encoded) for concurrent card editing.
    TextUpdate {
        update_b64: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent_turn: Option<AgentTurnId>,
    },
}

/// Messages sent from the authoritative sync server to connected clients.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SyncServerMsg {
    Snapshot {
        board_id: BoardId,
        server_seq: u64,
        nodes: Vec<Node>,
        acked_ops: Vec<OpId>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text_snapshot_b64: Option<String>,
    },
    Committed {
        server_seq: u64,
        op_id: OpId,
        ops: Vec<NodeOp>,
        agent_turn: Option<AgentTurnId>,
    },
    /// Broadcast `Loro` CRDT text delta committed on the board.
    TextUpdate {
        server_seq: u64,
        client_id: ClientId,
        update_b64: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent_turn: Option<AgentTurnId>,
    },
    Rejected {
        op_id: OpId,
        reason: String,
    },
    PeerPresence {
        peers: Vec<PeerPresence>,
    },
}

/// Deterministic accent hue (degrees in `[0, 360)`) derived from a `ClientId`.
#[must_use]
#[allow(clippy::cast_precision_loss)]
pub fn deterministic_peer_hue(client_id: &ClientId) -> f32 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in client_id.0.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    ((hash % 360) as f32).clamp(0.0, 359.0)
}
