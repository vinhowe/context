use crate::{
    AgentTurnId, AtomicPatch, BoardId, ConnectorEndpoint, InkStroke, Node, NodeId, NodeOp,
    TextSizing,
};
use canvas_math::{Rect, Vec2};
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

/// Compact rigid/affine transform delta applied to an existing committed `InkStroke`
/// during remote drags, resizes, or rotations (avoids re-serializing raw point arrays at 30Hz).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct InkLiveTransform {
    pub dx: f64,
    pub dy: f64,
    pub pivot: Vec2,
    pub d_rot: f64,
    pub scale_x: f64,
    pub scale_y: f64,
}

impl InkLiveTransform {
    pub const IDENTITY: Self = Self {
        dx: 0.0,
        dy: 0.0,
        pivot: Vec2::ZERO,
        d_rot: 0.0,
        scale_x: 1.0,
        scale_y: 1.0,
    };

    /// Transform a world-space ink vertex by scaling around `pivot`, rotating by `d_rot`, and translating by `(dx, dy)`.
    #[must_use]
    pub fn transform_point(self, point: Vec2) -> Vec2 {
        let rel = Vec2::new(
            (point.x - self.pivot.x) * self.scale_x,
            (point.y - self.pivot.y) * self.scale_y,
        );
        let rotated = if self.d_rot.abs() < 1e-9 {
            rel
        } else {
            let (sin, cos) = self.d_rot.sin_cos();
            Vec2::new(rel.x * cos - rel.y * sin, rel.x * sin + rel.y * cos)
        };
        Vec2::new(
            self.pivot.x + rotated.x + self.dx,
            self.pivot.y + rotated.y + self.dy,
        )
    }

    #[must_use]
    pub fn is_finite(self) -> bool {
        self.dx.is_finite()
            && self.dy.is_finite()
            && self.pivot.is_finite()
            && self.d_rot.is_finite()
            && self.scale_x.is_finite()
            && self.scale_y.is_finite()
            && self.scale_x > 1e-4
            && self.scale_y > 1e-4
    }
}

/// Compact per-node geometric override emitted during in-flight manipulations.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LiveNodePose {
    pub node_id: NodeId,
    pub bounds: Rect,
    pub rotation_rad: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink_transform: Option<InkLiveTransform>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connector_endpoints: Option<(ConnectorEndpoint, ConnectorEndpoint)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_sizing: Option<TextSizing>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_crop: Option<Rect>,
}

impl LiveNodePose {
    /// Construct a base `LiveNodePose` with no kind-specific overrides.
    #[must_use]
    pub const fn new(node_id: NodeId, bounds: Rect, rotation_rad: f64) -> Self {
        Self {
            node_id,
            bounds,
            rotation_rad,
            ink_transform: None,
            connector_endpoints: None,
            text_sizing: None,
            media_crop: None,
        }
    }
}

/// Kind of rectangular rubber-band creation preview being dragged by a remote peer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DraftRectKind {
    Card,
    Text,
    Section,
}

/// Unified in-flight creation preview rendered ephemerally on remote peers until commit or cancel.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum EphemeralDraft {
    WetInk {
        stroke: InkStroke,
    },
    RectPreview {
        bounds: Rect,
        rect_kind: DraftRectKind,
    },
    ConnectorPreview {
        start: ConnectorEndpoint,
        end: ConnectorEndpoint,
    },
}

/// Unified ephemeral peer overlay carried on ~30Hz presence messages (never persisted to storage).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct EphemeralScene {
    /// Monotonic per-client gesture token for atomic commit handoff.
    #[serde(default)]
    pub gesture_id: u64,
    /// Compact geometric overrides for nodes being dragged, resized, rotated, or rebound.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub poses: Vec<LiveNodePose>,
    /// Optional in-flight creation preview (wet ink, card/text/section rubber-band, or connector).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft: Option<EphemeralDraft>,
    /// Whole-stroke eraser targets currently dimmed while the peer drags the stroke eraser.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dimmed: Vec<NodeId>,
}

impl EphemeralScene {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.poses.is_empty() && self.draft.is_none() && self.dimmed.is_empty()
    }
}

/// Upper bound on selected node IDs carried on ~30Hz ephemeral presence packets.
pub const MAX_PRESENCE_SELECTED_IDS: usize = 64;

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
    pub ephemeral: Option<EphemeralScene>,
    /// Selected node IDs (bounded by `MAX_PRESENCE_SELECTED_IDS`) rendered as peer-colored outlines.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub selected: Vec<NodeId>,
    /// Actively focused node (card text editing, widget/live-frame interaction, or inline label edit).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focused: Option<NodeId>,
}

impl PeerPresence {
    /// Construct a resting `PeerPresence` with empty ephemeral overlays and selection.
    #[must_use]
    pub fn resting(
        client_id: ClientId,
        display_name: String,
        client_kind: ClientKind,
        hue: f32,
    ) -> Self {
        Self {
            client_id,
            display_name,
            is_agent: client_kind == ClientKind::Agent,
            client_kind,
            cursor: None,
            tool: "select".to_owned(),
            hue,
            ephemeral: None,
            selected: Vec::new(),
            focused: None,
        }
    }

    /// Apply an incoming `SyncClientMsg::Presence` update, enforcing `can_write` and selection caps.
    pub fn apply_client_presence(&mut self, msg: SyncClientMsg, can_write: bool) -> bool {
        let SyncClientMsg::Presence {
            cursor,
            tool,
            ephemeral,
            mut selected,
            focused,
        } = msg
        else {
            return false;
        };
        self.cursor = cursor;
        if can_write {
            selected.truncate(MAX_PRESENCE_SELECTED_IDS);
            self.tool = tool;
            self.ephemeral = ephemeral.map(|b| *b);
            self.selected = selected;
            self.focused = focused;
        } else {
            "select".clone_into(&mut self.tool);
            self.ephemeral = None;
            self.selected.clear();
            self.focused = None;
        }
        true
    }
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
        ephemeral: Option<Box<EphemeralScene>>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        selected: Vec<NodeId>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        focused: Option<NodeId>,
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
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
    /// Current board metadata (display title), sent on connect and broadcast live on rename.
    BoardMeta {
        title: String,
    },
}

/// Deterministic accent hue (degrees in `[0, 360)`) derived from a `ClientId`.
#[must_use]
pub fn deterministic_peer_hue(client_id: &ClientId) -> f32 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in client_id.0.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    f32::from(u16::try_from(hash % 360).unwrap_or(0))
}
