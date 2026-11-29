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

const MAX_WIDGET_SNAPSHOT_BYTES: usize = 512 * 1024;

/// Validate that a widget snapshot data URL is a safe, bounded PNG or SVG image payload.
#[must_use]
pub fn is_safe_widget_snapshot_url(url: &str) -> bool {
    if url.is_empty() || url.len() > MAX_WIDGET_SNAPSHOT_BYTES {
        return false;
    }
    let is_png = url.starts_with("data:image/png;base64,");
    let is_svg = url.starts_with("data:image/svg+xml,") || url.starts_with("data:image/svg+xml;");
    if !is_png && !is_svg {
        return false;
    }
    let lower = url.to_ascii_lowercase();
    !lower.contains("<script") && !lower.contains("javascript:") && !lower.contains("text/html")
}

/// Vector ink stroke stored with origin + timing deltas (plus optional OCR metadata).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InkStroke {
    pub origin: Vec2,
    pub created_at_ms: i64,
    pub color: Oklch,
    pub base_width: f32,
    pub points: Vec<InkPointDelta>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ocr_text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ocr_confidence: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ocr_lang: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ocr_updated_at_ms: Option<i64>,
}

impl InkStroke {
    /// Validate finite origin, positive width, finite point deltas, and `0.0..=1.0` OCR confidence.
    #[must_use]
    pub fn is_valid(&self) -> bool {
        self.origin.is_finite()
            && self.base_width.is_finite()
            && self.base_width > 0.0
            && self
                .ocr_confidence
                .is_none_or(|c| c.is_finite() && (0.0..=1.0).contains(&c))
            && self.points.iter().all(|p| {
                p.dx.is_finite()
                    && p.dy.is_finite()
                    && p.pressure.is_finite()
                    && p.tilt_x.is_finite()
                    && p.tilt_y.is_finite()
            })
    }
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        html: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        snapshot_data_url: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        summary: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error_message: Option<String>,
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
            NodeKind::Ink(stroke) => stroke.is_valid(),
            NodeKind::Card { style, .. } => {
                style.base_font_size.is_finite() && style.base_font_size > 0.0
            }
            NodeKind::Group | NodeKind::Section { .. } | NodeKind::Media { .. } => true,
            NodeKind::Widget { .. } => self.bounds.width > 0.0 && self.bounds.height > 0.0,
            NodeKind::Connector {
                start, end, width, ..
            } => start.is_finite() && end.is_finite() && width.is_finite() && *width > 0.0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_node(kind: NodeKind) -> Node {
        Node {
            id: NodeId("n1".to_owned()),
            parent: None,
            bounds: Rect::new(0.0, 0.0, 200.0, 140.0),
            rotation_rad: 0.0,
            z_order: "a00001".to_owned(),
            kind,
            extra: BTreeMap::new(),
        }
    }

    #[test]
    fn exhaustive_geometry_validates_ink_card_connector_and_widget() {
        let mut stroke = InkStroke {
            origin: Vec2::new(10.0, 20.0),
            created_at_ms: 100,
            color: Oklch::new(0.2, 0.0, 0.0, 1.0),
            base_width: 3.0,
            points: vec![InkPointDelta {
                dx: 1.0,
                dy: 2.0,
                dt_ms: 8,
                pressure: 0.5,
                tilt_x: 0.0,
                tilt_y: 0.0,
            }],
            ocr_text: Some("hello".to_owned()),
            ocr_confidence: Some(0.92),
            ocr_lang: Some("en-US".to_owned()),
            ocr_updated_at_ms: Some(200),
        };
        assert!(base_node(NodeKind::Ink(stroke.clone())).has_valid_geometry());

        stroke.ocr_confidence = Some(1.5);
        assert!(!base_node(NodeKind::Ink(stroke.clone())).has_valid_geometry());
        stroke.ocr_confidence = Some(f32::NAN);
        assert!(!base_node(NodeKind::Ink(stroke.clone())).has_valid_geometry());
        stroke.ocr_confidence = Some(0.8);
        stroke.base_width = 0.0;
        assert!(!base_node(NodeKind::Ink(stroke)).has_valid_geometry());

        let bad_style = CardStyle {
            base_font_size: 0.0,
            ..CardStyle::default()
        };
        assert!(
            !base_node(NodeKind::Card {
                text_key: "k".to_owned(),
                fill: Oklch::new(0.2, 0.0, 0.0, 1.0),
                style: bad_style,
            })
            .has_valid_geometry()
        );

        // Crashed/malformed widget keeps valid geometry for blast-radius isolation (§7.3).
        let widget = base_node(NodeKind::Widget {
            bundle_id: "ai.chart".to_owned(),
            state_json: "{bad-json".to_owned(),
            title: Some("Broken Widget".to_owned()),
            html: Some("<script>throw 1</script>".to_owned()),
            snapshot_data_url: None,
            summary: None,
            error_message: Some("ReferenceError: boom".to_owned()),
        });
        assert!(widget.has_valid_geometry());
        let mut zero_w_widget = widget;
        zero_w_widget.bounds.width = 0.0;
        assert!(!zero_w_widget.has_valid_geometry());
    }

    #[test]
    fn widget_snapshot_url_validator_enforces_safe_schemes_and_size() {
        assert!(is_safe_widget_snapshot_url(
            "data:image/png;base64,iVBORw0KGgo="
        ));
        assert!(is_safe_widget_snapshot_url(
            "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>"
        ));
        assert!(is_safe_widget_snapshot_url(
            "data:image/svg+xml;charset=utf-8,%3Csvg/%3E"
        ));
        assert!(!is_safe_widget_snapshot_url(""));
        assert!(!is_safe_widget_snapshot_url("javascript:alert(1)"));
        assert!(!is_safe_widget_snapshot_url("data:text/html,<p>hi</p>"));
        assert!(!is_safe_widget_snapshot_url(
            "data:image/svg+xml,<svg><script>alert(1)</script></svg>"
        ));
        assert!(!is_safe_widget_snapshot_url(
            "data:image/svg+xml,<svg><a href='JAVASCRIPT:alert(1)'/></svg>"
        ));
        let oversized = format!("data:image/png;base64,{}", "A".repeat(512 * 1024 + 1));
        assert!(!is_safe_widget_snapshot_url(&oversized));
    }

    #[test]
    fn backwards_compat_serde_for_legacy_ink_and_widget_json() {
        let legacy_ink: InkStroke = serde_json::from_str(
            r#"{"origin":{"x":1,"y":2},"created_at_ms":10,"color":{"l":0.2,"c":0,"h":0,"a":1},"base_width":3.0,"points":[]}"#,
        )
        .unwrap();
        assert!(legacy_ink.ocr_text.is_none());

        let legacy_widget: NodeKind =
            serde_json::from_str(r#"{"type":"widget","bundle_id":"timer","state_json":"{}"}"#)
                .unwrap();
        assert!(matches!(
            legacy_widget,
            NodeKind::Widget {
                title: None,
                html: None,
                snapshot_data_url: None,
                summary: None,
                error_message: None,
                ..
            }
        ));
    }
}
