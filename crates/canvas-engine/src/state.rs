use canvas_math::{Oklch, Vec2};
use canvas_schema::{EraserMode, InkPointDelta, Node, NodeId};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// Active high-level tool selected in the toolbar.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolMode {
    #[default]
    Select,
    Ink,
    Eraser,
}

impl ToolMode {
    #[must_use]
    pub const fn to_u8(self) -> u8 {
        match self {
            Self::Select => 0,
            Self::Ink => 1,
            Self::Eraser => 2,
        }
    }

    #[must_use]
    pub const fn from_u8(v: u8) -> Self {
        match v {
            1 => Self::Ink,
            2 => Self::Eraser,
            _ => Self::Select,
        }
    }
}

/// Active wet-ink stroke held in local state until `PointerUp` commits it (`PointerCancel` safe).
#[derive(Debug, Clone, PartialEq)]
pub struct WetInkStroke {
    pub stroke_id: NodeId,
    pub origin: Vec2,
    pub created_at_ms: i64,
    pub last_world: Vec2,
    pub last_ts_ms: i64,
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
}

/// Exhaustive interaction state machine (zero boolean soup).
#[derive(Debug, Default, Clone, PartialEq)]
pub enum ToolState {
    #[default]
    Idle,
    DrawingInk(WetInkStroke),
    Erasing(ActiveErase),
    Translating {
        origin: Vec2,
        selected: Vec<NodeId>,
        alt_cloned: bool,
    },
    EditingText {
        node_id: NodeId,
        caret_utf16: usize,
    },
    InteractingWidget {
        node_id: NodeId,
    },
}
