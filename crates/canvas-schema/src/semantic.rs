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
    Group,
    Section,
    Connector,
    Media,
    Widget,
    LinkUnfurl,
}

/// Single node in the canonical Semantic Tree projected by Rust.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SemanticNode {
    pub id: NodeId,
    pub role: SemanticRole,
    pub label: String,
    pub screen_rect: Rect,
    pub children: Vec<NodeId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_id: Option<NodeId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_id: Option<NodeId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heading_level: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spoken_math: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub math_ml: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub markdown_source: Option<String>,
}

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde skip_serializing_if requires &T"
)]
const fn is_zero(v: &usize) -> bool {
    *v == 0
}

/// Full semantic projection in spatial reading order.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SemanticTree {
    pub reading_order: Vec<SemanticNode>,
    /// Count of raw (un-OCR'd) ink strokes omitted from `reading_order` so dense
    /// handwriting boards don't flood ARIA/VoiceOver or AI MCP payloads.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub raw_ink_stroke_count: usize,
}
