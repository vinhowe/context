use crate::{AgentTurnId, Node, NodeId};
use canvas_math::{Rect, Vec2};
use serde::{Deserialize, Serialize};

/// Target bounds and rotation for a single node inside `Command::TransformNodes`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NodeTransform {
    pub id: NodeId,
    pub bounds: Rect,
    pub rotation_rad: f64,
}

/// Every mutation enters the engine as a typed `Command`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
#[allow(
    clippy::large_enum_variant,
    reason = "CreateNode is inline on 64-bit targets; below threshold on wasm32"
)]
pub enum Command {
    CreateNode {
        node: Node,
        agent_turn: Option<AgentTurnId>,
    },
    DeleteNodes {
        ids: Vec<NodeId>,
        agent_turn: Option<AgentTurnId>,
    },
    TranslateNodes {
        ids: Vec<NodeId>,
        delta: Vec2,
        agent_turn: Option<AgentTurnId>,
    },
    TransformNodes {
        updates: Vec<NodeTransform>,
        agent_turn: Option<AgentTurnId>,
    },
    UpdateNodes {
        nodes: Vec<Node>,
        agent_turn: Option<AgentTurnId>,
    },
    ReparentNode {
        id: NodeId,
        new_parent: Option<NodeId>,
        agent_turn: Option<AgentTurnId>,
    },
    ReplaceNodes {
        remove: Vec<NodeId>,
        insert: Vec<Node>,
        agent_turn: Option<AgentTurnId>,
    },
}

impl Command {
    /// Construct `Command::CreateNode` with no agent-turn correlation.
    #[must_use]
    pub const fn create(node: Node) -> Self {
        Self::CreateNode {
            node,
            agent_turn: None,
        }
    }

    /// Construct `Command::UpdateNodes` with no agent-turn correlation.
    #[must_use]
    pub const fn update(nodes: Vec<Node>) -> Self {
        Self::UpdateNodes {
            nodes,
            agent_turn: None,
        }
    }

    /// Construct `Command::ReplaceNodes` with no agent-turn correlation.
    #[must_use]
    pub const fn replace(remove: Vec<NodeId>, insert: Vec<Node>) -> Self {
        Self::ReplaceNodes {
            remove,
            insert,
            agent_turn: None,
        }
    }

    /// Attach an optional `AgentTurnId` to this command.
    #[must_use]
    pub fn with_agent_turn(mut self, turn: Option<AgentTurnId>) -> Self {
        match &mut self {
            Self::CreateNode { agent_turn, .. }
            | Self::DeleteNodes { agent_turn, .. }
            | Self::TranslateNodes { agent_turn, .. }
            | Self::TransformNodes { agent_turn, .. }
            | Self::UpdateNodes { agent_turn, .. }
            | Self::ReparentNode { agent_turn, .. }
            | Self::ReplaceNodes { agent_turn, .. } => *agent_turn = turn,
        }
        self
    }
}

/// Atomic low-level mutation produced by pure command resolution.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", content = "data", rename_all = "snake_case")]
#[allow(
    clippy::large_enum_variant,
    reason = "Upsert is dominant on 64-bit targets; below threshold on wasm32"
)]
pub enum NodeOp {
    Upsert(Node),
    Remove(NodeId),
}

/// Validated, self-contained transaction diff (also carries inverse ops for forward-op undo).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AtomicPatch {
    pub ops: Vec<NodeOp>,
    pub inverse: Vec<NodeOp>,
    pub agent_turn: Option<AgentTurnId>,
}

impl AtomicPatch {
    /// Construct a validated `AtomicPatch`.
    #[must_use]
    pub const fn new(
        ops: Vec<NodeOp>,
        inverse: Vec<NodeOp>,
        agent_turn: Option<AgentTurnId>,
    ) -> Self {
        Self {
            ops,
            inverse,
            agent_turn,
        }
    }
}

/// Explicit, typed command rejection (never panics).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "reason", rename_all = "snake_case")]
pub enum Rejection {
    NonFiniteGeometry,
    DuplicateNodeId(NodeId),
    MissingNode(NodeId),
    CycleDetected { id: NodeId, parent: NodeId },
}
