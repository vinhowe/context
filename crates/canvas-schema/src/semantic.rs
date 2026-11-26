use crate::NodeId;
use canvas_math::Rect;
use serde::{Deserialize, Serialize};

/// Unified role powering `VoiceOver`, ARIA, and AI MCP semantic inspection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SemanticRole {
    Canvas,
    Card,
    InkStroke,
    Equation,
    Media,
    Widget,
}

/// Single node in the canonical Semantic Tree projected by Rust.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SemanticNode {
    pub id: NodeId,
    pub role: SemanticRole,
    pub label: String,
    pub screen_rect: Rect,
    pub children: Vec<NodeId>,
}

/// Full semantic projection in spatial reading order.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SemanticTree {
    pub reading_order: Vec<SemanticNode>,
}
