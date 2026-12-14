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

impl BlobHash {
    /// Validate that the digest is a canonical 64-character lowercase hexadecimal `sha256` string.
    #[must_use]
    pub fn is_valid(&self) -> bool {
        self.0.len() == 64
            && self
                .0
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    }
}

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

impl InkPointDelta {
    /// Construct an `InkPointDelta` with explicit delta, timing, pressure, and tilt.
    #[must_use]
    pub const fn new(
        dx: f32,
        dy: f32,
        dt_ms: u32,
        pressure: f32,
        tilt_x: f32,
        tilt_y: f32,
    ) -> Self {
        Self {
            dx,
            dy,
            dt_ms,
            pressure,
            tilt_x,
            tilt_y,
        }
    }
}

#[cfg(kani)]
pub(crate) use crate::snapshot_url::{has_event_handler_attr, has_xml_ns_prefix_tag};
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
    /// Construct an `InkStroke` with no OCR metadata yet.
    #[must_use]
    pub const fn new(
        origin: Vec2,
        created_at_ms: i64,
        color: Oklch,
        base_width: f32,
        points: Vec<InkPointDelta>,
    ) -> Self {
        Self {
            origin,
            created_at_ms,
            color,
            base_width,
            points,
            ocr_text: None,
            ocr_confidence: None,
            ocr_lang: None,
            ocr_updated_at_ms: None,
        }
    }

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

/// Validate that a media MIME string is a clean `type/subtype` token without whitespace or parameters.
#[must_use]
pub fn is_valid_media_mime(mime: &str) -> bool {
    if mime.is_empty() || mime != mime.trim() || mime.len() > 127 {
        return false;
    }
    let Some((kind, subtype)) = mime.split_once('/') else {
        return false;
    };
    let valid_token = |part: &str| {
        !part.is_empty()
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'+'))
    };
    valid_token(kind) && valid_token(subtype)
}

/// Decorative frame treatment for `NodeKind::Media` nodes (especially imported photos/screenshots).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MediaFrame {
    #[default]
    None,
    Subtle,
    Photo,
}

/// Display size variant for `FigJam`-style `NodeKind::LinkUnfurl` preview cards.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkUnfurlSize {
    /// Compact horizontal bookmark card (no tall top preview banner).
    Small,
    /// Expanded vertical preview card (top thumbnail banner when available, title, description, footer).
    #[default]
    Big,
}

/// Validate that a normalized `0..1` UV crop rect is finite, positive, and inside `[0, 1]`.
#[must_use]
pub fn is_valid_media_crop(crop: Rect) -> bool {
    crop.is_valid()
        && crop.x >= -1e-4
        && crop.y >= -1e-4
        && crop.width >= 0.01
        && crop.height >= 0.01
        && crop.x + crop.width <= 1.0001
        && crop.y + crop.height <= 1.0001
}

/// Extensible media source (images now; PDF pages later with zero schema churn).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MediaSource {
    Image { blob: BlobHash, mime: String },
    PdfPage { blob: BlobHash, page_index: u32 },
}

impl MediaSource {
    /// Validate that the referenced blob hash (and MIME type for images) is well-formed.
    #[must_use]
    pub fn is_valid(&self) -> bool {
        match self {
            Self::Image { blob, mime } => blob.is_valid() && is_valid_media_mime(mime),
            Self::PdfPage { blob, .. } => blob.is_valid(),
        }
    }
}

use crate::comment::CommentThread;
use crate::connector::{ConnectorCap, ConnectorEndpoint, ConnectorRouting};
use crate::text_style::CardStyle;

const fn default_connector_end_cap() -> ConnectorCap {
    ConnectorCap::Arrow
}

const fn default_connector_width() -> f32 {
    2.5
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
    /// Visible titled `FigJam` region (`⇧S`) with arbitrary nesting, drag-in/drag-out child reparenting,
    /// and optional masked-cover hiding (`is_hidden`) that conceals contents without shifting layout.
    Section {
        title: String,
        fill: Oklch,
        #[serde(default)]
        is_hidden: bool,
    },
    /// `FigJam` connector (`A`) routed deterministically (elbow or straight) at render, hit-test, and semantic-tree time.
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
        #[serde(default)]
        routing: ConnectorRouting,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    Media {
        source: MediaSource,
        is_locked: bool,
        /// Optional non-destructive normalized UV crop rect (`x, y, width, height` in `0..1`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        crop: Option<Rect>,
        #[serde(default)]
        frame: MediaFrame,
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
    /// `FigJam`-style rich web link preview card (title, description, provider, favicon, thumbnail).
    LinkUnfurl {
        url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        description: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        provider: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        favicon_blob: Option<BlobHash>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        favicon_mime: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        thumbnail_blob: Option<BlobHash>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        thumbnail_mime: Option<String>,
        #[serde(default)]
        size: LinkUnfurlSize,
    },
    /// `FigJam`-style spatial comment thread anchored to a world coordinate or another node.
    Comment(CommentThread),
}

impl NodeKind {
    /// Construct an uncropped, frameless `NodeKind::Media` with defaults.
    #[must_use]
    pub const fn media(source: MediaSource, is_locked: bool) -> Self {
        Self::Media {
            source,
            is_locked,
            crop: None,
            frame: MediaFrame::None,
        }
    }

    /// Construct a visible `NodeKind::Section` with defaults.
    #[must_use]
    pub fn section(title: impl Into<String>, fill: Oklch) -> Self {
        Self::Section {
            title: title.into(),
            fill,
            is_hidden: false,
        }
    }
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

/// Key stored inside `Node.extra` when a node's aspect-ratio lock diverges from its kind default.
pub const ASPECT_LOCKED_EXTRA_KEY: &str = "aspect_locked";
pub const UNTRUSTED_WIDGET_EXTRA_KEY: &str = "untrusted_html";

impl Node {
    /// Construct a root-level, unrotated `Node` with empty `extra` metadata.
    #[must_use]
    pub fn new(id: NodeId, bounds: Rect, z_order: impl Into<String>, kind: NodeKind) -> Self {
        Self {
            id,
            parent: None,
            bounds,
            rotation_rad: 0.0,
            z_order: z_order.into(),
            kind,
            extra: BTreeMap::new(),
        }
    }

    /// Attach an optional parent container ID.
    #[must_use]
    pub fn with_parent(mut self, parent: impl Into<Option<NodeId>>) -> Self {
        self.parent = parent.into();
        self
    }

    /// Set the node's rotation in radians.
    #[must_use]
    pub const fn with_rotation(mut self, rotation_rad: f64) -> Self {
        self.rotation_rad = rotation_rad;
        self
    }

    /// Set the node's opaque extra metadata map.
    #[must_use]
    pub fn with_extra(mut self, extra: BTreeMap<String, serde_json::Value>) -> Self {
        self.extra = extra;
        self
    }

    /// Return `true` if this node is a spatial comment thread (excluded from canvas geometry selection & GPU draw ops).
    #[must_use]
    pub const fn is_comment(&self) -> bool {
        matches!(self.kind, NodeKind::Comment(_))
    }

    /// Return `true` if this node is locked against interactive selection, transforms, and deletion.
    #[must_use]
    pub const fn is_locked(&self) -> bool {
        matches!(
            self.kind,
            NodeKind::Media {
                is_locked: true,
                ..
            }
        )
    }

    /// Return `true` if this node supports arbitrary manual resize handles.
    #[must_use]
    pub const fn is_resizable(&self) -> bool {
        !self.is_locked()
            && !matches!(
                self.kind,
                NodeKind::LinkUnfurl { .. } | NodeKind::Comment(_)
            )
    }

    /// Return `true` if this node kind supports aspect-ratio locking during resize.
    #[must_use]
    pub const fn supports_aspect_lock(&self) -> bool {
        matches!(
            self.kind,
            NodeKind::Media { .. }
                | NodeKind::Card { .. }
                | NodeKind::Section { .. }
                | NodeKind::Widget { .. }
                | NodeKind::Ink(_)
        )
    }

    /// Default aspect-ratio lock state by node kind (Figma-style: ON for Media [images, PDFs], OFF otherwise).
    #[must_use]
    pub const fn default_aspect_locked(&self) -> bool {
        matches!(self.kind, NodeKind::Media { .. })
    }

    /// Explicit per-node aspect-ratio lock override stored in `extra`, if any.
    #[must_use]
    pub fn aspect_locked_override(&self) -> Option<bool> {
        self.extra
            .get(ASPECT_LOCKED_EXTRA_KEY)
            .and_then(serde_json::Value::as_bool)
    }

    /// Effective aspect-ratio lock state (explicit override if set, else kind default).
    #[must_use]
    pub fn is_aspect_locked(&self) -> bool {
        self.aspect_locked_override()
            .unwrap_or_else(|| self.default_aspect_locked())
    }

    /// True when this widget's HTML was authored or modified by an external guest/agent and must stay in an opaque sandbox.
    #[must_use]
    pub fn is_untrusted_widget(&self) -> bool {
        matches!(self.kind, NodeKind::Widget { .. })
            && self
                .extra
                .get(UNTRUSTED_WIDGET_EXTRA_KEY)
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false)
    }

    /// Mark or clear external-guest provenance for a widget node.
    pub fn set_untrusted_widget(&mut self, untrusted: bool) {
        if untrusted {
            self.extra.insert(
                UNTRUSTED_WIDGET_EXTRA_KEY.to_owned(),
                serde_json::Value::Bool(true),
            );
        } else {
            self.extra.remove(UNTRUSTED_WIDGET_EXTRA_KEY);
        }
    }

    /// Set this node's aspect-ratio lock state, omitting the `extra` key when matching the kind default.
    pub fn set_aspect_locked(&mut self, locked: bool) {
        if locked == self.default_aspect_locked() {
            self.extra.remove(ASPECT_LOCKED_EXTRA_KEY);
        } else {
            self.extra.insert(
                ASPECT_LOCKED_EXTRA_KEY.to_owned(),
                serde_json::Value::Bool(locked),
            );
        }
    }

    /// Validate that bounds, rotation, and any variant-specific coordinates are finite.
    #[must_use]
    pub fn has_valid_geometry(&self) -> bool {
        if !self.bounds.is_valid() || !self.rotation_rad.is_finite() {
            return false;
        }
        match &self.kind {
            NodeKind::Ink(stroke) => stroke.is_valid(),
            NodeKind::Card { fill, style, .. } => {
                fill.l.is_finite()
                    && fill.c.is_finite()
                    && fill.h.is_finite()
                    && fill.a.is_finite()
                    && style.base_font_size.is_finite()
                    && style.base_font_size > 0.0
                    && style
                        .stroke
                        .as_ref()
                        .is_none_or(crate::text_style::CardStroke::is_valid)
            }
            NodeKind::Group | NodeKind::Section { .. } => true,
            NodeKind::Media { source, crop, .. } => {
                self.bounds.width > 0.0
                    && self.bounds.height > 0.0
                    && source.is_valid()
                    && crop.is_none_or(is_valid_media_crop)
            }
            NodeKind::Widget { .. } => self.bounds.width > 0.0 && self.bounds.height > 0.0,
            NodeKind::LinkUnfurl {
                url,
                favicon_blob,
                favicon_mime,
                thumbnail_blob,
                thumbnail_mime,
                ..
            } => {
                self.bounds.width > 0.0
                    && self.bounds.height > 0.0
                    && crate::snapshot_url::is_valid_http_link_url(url)
                    && favicon_blob.as_ref().is_none_or(BlobHash::is_valid)
                    && favicon_mime.as_deref().is_none_or(is_valid_media_mime)
                    && thumbnail_blob.as_ref().is_none_or(BlobHash::is_valid)
                    && thumbnail_mime.as_deref().is_none_or(is_valid_media_mime)
            }
            NodeKind::Connector {
                start, end, width, ..
            } => start.is_finite() && end.is_finite() && width.is_finite() && *width > 0.0,
            NodeKind::Comment(thread) => thread.is_valid(),
        }
    }
}
