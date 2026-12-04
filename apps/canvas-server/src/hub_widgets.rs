use super::{BoardHub, finish_agent_outcome};
use canvas_engine::resolve_command;
use canvas_math::Rect;
use canvas_schema::{AgentTurnId, BoardId, Command, NodeId, NodeKind, is_safe_widget_snapshot_url};
use serde::{Deserialize, Serialize};
use std::sync::atomic::Ordering;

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

impl BoardHub {
    /// Update an existing `NodeKind::Widget` node via `resolve_command` + `persist_commit` + broadcast.
    ///
    /// # Errors
    /// Returns an error if validation fails or the target widget node does not exist.
    pub async fn update_agent_widget(
        &self,
        board_id: &BoardId,
        spec: &WidgetUpdateSpec,
    ) -> Result<u64, String> {
        if let Some(state_json) = spec.state_json.as_deref()
            && serde_json::from_str::<serde_json::Value>(state_json).is_err()
        {
            return Err("invalid widget state_json".to_owned());
        }
        if let Some(url) = spec.snapshot_data_url.as_deref()
            && !is_safe_widget_snapshot_url(url)
        {
            return Err("unsafe or oversized widget snapshot_data_url".to_owned());
        }

        let room = self.room(board_id).await;
        let op_id = self.next_agent_op_id();
        let (outcome, seq) = {
            let mut state = room.state.lock().await;
            if room.deleted.load(Ordering::Acquire) {
                return Err("board deleted".to_owned());
            }
            let Some(mut updated) = state.doc.nodes.get(&NodeId(spec.node_id.clone())).cloned()
            else {
                return Err(format!("widget node not found: {}", spec.node_id));
            };
            apply_widget_update_fields(&mut updated, spec)?;
            let cmd = Command::UpdateNodes {
                nodes: vec![updated],
                agent_turn: spec.agent_turn.clone(),
            };
            let patch =
                resolve_command(&state.doc, &cmd).map_err(|r| format!("rejected: {r:?}"))?;
            let outcome = state.handle_push(op_id, patch);
            self.persist_if_broadcast(board_id, &state, &outcome);
            (outcome, state.server_seq)
        };
        finish_agent_outcome(&room, outcome, seq)
    }

    /// Read pure-Rust cached widget snapshot(s) and state without spawning any browser.
    pub async fn widget_snapshots(
        &self,
        board_id: &BoardId,
        node_id: Option<&NodeId>,
    ) -> (u64, Vec<WidgetSnapshotRecord>) {
        let room = self.room(board_id).await;
        let state = room.state.lock().await;
        let records = state
            .doc
            .nodes
            .values()
            .filter(|n| node_id.is_none_or(|target| &n.id == target))
            .filter_map(|n| match &n.kind {
                NodeKind::Widget {
                    bundle_id,
                    state_json,
                    title,
                    snapshot_data_url,
                    summary,
                    error_message,
                    ..
                } => Some(WidgetSnapshotRecord {
                    node_id: n.id.0.clone(),
                    bundle_id: bundle_id.clone(),
                    title: title.clone(),
                    summary: summary.clone(),
                    state_json: state_json.clone(),
                    snapshot_data_url: snapshot_data_url.clone(),
                    error_message: error_message.clone(),
                    bounds: n.bounds,
                }),
                _ => None,
            })
            .collect();
        (state.server_seq, records)
    }

    /// Write OCR metadata back onto one or more `NodeKind::Ink` strokes via `persist_commit`.
    ///
    /// # Errors
    /// Returns an error if `updates` is empty, confidence is invalid, the board is deleted, or a stroke ID is missing.
    pub async fn write_ink_ocr(
        &self,
        board_id: &BoardId,
        updates: &[InkOcrWriteback],
        agent_turn: Option<AgentTurnId>,
    ) -> Result<(u64, usize), String> {
        if updates.is_empty() {
            return Err("missing OCR updates".to_owned());
        }
        for item in updates {
            if let Some(conf) = item.ocr_confidence
                && (!conf.is_finite() || !(0.0..=1.0).contains(&conf))
            {
                return Err(format!("invalid ocr_confidence for {}", item.node_id));
            }
        }
        let room = self.room(board_id).await;
        let op_id = self.next_agent_op_id();
        let (outcome, seq, count) = {
            let mut state = room.state.lock().await;
            if room.deleted.load(Ordering::Acquire) {
                return Err("board deleted".to_owned());
            }
            let mut next_nodes = Vec::with_capacity(updates.len());
            for item in updates {
                let Some(mut node) = state.doc.nodes.get(&NodeId(item.node_id.clone())).cloned()
                else {
                    return Err(format!("ink node not found: {}", item.node_id));
                };
                apply_ink_ocr_fields(&mut node, item)?;
                next_nodes.push(node);
            }
            let count = next_nodes.len();
            let cmd = Command::UpdateNodes {
                nodes: next_nodes,
                agent_turn,
            };
            let patch =
                resolve_command(&state.doc, &cmd).map_err(|r| format!("rejected: {r:?}"))?;
            let outcome = state.handle_push(op_id, patch);
            self.persist_if_broadcast(board_id, &state, &outcome);
            (outcome, state.server_seq, count)
        };
        let seq = finish_agent_outcome(&room, outcome, seq)?;
        Ok((seq, count))
    }
}

fn apply_widget_update_fields(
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
    if spec.mark_untrusted {
        node.set_untrusted_widget(true);
    }
    Ok(())
}

fn apply_ink_ocr_fields(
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
