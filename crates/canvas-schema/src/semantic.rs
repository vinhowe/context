use crate::{MediaSource, NodeId};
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
    Comment,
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

/// Concise human-readable semantic/search label for a `NodeKind::Media` node.
#[must_use]
pub fn describe_media_label(source: &MediaSource, is_locked: bool) -> String {
    let base = match source {
        MediaSource::Image { mime, .. } => {
            let subtype = mime
                .split_once('/')
                .map(|(_, sub)| sub.trim())
                .filter(|s| !s.is_empty());
            match subtype {
                Some(sub) => format!("Image ({})", sub.to_ascii_uppercase()),
                None => "Image".to_owned(),
            }
        }
        MediaSource::PdfPage { page_index, .. } => {
            format!("PDF page {}", page_index.saturating_add(1))
        }
    };
    if is_locked {
        format!("{base} (Locked)")
    } else {
        base
    }
}

/// Concise human-readable semantic/search label for a `NodeKind::Widget` node.
#[must_use]
pub fn describe_widget_label(
    bundle_id: &str,
    state_json: &str,
    title: Option<&str>,
    summary: Option<&str>,
    error_message: Option<&str>,
) -> String {
    let base = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map_or_else(|| format!("Widget {bundle_id}"), str::to_owned);
    if let Some(err) = error_message.map(str::trim).filter(|s| !s.is_empty()) {
        return format!("{base} (Error: {err})");
    }
    if let Some(sum) = summary.map(str::trim).filter(|s| !s.is_empty()) {
        return format!("{base}: {sum}");
    }
    if let Some(preview) = concise_state_preview(state_json) {
        return format!("{base}: {preview}");
    }
    base
}

/// Compact `<= 80` char preview of a widget's JSON state for semantic labels, search, and fallbacks.
#[must_use]
pub fn concise_state_preview(state_json: &str) -> Option<String> {
    let parsed: serde_json::Value = serde_json::from_str(state_json).ok()?;
    let preview = match parsed {
        serde_json::Value::Object(map) if !map.is_empty() => map
            .iter()
            .take(3)
            .map(|(k, v)| match v {
                serde_json::Value::String(s) => format!("{k}={s}"),
                serde_json::Value::Number(n) => format!("{k}={n}"),
                serde_json::Value::Bool(b) => format!("{k}={b}"),
                _ => k.clone(),
            })
            .collect::<Vec<_>>()
            .join(", "),
        serde_json::Value::String(s) if !s.trim().is_empty() => s.trim().to_owned(),
        _ => return None,
    };
    let clipped: String = preview.chars().take(80).collect();
    (!clipped.is_empty()).then_some(clipped)
}
