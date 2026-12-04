//! Sync, presence, preferences, widgets, media creation, and OCR methods on `CanvasClientCore`.

use crate::CanvasClientCore;
use crate::media_create::create_media_from_json;
use crate::widget_spec::parse_widget_create_spec;
use canvas_engine::InkOcrResult;
use canvas_math::Vec2;
use canvas_schema::{AgentTurnId, ClientId, ClientKind, NodeId, SyncServerMsg, ToolPreferences};

#[expect(clippy::cast_possible_truncation, reason = "OCR confidence fits f32")]
fn parse_ocr_value(val: &serde_json::Value) -> Option<(NodeId, InkOcrResult)> {
    let node_id = val
        .get("node_id")
        .and_then(serde_json::Value::as_str)
        .filter(|s| !s.is_empty())?;
    let ocr_text = val.get("ocr_text").and_then(serde_json::Value::as_str)?;
    let confidence = val
        .get("confidence")
        .and_then(serde_json::Value::as_f64)
        .map_or(1.0_f32, |c| c as f32);
    let lang = val
        .get("lang")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    let updated_at_ms = val
        .get("updated_at_ms")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(0);
    Some((
        NodeId(node_id.to_owned()),
        InkOcrResult {
            ocr_text: ocr_text.to_owned(),
            confidence,
            lang,
            updated_at_ms,
        },
    ))
}

impl CanvasClientCore {
    pub fn set_client_identity(&mut self, client_id: &str, display_name: &str, client_kind: &str) {
        self.engine.set_client_identity(
            ClientId(client_id.to_owned()),
            display_name.to_owned(),
            ClientKind::parse(client_kind),
        );
    }

    pub fn sync_connected(&mut self) {
        self.engine.sync_connected();
    }

    pub fn sync_disconnected(&mut self) {
        self.engine.sync_disconnected();
    }

    pub fn drain_sync_outbox_json(&mut self) -> String {
        serde_json::to_string(&self.engine.drain_sync_outbox()).unwrap_or_else(|_| "[]".to_owned())
    }

    /// Decode and apply a JSON `SyncServerMsg`; returns `Ok(redraw_needed)`.
    ///
    /// # Errors
    /// Returns an error string when JSON parsing fails.
    pub fn receive_sync_msg_json(&mut self, msg_json: &str) -> Result<bool, String> {
        let msg: SyncServerMsg =
            serde_json::from_str(msg_json).map_err(|e| format!("invalid sync msg JSON: {e}"))?;
        Ok(self.engine.receive_sync_msg(msg))
    }

    /// Decode and apply a `CANV1` binary snapshot; returns `Ok(changed)`.
    ///
    /// # Errors
    /// Returns a decode error string on corrupt binary payload.
    pub fn receive_snapshot_bin(&mut self, bytes: &[u8]) -> Result<bool, String> {
        self.engine.receive_snapshot_bin(bytes)
    }

    /// Export authoritative board state as a `CANV1` binary snapshot.
    ///
    /// # Errors
    /// Returns an encode error string on serialization failure.
    pub fn export_snapshot_bin(&self) -> Result<Vec<u8>, String> {
        self.engine.export_snapshot_bin()
    }

    #[must_use]
    pub const fn last_seen_seq(&self) -> u64 {
        self.engine.last_seen_seq()
    }

    pub fn queue_presence(&mut self, screen_x: f64, screen_y: f64, visible: bool) {
        let pos = visible.then(|| Vec2::new(screen_x, screen_y));
        self.engine.queue_presence_screen(pos);
    }

    pub fn step_presence(&mut self, dt_secs: f64) -> u8 {
        self.engine.step_presence(dt_secs).to_bits()
    }

    #[must_use]
    pub fn remote_peers_screen_json(&self) -> String {
        serde_json::to_string(&self.engine.remote_peers_screen())
            .unwrap_or_else(|_| "[]".to_owned())
    }

    #[must_use]
    pub fn sync_pending_count(&self) -> usize {
        self.engine.sync.pending_count()
    }

    pub fn undo_agent_turn(&mut self, turn_id: &str) -> bool {
        self.engine
            .undo_agent_turn(&AgentTurnId(turn_id.to_owned()))
    }

    #[must_use]
    pub fn tool_prefs_json(&self) -> String {
        serde_json::to_string(&self.engine.prefs).unwrap_or_else(|_| "{}".to_owned())
    }

    pub fn apply_tool_prefs_json(&mut self, prefs_json: &str) -> bool {
        let Ok(prefs) = serde_json::from_str::<ToolPreferences>(prefs_json) else {
            return false;
        };
        self.engine.prefs = prefs;
        true
    }

    #[must_use]
    pub fn widget_html(&self, node_id: &str) -> Option<String> {
        self.engine.widget_html(node_id).map(str::to_owned)
    }

    #[must_use]
    pub fn visible_widgets_json(&self, viewport_w: f64, viewport_h: f64) -> String {
        serde_json::to_string(
            &self
                .engine
                .visible_widgets(Vec2::new(viewport_w, viewport_h)),
        )
        .unwrap_or_else(|_| "[]".to_owned())
    }

    #[must_use]
    pub fn active_widget_session_json(&self) -> String {
        serde_json::to_string(&self.engine.active_widget_session())
            .unwrap_or_else(|_| "null".to_owned())
    }

    pub fn begin_widget_interaction_json(&mut self, node_id: &str) -> String {
        serde_json::to_string(
            &self
                .engine
                .begin_widget_interaction(&NodeId(node_id.to_owned())),
        )
        .unwrap_or_else(|_| "null".to_owned())
    }

    pub fn begin_widget_interaction_at_json(&mut self, world_x: f64, world_y: f64) -> String {
        serde_json::to_string(
            &self
                .engine
                .begin_widget_interaction_at(Vec2::new(world_x, world_y)),
        )
        .unwrap_or_else(|_| "null".to_owned())
    }

    pub fn end_widget_interaction(&mut self) {
        self.engine.end_widget_interaction();
    }

    pub fn set_widget_paused(&mut self, node_id: &str, paused: bool) -> bool {
        self.engine
            .set_widget_paused(&NodeId(node_id.to_owned()), paused)
    }

    pub fn toggle_widget_paused(&mut self, node_id: &str) -> bool {
        self.engine
            .toggle_widget_paused(&NodeId(node_id.to_owned()))
    }

    pub fn set_widget_title(&mut self, node_id: &str, title: &str) -> bool {
        self.engine
            .set_widget_title(&NodeId(node_id.to_owned()), title)
    }

    pub fn set_editing_widget(&mut self, node_id: Option<&str>) {
        let parsed = node_id
            .filter(|s| !s.is_empty())
            .map(|s| NodeId(s.to_owned()));
        self.engine.set_editing_widget(parsed);
    }

    /// Create a widget from JSON (`{ bundle_id, title?, html?, state_json?, summary?, bounds? }`).
    ///
    /// # Errors
    /// Returns a descriptive error string when JSON/bounds are invalid or creation is rejected.
    pub fn create_widget_json(&mut self, spec_json: &str) -> Result<String, String> {
        let (bounds, spec) =
            parse_widget_create_spec(spec_json, self.last_viewport, self.engine.camera)?;
        self.engine
            .create_widget(bounds, spec)
            .map(|id| id.0)
            .map_err(|rej| format!("create_widget rejected: {rej:?}"))
    }

    pub fn create_media_json(&mut self, spec_json: &str) -> String {
        create_media_from_json(&mut self.engine, spec_json)
    }

    pub fn resize_node(&mut self, node_id: &str, width: f64, height: f64) -> bool {
        self.engine
            .resize_node(&NodeId(node_id.to_owned()), width, height)
    }

    pub fn update_widget_state(
        &mut self,
        node_id: &str,
        state_json: &str,
        summary: Option<String>,
    ) -> bool {
        self.engine
            .update_widget_state(&NodeId(node_id.to_owned()), state_json, summary)
    }

    pub fn update_widget_runtime(
        &mut self,
        node_id: &str,
        snapshot_data_url: Option<String>,
        error_message: Option<String>,
    ) -> bool {
        self.engine.update_widget_runtime(
            &NodeId(node_id.to_owned()),
            snapshot_data_url,
            error_message,
        )
    }

    #[must_use]
    pub fn pending_ocr_strokes_json(&self) -> String {
        serde_json::to_string(&self.engine.pending_ocr_strokes())
            .unwrap_or_else(|_| "[]".to_owned())
    }

    #[must_use]
    pub fn pending_ocr_count(&self) -> usize {
        self.engine.pending_ocr_count()
    }

    #[must_use]
    pub fn pending_ocr_strokes_limited_json(&self, max_strokes: usize) -> String {
        serde_json::to_string(&self.engine.pending_ocr_strokes_limited(max_strokes))
            .unwrap_or_else(|_| "[]".to_owned())
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "finite ms timestamp fits i64"
    )]
    pub fn apply_ink_ocr(
        &mut self,
        node_and_text: (&str, &str),
        confidence: f32,
        lang: Option<String>,
        updated_at_ms: f64,
    ) -> bool {
        let (node_id, ocr_text) = node_and_text;
        let ts = if updated_at_ms.is_finite() {
            updated_at_ms as i64
        } else {
            0
        };
        self.engine.apply_ink_ocr(
            &NodeId(node_id.to_owned()),
            InkOcrResult {
                ocr_text: ocr_text.to_owned(),
                confidence,
                lang,
                updated_at_ms: ts,
            },
        )
    }

    pub fn apply_ink_ocr_json(&mut self, payload_json: &str) -> bool {
        let Ok(val) = serde_json::from_str::<serde_json::Value>(payload_json) else {
            return false;
        };
        let Some((id, result)) = parse_ocr_value(&val) else {
            return false;
        };
        self.engine.apply_ink_ocr(&id, result)
    }

    pub fn apply_ink_ocr_batch_json(&mut self, payload_json: &str) -> usize {
        let Ok(items) = serde_json::from_str::<Vec<serde_json::Value>>(payload_json) else {
            return 0;
        };
        let batch: Vec<_> = items.iter().filter_map(parse_ocr_value).collect();
        if batch.is_empty() {
            return 0;
        }
        self.engine.apply_ink_ocr_batch(batch)
    }
}
