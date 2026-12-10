use crate::NodeId;
use canvas_math::Vec2;
use serde::{Deserialize, Serialize};

/// Normalized center anchor used by dynamic auto-side binding and legacy persisted auto endpoints.
pub const AUTO_ANCHOR: Vec2 = Vec2::new(0.5, 0.5);

/// Endpoint cap style for `FigJam` connectors.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectorCap {
    #[default]
    None,
    Arrow,
}

/// Path geometry routing style for `FigJam` connectors.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectorRouting {
    #[default]
    Elbow,
    Straight,
}

/// How a bound connector endpoint resolves its attachment point on the target node.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AnchorMode {
    /// Dynamically pick the best cardinal side facing the opposite connector endpoint.
    Auto,
    /// Pin rigidly to the stored normalized `0..1` anchor coordinate on the target node.
    Fixed,
}

/// Connector endpoint: either free world coordinates or magnetically bound to a node's normalized `0..1` bounds anchor.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ConnectorEndpoint {
    Free {
        pos: Vec2,
    },
    Bound {
        node_id: NodeId,
        anchor: Vec2,
        /// Explicit attachment mode (`auto` vs `fixed`). Legacy persisted endpoints without `mode`
        /// infer `Auto` when `anchor` sits at center `(0.5, 0.5)` and `Fixed` otherwise.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mode: Option<AnchorMode>,
    },
}

/// Returns `true` when `anchor` matches the legacy normalized center `(0.5, 0.5)` auto-binding sentinel.
#[must_use]
pub fn is_legacy_auto_anchor(anchor: Vec2) -> bool {
    (anchor.x - 0.5).abs() < 0.05 && (anchor.y - 0.5).abs() < 0.05
}

impl ConnectorEndpoint {
    /// Construct a free-floating world-space endpoint.
    #[must_use]
    pub const fn free(pos: Vec2) -> Self {
        Self::Free { pos }
    }

    /// Construct a dynamically auto-routed bound endpoint (`AnchorMode::Auto`).
    #[must_use]
    pub const fn bound_auto(node_id: NodeId) -> Self {
        Self::Bound {
            node_id,
            anchor: AUTO_ANCHOR,
            mode: Some(AnchorMode::Auto),
        }
    }

    /// Construct a rigidly pinned bound endpoint (`AnchorMode::Fixed`) at normalized `anchor`.
    #[must_use]
    pub const fn bound_fixed(node_id: NodeId, anchor: Vec2) -> Self {
        Self::Bound {
            node_id,
            anchor,
            mode: Some(AnchorMode::Fixed),
        }
    }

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

    /// Effective attachment mode for a bound endpoint, preserving backwards compatibility for
    /// legacy persisted endpoints that omitted `mode`.
    #[must_use]
    pub fn effective_anchor_mode(&self) -> Option<AnchorMode> {
        match self {
            Self::Free { .. } => None,
            Self::Bound { anchor, mode, .. } => Some(mode.unwrap_or_else(|| {
                if is_legacy_auto_anchor(*anchor) {
                    AnchorMode::Auto
                } else {
                    AnchorMode::Fixed
                }
            })),
        }
    }

    /// Returns `true` when this endpoint dynamically chooses the cleanest cardinal side.
    #[must_use]
    pub fn is_auto_bound(&self) -> bool {
        self.effective_anchor_mode() == Some(AnchorMode::Auto)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_bound_json_without_mode_infers_auto_vs_fixed() {
        let legacy_auto: ConnectorEndpoint =
            serde_json::from_str(r#"{"kind":"bound","node_id":"n1","anchor":{"x":0.5,"y":0.5}}"#)
                .unwrap();
        assert_eq!(legacy_auto.effective_anchor_mode(), Some(AnchorMode::Auto));
        assert!(legacy_auto.is_auto_bound());

        let legacy_fixed: ConnectorEndpoint =
            serde_json::from_str(r#"{"kind":"bound","node_id":"n1","anchor":{"x":1.0,"y":0.5}}"#)
                .unwrap();
        assert_eq!(
            legacy_fixed.effective_anchor_mode(),
            Some(AnchorMode::Fixed)
        );
        assert!(!legacy_fixed.is_auto_bound());
    }

    #[test]
    fn explicit_fixed_center_does_not_auto_route_and_roundtrips() {
        let fixed_center = ConnectorEndpoint::bound_fixed(NodeId("n1".to_owned()), AUTO_ANCHOR);
        assert_eq!(
            fixed_center.effective_anchor_mode(),
            Some(AnchorMode::Fixed)
        );
        assert!(!fixed_center.is_auto_bound());
        let json = serde_json::to_string(&fixed_center).unwrap();
        assert!(json.contains(r#""mode":"fixed""#));
        let roundtrip: ConnectorEndpoint = serde_json::from_str(&json).unwrap();
        assert_eq!(roundtrip, fixed_center);

        let auto = ConnectorEndpoint::bound_auto(NodeId("n1".to_owned()));
        assert!(auto.is_auto_bound());
        let auto_json = serde_json::to_string(&auto).unwrap();
        assert!(auto_json.contains(r#""mode":"auto""#));
        assert_eq!(
            serde_json::from_str::<ConnectorEndpoint>(&auto_json).unwrap(),
            auto
        );
    }
}
