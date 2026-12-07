use canvas_math::{Oklch, Rect, Vec2};
use canvas_schema::{ConnectorEndpoint, EraserMode, InkPointDelta, Node, NodeId};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// Primary pointing modality reported by the host platform (e.g. CSS `pointer: coarse`,
/// iPadOS/iOS vs macOS/Mac Catalyst). Drives touch-specific selection affordances such as the
/// floating bottom rotate button while keeping outer-corner rotate zones available everywhere.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InputModality {
    /// Fine pointer (mouse/trackpad) is primary: outer-corner rotate zones only.
    #[default]
    Fine,
    /// Coarse pointer (touch) is primary: show the unlined floating bottom rotate button.
    Coarse,
}

/// Active high-level tool selected in the toolbar.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolMode {
    #[default]
    Select,
    Ink,
    Eraser,
    Hand,
    Text,
    Lasso,
    Section,
    Connector,
    Card,
    Highlighter,
}

impl ToolMode {
    #[must_use]
    pub const fn to_u8(self) -> u8 {
        match self {
            Self::Select => 0,
            Self::Ink => 1,
            Self::Eraser => 2,
            Self::Hand => 3,
            Self::Text => 4,
            Self::Lasso => 5,
            Self::Section => 6,
            Self::Connector => 7,
            Self::Card => 8,
            Self::Highlighter => 9,
        }
    }

    #[must_use]
    pub const fn from_u8(v: u8) -> Self {
        match v {
            1 => Self::Ink,
            2 => Self::Eraser,
            3 => Self::Hand,
            4 => Self::Text,
            5 => Self::Lasso,
            6 => Self::Section,
            7 => Self::Connector,
            8 => Self::Card,
            9 => Self::Highlighter,
            _ => Self::Select,
        }
    }

    #[must_use]
    pub const fn is_highlighter(self) -> bool {
        matches!(self, Self::Highlighter)
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Select => "select",
            Self::Ink => "ink",
            Self::Eraser => "eraser",
            Self::Hand => "hand",
            Self::Text => "text",
            Self::Lasso => "lasso",
            Self::Section => "section",
            Self::Connector => "connector",
            Self::Card => "card",
            Self::Highlighter => "highlighter",
        }
    }
}

/// Eight resize handle anchors around a selection bounding box.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResizeHandle {
    Nw,
    N,
    Ne,
    E,
    Se,
    S,
    Sw,
    W,
}

/// Four outer-corner rotation zones around a selection bounding box.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RotateCorner {
    Nw,
    Ne,
    Se,
    Sw,
}

/// Active selection transform handle hit at a screen-space point.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SelectionHandleHit {
    ConnectorStart,
    ConnectorEnd,
    RotateHandle,
    Resize { handle: ResizeHandle },
    CornerRotate { corner: RotateCorner },
}

impl SelectionHandleHit {
    #[must_use]
    pub const fn to_u8(self) -> u8 {
        match self {
            Self::ConnectorStart => 1,
            Self::ConnectorEnd => 2,
            Self::RotateHandle => 3,
            Self::Resize { .. } => 4,
            Self::CornerRotate { .. } => 5,
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ConnectorStart => "connector_start",
            Self::ConnectorEnd => "connector_end",
            Self::RotateHandle => "rotate_handle",
            Self::Resize { .. } => "resize",
            Self::CornerRotate { .. } => "corner_rotate",
        }
    }
}

/// Visual smart-snap alignment or equal-gap guide emitted in world coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SnapGuide {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
    pub is_gap: bool,
}

/// Active wet-ink stroke held in local state until `PointerUp` commits it (`PointerCancel` safe).
#[derive(Debug, Clone, PartialEq)]
pub struct WetInkStroke {
    pub stroke_id: NodeId,
    pub origin: Vec2,
    pub created_at_ms: i64,
    pub last_world: Vec2,
    pub prev_raw_world: Vec2,
    pub last_raw_world: Vec2,
    pub last_ts_ms: i64,
    pub is_stylus: bool,
    pub color: Oklch,
    pub base_width: f32,
    pub points: Vec<InkPointDelta>,
}

/// In-flight eraser swipe (vector-split or whole-stroke), committed atomically on `PointerUp`.
#[derive(Debug, Clone, PartialEq)]
pub struct ActiveErase {
    pub last_world: Vec2,
    pub radius_world: f64,
    pub mode: EraserMode,
    /// Original pre-swipe nodes that were removed or split during this gesture.
    pub originals: BTreeMap<NodeId, Node>,
    /// IDs of split fragments inserted during this gesture (not originally in doc).
    pub created: BTreeSet<NodeId>,
    /// Whole-stroke targets dimmed during drag and deleted atomically on `PointerUp`.
    pub pending_removals: BTreeSet<NodeId>,
    /// Maps each split fragment ID in `created` back to its root original stroke ID.
    pub(crate) fragment_sources: BTreeMap<NodeId, NodeId>,
    /// Live split fragment nodes created during `VectorSplit` so sync rebuilds preserve surviving splits.
    pub(crate) fragment_nodes: BTreeMap<NodeId, Node>,
}

/// Ephemeral preview clones spawned when `Alt/Option+Drag` duplicates a selection.
#[derive(Debug, Clone, PartialEq)]
pub struct AltDragClones {
    pub clones: BTreeMap<NodeId, Node>,
    pub root_ids: BTreeSet<NodeId>,
    pub id_remap: BTreeMap<NodeId, NodeId>,
    pub text_copies: Vec<(String, String)>,
}

/// Active drag-move gesture over selected nodes (committed atomically on `PointerUp`).
#[derive(Debug, Clone, PartialEq)]
pub struct DraggingState {
    pub anchor_world: Vec2,
    pub current_delta: Vec2,
    pub originals: BTreeMap<NodeId, Node>,
    pub pre_detached_bases: BTreeMap<NodeId, Node>,
    pub original_selection: BTreeSet<NodeId>,
    pub alt_clones: Option<AltDragClones>,
    pub snap_guides: Vec<SnapGuide>,
}

/// Active 8-handle resize gesture (supports rotated single-node & multi-select AABB).
#[derive(Debug, Clone, PartialEq)]
pub struct ResizingState {
    pub handle: ResizeHandle,
    pub start_world: Vec2,
    pub initial_box: Rect,
    pub group_rotation: f64,
    pub originals: BTreeMap<NodeId, Node>,
    pub last_preview: Option<(Vec2, bool, bool)>,
    pub crop_media: bool,
}

/// Active rotation gesture around `pivot_world` (supports 15-degree `Shift` snapping).
#[derive(Debug, Clone, PartialEq)]
pub struct RotatingState {
    pub pivot_world: Vec2,
    pub start_angle: f64,
    pub delta_rad: f64,
    pub cursor_base_rad: Option<f64>,
    pub originals: BTreeMap<NodeId, Node>,
}

/// Active connector creation gesture (`A` tool).
#[derive(Debug, Clone, PartialEq)]
pub struct CreatingConnectorState {
    pub start: ConnectorEndpoint,
    pub current_world: Vec2,
    pub hover_target: Option<(ConnectorEndpoint, Vec2)>,
}

/// Active endpoint re-binding drag on a selected connector.
#[derive(Debug, Clone, PartialEq)]
pub struct DraggingConnectorEndState {
    pub node_id: NodeId,
    pub is_start: bool,
    pub original: Node,
    pub hover_target: Option<(ConnectorEndpoint, Vec2)>,
    pub current_endpoint: Option<ConnectorEndpoint>,
}

/// Exhaustive interaction state machine (zero boolean soup).
#[derive(Debug, Default, Clone, PartialEq)]
pub enum ToolState {
    #[default]
    Idle,
    Panning {
        last_screen: Vec2,
    },
    DrawingInk(WetInkStroke),
    Erasing(ActiveErase),
    Marquee {
        start_world: Vec2,
        current_world: Vec2,
        additive: bool,
        deep: bool,
        initial_selection: BTreeSet<NodeId>,
    },
    Lasso {
        polygon_world: Vec<Vec2>,
        additive: bool,
        deep: bool,
        initial_selection: BTreeSet<NodeId>,
    },
    Dragging(DraggingState),
    Resizing(ResizingState),
    Rotating(RotatingState),
    CreatingText {
        start_world: Vec2,
        current_world: Vec2,
    },
    CreatingCard {
        start_world: Vec2,
        current_world: Vec2,
    },
    CreatingSection {
        start_world: Vec2,
        current_world: Vec2,
    },
    CreatingConnector(CreatingConnectorState),
    DraggingConnectorEnd(Box<DraggingConnectorEndState>),
    EditingText {
        node_id: NodeId,
        caret_utf16: usize,
    },
    InteractingWidget {
        node_id: NodeId,
    },
}

/// Active host-shell inline text overlays (hidden from GPU pill rendering while open).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct InlineEditState {
    pub section: Option<NodeId>,
    pub connector: Option<NodeId>,
    pub widget: Option<NodeId>,
    pub cropping_media: Option<NodeId>,
}
