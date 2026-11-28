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

/// Surface chrome for text/card nodes (`Card` box vs. borderless `Loose` canvas text).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CardChrome {
    #[default]
    Card,
    Loose,
}

/// Figma-style text sizing mode (`AutoWidth` hugs lines, `AutoHeight` wraps at width, `Fixed` explicit).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextSizing {
    #[default]
    AutoHeight,
    AutoWidth,
    Fixed,
}

/// Horizontal text alignment inside cards and loose text nodes.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextAlign {
    #[default]
    Left,
    Center,
    Right,
}

/// Curated 5-voice typography set shared across Web (`@context/ui-theme`) and iPad.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextFont {
    #[default]
    Serif,
    Sans,
    Rounded,
    Sketch,
    Mono,
}

/// Styling properties for `NodeKind::Card` (backwards-compatible via `#[serde(default)]`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CardStyle {
    #[serde(default)]
    pub chrome: CardChrome,
    #[serde(default)]
    pub sizing: TextSizing,
    #[serde(default)]
    pub align: TextAlign,
    #[serde(default)]
    pub font: TextFont,
    #[serde(default = "default_font_size")]
    pub base_font_size: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_color: Option<Oklch>,
}

const fn default_font_size() -> f64 {
    14.0
}

impl Default for CardStyle {
    fn default() -> Self {
        Self {
            chrome: CardChrome::Card,
            sizing: TextSizing::AutoHeight,
            align: TextAlign::Left,
            font: TextFont::Serif,
            base_font_size: default_font_size(),
            text_color: None,
        }
    }
}

impl CardStyle {
    /// Loose borderless canvas text (`T` tool) defaulting to `AutoWidth` and crisp sans/serif voice.
    #[must_use]
    pub fn loose(sizing: TextSizing) -> Self {
        Self {
            chrome: CardChrome::Loose,
            sizing,
            align: TextAlign::Left,
            font: TextFont::Sans,
            base_font_size: 16.0,
            text_color: None,
        }
    }
}

/// Endpoint cap style for `FigJam` elbow connectors.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectorCap {
    #[default]
    None,
    Arrow,
}

const fn default_connector_end_cap() -> ConnectorCap {
    ConnectorCap::Arrow
}

const fn default_connector_width() -> f32 {
    2.5
}

/// Connector endpoint: either free world coordinates or magnetically bound to a node's normalized `0..1` bounds anchor.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ConnectorEndpoint {
    Free { pos: Vec2 },
    Bound { node_id: NodeId, anchor: Vec2 },
}

impl ConnectorEndpoint {
    #[must_use]
    pub fn is_finite(&self) -> bool {
        match self {
            Self::Free { pos } => pos.is_finite(),
            Self::Bound { anchor, .. } => anchor.is_finite(),
        }
    }

    #[must_use]
    pub fn bound_node_id(&self) -> Option<&NodeId> {
        match self {
            Self::Free { .. } => None,
            Self::Bound { node_id, .. } => Some(node_id),
        }
    }
}

/// Canonical canvas node variants.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum NodeKind {
    Ink(InkStroke),
    Card {
        text_key: String,
        fill: Oklch,
        #[serde(default)]
        style: CardStyle,
    },
    /// Invisible structural grouping (`⌘G` / `⇧⌘G`). Bounds project dynamically from descendants.
    Group,
    /// Visible titled `FigJam` region (`⇧S`) with drag-in/drag-out child reparenting.
    Section {
        title: String,
        fill: Oklch,
    },
    /// `FigJam` elbow connector (`A`) routed deterministically at render, hit-test, and semantic-tree time.
    Connector {
        start: ConnectorEndpoint,
        end: ConnectorEndpoint,
        color: Oklch,
        #[serde(default = "default_connector_width")]
        width: f32,
        #[serde(default)]
        start_cap: ConnectorCap,
        #[serde(default = "default_connector_end_cap")]
        end_cap: ConnectorCap,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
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

impl Node {
    /// Validate that bounds, rotation, and any variant-specific coordinates are finite.
    #[must_use]
    pub fn has_valid_geometry(&self) -> bool {
        if !self.bounds.is_valid() || !self.rotation_rad.is_finite() {
            return false;
        }
        match &self.kind {
            NodeKind::Connector {
                start, end, width, ..
            } => start.is_finite() && end.is_finite() && width.is_finite() && *width > 0.0,
            _ => true,
        }
    }
}
