use canvas_math::{Oklch, Rect, Vec2};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Deterministic, opaque node identifier.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct NodeId(pub String);

/// Deterministic board identifier.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct BoardId(pub String);

/// Reserved folder identifier (deferred folder hierarchy hook in Workspace Index).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct FolderId(pub String);

/// Correlates all mutations from a single AI agent turn for 1-click AI-turn undo.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct AgentTurnId(pub String);

/// Content-addressed (`sha256`) blob digest for offline-first media storage.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct BlobHash(pub String);

/// Delta-encoded stylus point retaining timing & tilt for future handwriting OCR.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct InkPointDelta {
    pub dx: f32,
    pub dy: f32,
    pub dt_ms: u32,
    pub pressure: f32,
    pub tilt_x: f32,
    pub tilt_y: f32,
}

/// Vector ink stroke stored with origin + timing deltas (future OCR hook).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InkStroke {
    pub origin: Vec2,
    pub created_at_ms: i64,
    pub color: Oklch,
    pub base_width: f32,
    pub points: Vec<InkPointDelta>,
}

/// Extensible media source (images now; PDF pages later with zero schema churn).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MediaSource {
    Image { blob: BlobHash, mime: String },
    PdfPage { blob: BlobHash, page_index: u32 },
}

/// Canonical canvas node variants.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum NodeKind {
    Ink(InkStroke),
    Card {
        text_key: String,
        fill: Oklch,
    },
    Media {
        source: MediaSource,
        is_locked: bool,
    },
    Widget {
        bundle_id: String,
        state_json: String,
    },
}

/// A single scene-graph node. Unknown wire properties are preserved in `extra`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Node {
    pub id: NodeId,
    pub parent: Option<NodeId>,
    pub bounds: Rect,
    pub rotation_rad: f64,
    pub z_order: String,
    pub kind: NodeKind,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra: BTreeMap<String, serde_json::Value>,
}
