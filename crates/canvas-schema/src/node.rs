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

const MAX_WIDGET_SNAPSHOT_BYTES: usize = 512 * 1024;

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_lossy(input: &str) -> String {
    let mut out = Vec::with_capacity(input.len());
    let mut bytes = input.bytes();
    while let Some(b) = bytes.next() {
        if b == b'%' {
            let mut look = bytes.clone();
            if let (Some(h1), Some(h2)) = (look.next(), look.next())
                && let (Some(d1), Some(d2)) = (hex_nibble(h1), hex_nibble(h2))
            {
                out.push((d1 << 4) | d2);
                bytes = look;
                continue;
            }
        }
        out.push(b);
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[derive(Clone, Copy)]
enum EventAttrState {
    Boundary,
    Word,
    SawO,
    InName(usize),
    AfterSpace,
}

fn step_event_attr_state(state: EventAttrState, b: u8) -> Option<EventAttrState> {
    let is_boundary = !b.is_ascii_alphanumeric() && b != b'_' && b != b'-';
    match state {
        EventAttrState::Boundary if b == b'o' => Some(EventAttrState::SawO),
        EventAttrState::SawO if b == b'n' => Some(EventAttrState::InName(0)),
        EventAttrState::InName(n) if b.is_ascii_lowercase() => Some(EventAttrState::InName(n + 1)),
        EventAttrState::InName(n) if n > 0 && b == b'=' => None,
        EventAttrState::InName(n) if n > 0 && b.is_ascii_whitespace() => {
            Some(EventAttrState::AfterSpace)
        }
        EventAttrState::AfterSpace if b == b'=' => None,
        EventAttrState::AfterSpace if b.is_ascii_whitespace() => Some(EventAttrState::AfterSpace),
        _ if is_boundary => Some(EventAttrState::Boundary),
        _ => Some(EventAttrState::Word),
    }
}

fn has_event_handler_attr(lower: &str) -> bool {
    let mut state = EventAttrState::Boundary;
    for b in lower.bytes() {
        let Some(next) = step_event_attr_state(state, b) else {
            return true;
        };
        state = next;
    }
    false
}

fn has_xml_ns_prefix_tag(lower: &str) -> bool {
    let bytes = lower.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes.get(i).copied() == Some(b'<') {
            let mut j = i + 1;
            if bytes.get(j).copied() == Some(b'/') {
                j += 1;
            }
            let start = j;
            while let Some(b) = bytes.get(j).copied()
                && (b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            {
                j += 1;
            }
            if j > start && bytes.get(j).copied() == Some(b':') {
                return true;
            }
        }
        i += 1;
    }
    false
}

fn is_safe_svg_fragment(lower: &str) -> bool {
    !lower.contains("<script")
        && !lower.contains("<foreignobject")
        && !lower.contains("<iframe")
        && !lower.contains("<object")
        && !lower.contains("<embed")
        && !lower.contains("<use")
        && !lower.contains("<set")
        && !lower.contains("<animate")
        && !lower.contains("xmlns:")
        && !has_xml_ns_prefix_tag(lower)
        && !lower.contains("&#")
        && !lower.contains("javascript:")
        && !lower.contains("vbscript:")
        && !lower.contains("data:text/html")
        && !lower.contains("text/html")
        && !has_event_handler_attr(lower)
}

fn is_safe_inline_svg_header(header_lower: &str) -> bool {
    let mut parts = header_lower
        .split(';')
        .map(|part| part.trim_matches(|c: char| c.is_ascii_whitespace()));
    parts.next() == Some("data:image/svg+xml")
        && parts.all(|param| !param.contains("base64") && matches!(param, "charset=utf-8" | "utf8"))
}

/// Validate that a widget snapshot data URL is a safe, bounded PNG/JPEG/WEBP or non-script inline SVG payload.
#[must_use]
pub fn is_safe_widget_snapshot_url(url: &str) -> bool {
    if url.is_empty() || url.len() > MAX_WIDGET_SNAPSHOT_BYTES {
        return false;
    }
    let Some((header, payload)) = url.split_once(',') else {
        return false;
    };
    if payload.is_empty() {
        return false;
    }
    let header_lower = header.to_ascii_lowercase();
    let is_safe_raster = matches!(
        header_lower.as_str(),
        "data:image/png;base64"
            | "data:image/jpeg;base64"
            | "data:image/webp;base64"
            | "data:image/avif;base64"
    );
    if is_safe_raster {
        return payload
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='));
    }
    if !is_safe_inline_svg_header(&header_lower) {
        return false;
    }
    if !is_safe_svg_fragment(&payload.to_ascii_lowercase()) {
        return false;
    }
    let mut cur = payload.to_owned();
    for _ in 0..3 {
        let next = percent_decode_lossy(&cur);
        if next == cur {
            break;
        }
        if !is_safe_svg_fragment(&next.to_ascii_lowercase()) {
            return false;
        }
        cur = next;
    }
    true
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

use crate::connector::{ConnectorCap, ConnectorEndpoint};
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

/// Key stored inside `Node.extra` when a node's aspect-ratio lock diverges from its kind default.
pub const ASPECT_LOCKED_EXTRA_KEY: &str = "aspect_locked";
pub const UNTRUSTED_WIDGET_EXTRA_KEY: &str = "untrusted_html";

impl Node {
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
            NodeKind::Media { source, .. } => {
                self.bounds.width > 0.0 && self.bounds.height > 0.0 && source.is_valid()
            }
            NodeKind::Widget { .. } => self.bounds.width > 0.0 && self.bounds.height > 0.0,
            NodeKind::Connector {
                start, end, width, ..
            } => start.is_finite() && end.is_finite() && width.is_finite() && *width > 0.0,
        }
    }
}
