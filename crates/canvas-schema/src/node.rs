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

fn is_safe_svg_fragment(lower: &str) -> bool {
    !lower.contains("<script")
        && !lower.contains("<foreignobject")
        && !lower.contains("<iframe")
        && !lower.contains("<object")
        && !lower.contains("<embed")
        && !lower.contains("<use")
        && !lower.contains("<set")
        && !lower.contains("<animate")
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

/// Key stored inside `Node.extra` when a node's aspect-ratio lock diverges from its kind default.
pub const ASPECT_LOCKED_EXTRA_KEY: &str = "aspect_locked";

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
            NodeKind::Card { style, .. } => {
                style.base_font_size.is_finite() && style.base_font_size > 0.0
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
        let safe_urls = [
            "data:image/png;base64,iVBORw0KGgo=",
            "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
            "data:image/webp;base64,UklGRh4AAABXRUJQ",
            "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
            "data:image/svg+xml;charset=utf-8,%3Csvg%20version%3D%221.1%22/%3E",
            "data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http://www.w3.org/2000/svg%22/%3E",
        ];
        for url in safe_urls {
            assert!(is_safe_widget_snapshot_url(url), "expected safe: {url}");
        }

        let unsafe_urls = [
            "",
            "javascript:alert(1)",
            "data:text/html,<p>hi</p>",
            "data:image/svg+xml,<svg><script>alert(1)</script></svg>",
            "data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+",
            "data:image/svg+xml;charset=utf-8; base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+",
            "data:image/svg+xml; base64,PHN2Zz4=",
            "data:image/svg+xml;charset=utf-8;base64 ,PHN2Zz4=",
            "data:image/svg+xml,%3Cscript%3Ealert(1)%3C/script%3E",
            "data:image/svg+xml,%253Cscript%253Ealert(1)%253C/script%253E",
            "data:image/svg+xml,<svg onload=alert(1)/>",
            "data:image/svg+xml;charset=utf-8,%3Csvg%20onClick%20%3D%20alert(1)%3E",
            "data:image/svg+xml,<svg><foreignObject><body>hi</body></foreignObject></svg>",
            "data:image/svg+xml,<svg><a href='JAVASCRIPT:alert(1)'/></svg>",
            "data:image/svg+xml,<svg><a href='&#x6a;avascript:alert(1)'/></svg>",
            "data:image/svg+xml,<svg><use href='data:image/svg+xml;base64,PHN2Zz4='/></svg>",
            "data:image/svg+xml,<svg><rect><set attributeName='onmouseover' to='alert(1)'/></rect></svg>",
            "data:image/svg+xml,<svg><rect><animate attributeName='href' to='javascript:alert(1)'/></rect></svg>",
        ];
        for url in unsafe_urls {
            assert!(!is_safe_widget_snapshot_url(url), "expected unsafe: {url}");
        }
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

    #[test]
    fn media_blob_hash_and_mime_validation() {
        let valid_hash = BlobHash("a".repeat(64));
        assert!(valid_hash.is_valid());
        for bad in [
            String::new(),
            "a".repeat(63),
            "a".repeat(65),
            "A".repeat(64),
            "sha256:test".to_owned(),
            format!("{}g", "a".repeat(63)),
        ] {
            assert!(!BlobHash(bad).is_valid());
        }

        for good_mime in ["image/png", "image/svg+xml"] {
            assert!(is_valid_media_mime(good_mime));
        }
        for bad_mime in [
            "",
            " image/png",
            "imagepng",
            "image/",
            "/png",
            "image/png;charset=utf-8",
        ] {
            assert!(!is_valid_media_mime(bad_mime));
        }
    }

    #[test]
    fn media_geometry_validation() {
        let valid_hash = BlobHash("a".repeat(64));
        let valid_image = base_node(NodeKind::Media {
            source: MediaSource::Image {
                blob: valid_hash.clone(),
                mime: "image/webp".to_owned(),
            },
            is_locked: false,
        });
        assert!(valid_image.has_valid_geometry());

        let mut zero_w = valid_image.clone();
        zero_w.bounds.width = 0.0;
        assert!(!zero_w.has_valid_geometry());

        let mut non_finite_rot = valid_image;
        non_finite_rot.rotation_rad = f64::NAN;
        assert!(!non_finite_rot.has_valid_geometry());

        let valid_pdf = base_node(NodeKind::Media {
            source: MediaSource::PdfPage {
                blob: valid_hash,
                page_index: 0,
            },
            is_locked: true,
        });
        assert!(valid_pdf.has_valid_geometry());

        let bad_pdf = base_node(NodeKind::Media {
            source: MediaSource::PdfPage {
                blob: BlobHash("bad".to_owned()),
                page_index: 2,
            },
            is_locked: false,
        });
        assert!(!bad_pdf.has_valid_geometry());
    }
}
