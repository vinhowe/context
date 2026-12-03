use canvas_math::Rect;
use canvas_schema::{AgentTurnId, NodeKind};
use serde::{Deserialize, Serialize};

/// Payload for updating an existing AI widget node via `BoardHub::update_agent_widget`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WidgetUpdateSpec {
    pub node_id: String,
    pub title: Option<String>,
    pub html: Option<String>,
    pub state_json: Option<String>,
    pub summary: Option<String>,
    pub snapshot_data_url: Option<String>,
    pub error_message: Option<String>,
    pub agent_turn: Option<AgentTurnId>,
    #[serde(default)]
    pub mark_untrusted: bool,
}

/// Pure-Rust cached snapshot & state view returned by `BoardHub::widget_snapshots`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WidgetSnapshotRecord {
    pub node_id: String,
    pub bundle_id: String,
    pub title: Option<String>,
    pub summary: Option<String>,
    pub state_json: String,
    pub snapshot_data_url: Option<String>,
    pub error_message: Option<String>,
    pub bounds: Rect,
}

/// Handwriting OCR writeback record applied to an existing `NodeKind::Ink` node.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InkOcrWriteback {
    pub node_id: String,
    pub ocr_text: String,
    pub ocr_confidence: Option<f32>,
    pub ocr_lang: Option<String>,
    pub ocr_updated_at_ms: Option<i64>,
}

pub(super) fn apply_widget_update_fields(
    node: &mut canvas_schema::Node,
    spec: &WidgetUpdateSpec,
) -> Result<(), String> {
    let NodeKind::Widget {
        bundle_id,
        title,
        html,
        state_json,
        summary,
        snapshot_data_url,
        error_message,
    } = &mut node.kind
    else {
        return Err(format!("node is not a widget: {}", node.id.0));
    };
    if spec.mark_untrusted && bundle_id.eq_ignore_ascii_case("app.frame") {
        return Err("guests cannot modify live app frames".to_owned());
    }
    if let Some(t) = &spec.title {
        *title = non_empty_opt(t);
    }
    if let Some(h) = &spec.html {
        *html = non_empty_opt(h);
    }
    if let Some(sj) = &spec.state_json {
        state_json.clone_from(sj);
    }
    if let Some(sum) = &spec.summary {
        *summary = non_empty_opt(sum);
    }
    if let Some(snap) = &spec.snapshot_data_url {
        *snapshot_data_url = non_empty_opt(snap);
    }
    if let Some(err) = &spec.error_message {
        *error_message = non_empty_opt(err);
    }
    if spec.mark_untrusted && spec.html.is_some() {
        node.set_untrusted_widget(true);
    }
    Ok(())
}

pub(super) fn apply_ink_ocr_fields(
    node: &mut canvas_schema::Node,
    item: &InkOcrWriteback,
) -> Result<(), String> {
    let NodeKind::Ink(stroke) = &mut node.kind else {
        return Err(format!("node is not an ink stroke: {}", node.id.0));
    };
    if item.ocr_text.trim().is_empty()
        && stroke
            .ocr_text
            .as_deref()
            .is_some_and(|t| !t.trim().is_empty())
    {
        return Ok(());
    }
    stroke.ocr_text = Some(item.ocr_text.clone());
    stroke.ocr_confidence = item.ocr_confidence;
    stroke.ocr_lang = item.ocr_lang.as_deref().and_then(non_empty_opt);
    stroke.ocr_updated_at_ms = item.ocr_updated_at_ms;
    Ok(())
}

fn non_empty_opt(s: &str) -> Option<String> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_owned())
    }
}
