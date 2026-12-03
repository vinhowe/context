use crate::CanvasEngine;
use crate::geometry::{hit_test_leaf_node, rotated_rect_aabb};
use crate::resolve::resolve_command;
use crate::state::ToolState;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{
    Command, InkStroke, Node, NodeId, NodeKind, Rejection, is_safe_widget_snapshot_url,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Visible AI widget projected to screen coordinates for `WidgetLayer` / `WidgetOverlayView`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct VisibleWidget {
    pub node_id: String,
    pub bundle_id: String,
    pub title: Option<String>,
    pub html: Option<String>,
    pub state_json: String,
    pub snapshot_data_url: Option<String>,
    pub summary: Option<String>,
    pub error_message: Option<String>,
    pub screen_x: f64,
    pub screen_y: f64,
    pub screen_width: f64,
    pub screen_height: f64,
    pub rotation_rad: f64,
    pub zoom: f64,
    pub is_selected: bool,
    pub is_interacting: bool,
    pub is_paused: bool,
}

/// Ink stroke queued for background handwriting OCR with delta points decoded to world coords.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PendingOcrStroke {
    pub node_id: String,
    pub bounds: Rect,
    pub origin: Vec2,
    pub base_width: f32,
    pub abs_points: Vec<Vec2>,
    pub created_at_ms: i64,
    pub ocr_updated_at_ms: Option<i64>,
}

/// Specification for creating a new sandboxed widget node.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WidgetCreateSpec {
    pub bundle_id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub html: Option<String>,
    #[serde(default = "default_widget_state_json")]
    pub state_json: String,
    #[serde(default)]
    pub summary: Option<String>,
}

/// Recognized handwriting OCR payload written back onto an ink stroke.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InkOcrResult {
    pub ocr_text: String,
    pub confidence: f32,
    pub lang: Option<String>,
    pub updated_at_ms: i64,
}

fn default_widget_state_json() -> String {
    "{}".to_owned()
}

impl CanvasEngine {
    /// Project all viewport-intersecting `NodeKind::Widget` nodes into screen coordinates.
    #[must_use]
    pub fn visible_widgets(&self, viewport: Vec2) -> Vec<VisibleWidget> {
        let z = Camera::clamped_zoom(self.camera.zoom);
        let clamp = |v: f64| if v.is_finite() { v.max(0.0) } else { 0.0 };
        let (vp_w, vp_h) = (clamp(viewport.x), clamp(viewport.y));
        let view_world = Rect::new(
            self.camera.origin.x,
            self.camera.origin.y,
            (vp_w / z).min(f64::MAX),
            (vp_h / z).min(f64::MAX),
        );
        let interacting_id = match &self.tool {
            ToolState::InteractingWidget { node_id } => Some(node_id),
            _ => None,
        };
        let mut widgets: Vec<&Node> = self
            .sync
            .view_doc
            .nodes
            .values()
            .filter(|n| matches!(n.kind, NodeKind::Widget { .. }))
            .collect();
        widgets.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));

        widgets
            .into_iter()
            .filter(|node| rotated_rect_aabb(node.bounds, node.rotation_rad).intersects(view_world))
            .filter_map(|node| {
                project_visible_widget(self, node, interacting_id == Some(&node.id), z)
            })
            .collect()
    }

    /// Return the currently active widget interaction session, if any.
    #[must_use]
    pub fn active_widget_session(&self) -> Option<VisibleWidget> {
        let ToolState::InteractingWidget { node_id } = &self.tool else {
            return None;
        };
        let node = self.sync.view_doc.nodes.get(node_id)?;
        let z = Camera::clamped_zoom(self.camera.zoom);
        project_visible_widget(self, node, true, z)
    }

    /// Enter `ToolState::InteractingWidget` on `node_id`, selecting it exclusively.
    pub fn begin_widget_interaction(&mut self, node_id: &NodeId) -> Option<VisibleWidget> {
        let is_widget = self
            .sync
            .view_doc
            .nodes
            .get(node_id)
            .is_some_and(|n| matches!(n.kind, NodeKind::Widget { .. }));
        if !is_widget {
            return None;
        }
        if matches!(self.tool, ToolState::EditingText { .. }) {
            self.end_editing();
        }
        self.paused_widgets.remove(node_id);
        self.selection.clear();
        self.selection.insert(node_id.clone());
        self.tool = ToolState::InteractingWidget {
            node_id: node_id.clone(),
        };
        self.active_widget_session()
    }

    /// Hit-test a widget at world coordinates (for Web/iPad double-click or double-tap) and activate it.
    pub fn begin_widget_interaction_at(&mut self, world_pt: Vec2) -> Option<VisibleWidget> {
        if !world_pt.is_finite() {
            return None;
        }
        let leaf_id = hit_test_leaf_node(
            &self.sync.view_doc,
            &self.sync.text,
            world_pt,
            self.camera.zoom,
        )?;
        self.begin_widget_interaction(&leaf_id)
    }

    /// Exit `ToolState::InteractingWidget` back to `ToolState::Idle` while preserving selection.
    pub fn end_widget_interaction(&mut self) {
        if matches!(self.tool, ToolState::InteractingWidget { .. }) {
            self.tool = ToolState::Idle;
        }
    }

    /// Create a new sandboxed widget node through the unified `Command` choke point.
    ///
    /// # Errors
    /// Returns [`Rejection`] if bounds are invalid or ID resolution fails.
    pub fn create_widget(
        &mut self,
        bounds: Rect,
        spec: WidgetCreateSpec,
    ) -> Result<NodeId, Rejection> {
        let id = self.alloc_node_id("widget");
        let z_order = self.alloc_foreground_z_order();
        let state_json = if spec.state_json.trim().is_empty() {
            default_widget_state_json()
        } else {
            spec.state_json
        };
        let node = Node {
            id: id.clone(),
            parent: None,
            bounds,
            rotation_rad: 0.0,
            z_order,
            kind: NodeKind::Widget {
                bundle_id: spec.bundle_id,
                state_json,
                title: spec.title,
                html: spec.html,
                snapshot_data_url: None,
                summary: spec.summary,
                error_message: None,
            },
            extra: BTreeMap::new(),
        };
        self.dispatch(&Command::CreateNode {
            node,
            agent_turn: None,
        })?;
        Ok(id)
    }

    /// Update widget `state_json` (and optional `summary`) via undoable `Command::UpdateNodes`.
    pub fn update_widget_state(
        &mut self,
        node_id: &NodeId,
        state_json: &str,
        summary: Option<String>,
    ) -> bool {
        if serde_json::from_str::<serde_json::Value>(state_json).is_err() {
            return false;
        }
        let Some(mut next) = self.sync.view_doc.nodes.get(node_id).cloned() else {
            return false;
        };
        let NodeKind::Widget {
            state_json: cur_state,
            summary: cur_summary,
            ..
        } = &mut next.kind
        else {
            return false;
        };
        state_json.clone_into(cur_state);
        if let Some(next_summary) = summary {
            *cur_summary = if next_summary.trim().is_empty() {
                None
            } else {
                Some(next_summary)
            };
        }
        self.dispatch(&Command::UpdateNodes {
            nodes: vec![next],
            agent_turn: None,
        })
        .is_ok()
    }

    /// Update passive widget runtime metadata (`snapshot_data_url` / `error_message`) without polluting undo.
    pub fn update_widget_runtime(
        &mut self,
        node_id: &NodeId,
        snapshot_data_url: Option<String>,
        error_message: Option<String>,
    ) -> bool {
        if let Some(url) = snapshot_data_url.as_deref()
            && !is_safe_widget_snapshot_url(url)
        {
            return false;
        }
        let Some(existing) = self.sync.view_doc.nodes.get(node_id).cloned() else {
            return false;
        };
        let mut next = existing.clone();
        let NodeKind::Widget {
            snapshot_data_url: cur_snap,
            error_message: cur_err,
            ..
        } = &mut next.kind
        else {
            return false;
        };
        if let Some(url) = snapshot_data_url {
            *cur_snap = Some(url);
            if error_message.is_none() {
                *cur_err = None;
            }
        }
        if let Some(err) = error_message {
            *cur_err = if err.trim().is_empty() {
                None
            } else {
                Some(err)
            };
        }
        if next == existing {
            return true;
        }
        self.apply_non_undoable_update(next)
    }

    /// Count ink strokes that have not yet received OCR results (zero allocation/JSON overhead).
    #[must_use]
    pub fn pending_ocr_count(&self) -> usize {
        self.sync
            .view_doc
            .nodes
            .values()
            .filter(|node| {
                matches!(
                    &node.kind,
                    NodeKind::Ink(stroke)
                        if stroke.ocr_text.is_none()
                            && stroke.ocr_updated_at_ms.is_none()
                            && !stroke.points.is_empty()
                )
            })
            .count()
    }

    /// List all ink strokes with non-empty points that have not yet received OCR text.
    #[must_use]
    pub fn pending_ocr_strokes(&self) -> Vec<PendingOcrStroke> {
        self.pending_ocr_strokes_limited(usize::MAX)
    }

    /// List up to `max_strokes` oldest pending ink strokes for bounded background Vision OCR chunks.
    #[must_use]
    pub fn pending_ocr_strokes_limited(&self, max_strokes: usize) -> Vec<PendingOcrStroke> {
        if max_strokes == 0 {
            return Vec::new();
        }
        let mut refs: Vec<(i64, &Node, &InkStroke)> = self
            .sync
            .view_doc
            .nodes
            .values()
            .filter_map(|node| {
                let NodeKind::Ink(stroke) = &node.kind else {
                    return None;
                };
                if stroke.ocr_text.is_some()
                    || stroke.ocr_updated_at_ms.is_some()
                    || stroke.points.is_empty()
                {
                    return None;
                }
                Some((stroke.created_at_ms, node, stroke))
            })
            .collect();
        refs.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.id.0.cmp(&b.1.id.0)));
        refs.truncate(max_strokes);
        refs.into_iter()
            .map(|(created_at_ms, node, stroke)| PendingOcrStroke {
                node_id: node.id.0.clone(),
                bounds: node.bounds,
                origin: stroke.origin,
                base_width: stroke.base_width,
                abs_points: decode_abs_points(stroke),
                created_at_ms,
                ocr_updated_at_ms: stroke.ocr_updated_at_ms,
            })
            .collect()
    }

    /// Write background OCR results back onto an existing ink stroke without polluting the undo stack.
    pub fn apply_ink_ocr(&mut self, node_id: &NodeId, result: InkOcrResult) -> bool {
        self.apply_ink_ocr_batch(vec![(node_id.clone(), result)]) > 0
    }

    /// Write a batch of background OCR results in ONE atomic non-undoable `UpdateNodes` patch
    /// so large boards never spam hundreds of individual WebSocket `PushPatch` frames.
    pub fn apply_ink_ocr_batch(&mut self, items: Vec<(NodeId, InkOcrResult)>) -> usize {
        let mut updated_nodes: Vec<Node> = Vec::new();
        for (node_id, result) in items {
            if !result.confidence.is_finite() || !(0.0..=1.0).contains(&result.confidence) {
                continue;
            }
            let Some(mut next) = self.sync.view_doc.nodes.get(&node_id).cloned() else {
                continue;
            };
            let NodeKind::Ink(stroke) = &mut next.kind else {
                continue;
            };
            if result.ocr_text.trim().is_empty()
                && stroke
                    .ocr_text
                    .as_deref()
                    .is_some_and(|t| !t.trim().is_empty())
            {
                continue;
            }
            stroke.ocr_text = Some(result.ocr_text);
            stroke.ocr_confidence = Some(result.confidence);
            stroke.ocr_lang = result.lang.filter(|s| !s.trim().is_empty());
            stroke.ocr_updated_at_ms = Some(result.updated_at_ms);
            updated_nodes.push(next);
        }
        let count = updated_nodes.len();
        if count == 0 {
            return 0;
        }
        let cmd = Command::UpdateNodes {
            nodes: updated_nodes,
            agent_turn: None,
        };
        let Ok(patch) = resolve_command(&self.sync.view_doc, &cmd) else {
            return 0;
        };
        let _ = self.sync.queue_local_patch(patch);
        count
    }

    fn apply_non_undoable_update(&mut self, node: Node) -> bool {
        let cmd = Command::UpdateNodes {
            nodes: vec![node],
            agent_turn: None,
        };
        let Ok(patch) = resolve_command(&self.sync.view_doc, &cmd) else {
            return false;
        };
        let _ = self.sync.queue_local_patch(patch);
        true
    }
}

fn project_visible_widget(
    engine: &CanvasEngine,
    node: &Node,
    is_interacting: bool,
    zoom: f64,
) -> Option<VisibleWidget> {
    let NodeKind::Widget {
        bundle_id,
        state_json,
        title,
        html,
        snapshot_data_url,
        summary,
        error_message,
    } = &node.kind
    else {
        return None;
    };
    let top_left = engine
        .camera
        .world_to_screen(Vec2::new(node.bounds.x, node.bounds.y));
    Some(VisibleWidget {
        node_id: node.id.0.clone(),
        bundle_id: bundle_id.clone(),
        title: title.clone(),
        html: html.clone(),
        state_json: state_json.clone(),
        snapshot_data_url: snapshot_data_url.clone(),
        summary: summary.clone(),
        error_message: error_message.clone(),
        screen_x: top_left.x,
        screen_y: top_left.y,
        screen_width: node.bounds.width * zoom,
        screen_height: node.bounds.height * zoom,
        rotation_rad: node.rotation_rad,
        zoom,
        is_selected: engine.selection.contains(&node.id),
        is_interacting,
        is_paused: engine.is_widget_paused(&node.id),
    })
}

fn decode_abs_points(stroke: &InkStroke) -> Vec<Vec2> {
    let mut cur = stroke.origin;
    let mut abs = Vec::with_capacity(stroke.points.len());
    for pt in &stroke.points {
        cur = Vec2::new(cur.x + f64::from(pt.dx), cur.y + f64::from(pt.dy));
        abs.push(cur);
    }
    abs
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{KeyPress, ToolMode};
    use canvas_schema::{BoardId, InputEvent, StylusSample};

    fn sample(x: f64, y: f64, ts: i64) -> StylusSample {
        StylusSample {
            screen: Vec2::new(x, y),
            timestamp_ms: ts,
            pressure: 0.6,
            tilt_x: 0.0,
            tilt_y: 0.0,
            is_predicted: false,
        }
    }

    fn make_test_widget(engine: &mut CanvasEngine) -> NodeId {
        engine
            .create_widget(
                Rect::new(100.0, 100.0, 300.0, 200.0),
                WidgetCreateSpec {
                    bundle_id: "ai.pomodoro".to_owned(),
                    title: Some("Focus Timer".to_owned()),
                    html: Some("<div>25:00</div>".to_owned()),
                    state_json: r#"{"minutes":25}"#.to_owned(),
                    summary: Some("25m remaining".to_owned()),
                },
            )
            .unwrap()
    }

    #[test]
    fn widget_visible_and_hit_test_activate() {
        let mut engine = CanvasEngine::new(BoardId("w-life".to_owned()));
        let wid = make_test_widget(&mut engine);

        let visible = engine.visible_widgets(Vec2::new(1280.0, 800.0));
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0].node_id, wid.0);
        assert!(!visible[0].is_interacting);

        let session = engine
            .begin_widget_interaction_at(Vec2::new(150.0, 150.0))
            .unwrap();
        assert!(session.is_interacting);
        assert!(engine.active_widget_session().is_some());
        assert!(engine.selection.contains(&wid));
        assert!(engine.selection_overlay().handles.is_empty());
    }

    #[test]
    fn widget_escape_exits_interaction_preserving_selection() {
        let mut engine = CanvasEngine::new(BoardId("w-esc".to_owned()));
        let wid = make_test_widget(&mut engine);
        assert!(engine.begin_widget_interaction(&wid).is_some());

        let esc1 = engine.handle_key_down(
            &KeyPress {
                key: "Escape",
                code: "Escape",
                mods: 0,
                now_ms: 100,
            },
            Vec2::new(1280.0, 800.0),
        );
        assert!(esc1.handled);
        assert!(engine.active_widget_session().is_none());
        assert!(engine.selection.contains(&wid));
        assert!(!engine.selection_overlay().handles.is_empty());

        let esc2 = engine.handle_key_down(
            &KeyPress {
                key: "Escape",
                code: "Escape",
                mods: 0,
                now_ms: 200,
            },
            Vec2::new(1280.0, 800.0),
        );
        assert!(esc2.handled);
        assert!(engine.selection.is_empty());
    }

    #[test]
    fn pointer_down_exits_widget_interaction() {
        let mut engine = CanvasEngine::new(BoardId("w-exit".to_owned()));
        let wid = make_test_widget(&mut engine);
        assert!(engine.begin_widget_interaction(&wid).is_some());
        engine.pointer_down_unified(sample(10.0, 10.0, 300), 0, false);
        assert!(engine.active_widget_session().is_none());
    }

    #[test]
    fn widget_state_is_undoable_while_runtime_snapshot_and_error_do_not_pollute_undo() {
        let mut engine = CanvasEngine::new(BoardId("w-rt".to_owned()));
        let wid = engine
            .create_widget(
                Rect::new(20.0, 30.0, 240.0, 160.0),
                WidgetCreateSpec {
                    bundle_id: "ai.counter".to_owned(),
                    title: Some("Counter".to_owned()),
                    html: None,
                    state_json: r#"{"count":0}"#.to_owned(),
                    summary: None,
                },
            )
            .unwrap();

        assert!(engine.update_widget_state(&wid, r#"{"count":1}"#, Some("count=1".to_owned())));
        // Invalid JSON is rejected.
        assert!(!engine.update_widget_state(&wid, "{broken", None));

        // Unsafe snapshot URL is rejected.
        assert!(!engine.update_widget_runtime(&wid, Some("javascript:alert(1)".to_owned()), None));
        assert!(!engine.update_widget_runtime(
            &wid,
            Some("data:image/svg+xml,<svg><script>x</script></svg>".to_owned()),
            None
        ));

        // Safe snapshot + error updates succeed without adding undo entries.
        assert!(engine.update_widget_runtime(
            &wid,
            Some("data:image/png;base64,iVBORw0KGgo=".to_owned()),
            Some("Widget script timed out".to_owned()),
        ));
        assert!(engine.check_invariants().is_ok());

        // Only 2 undo entries exist (create_widget + update_widget_state), proving runtime update did not pollute undo.
        assert!(engine.undo());
        let after_undo = engine.doc().nodes.get(&wid).unwrap();
        match &after_undo.kind {
            NodeKind::Widget { state_json, .. } => assert_eq!(state_json, r#"{"count":0}"#),
            _ => panic!("expected widget"),
        }
        assert!(engine.undo());
        assert!(engine.doc().nodes.is_empty());
    }

    #[test]
    fn ink_ocr_pending_queue_and_writeback_do_not_pollute_undo() {
        let mut engine = CanvasEngine::new(BoardId("ocr".to_owned()));
        engine.set_tool_mode(ToolMode::Ink);
        engine.handle_input(&InputEvent::PointerDown(sample(10.0, 20.0, 100)));
        engine.handle_input(&InputEvent::PointerMove(vec![
            sample(30.0, 25.0, 110),
            sample(50.0, 20.0, 120),
        ]));
        engine.handle_input(&InputEvent::PointerUp(sample(60.0, 22.0, 130)));

        let pending = engine.pending_ocr_strokes();
        assert_eq!(pending.len(), 1);
        assert!(pending[0].abs_points.len() >= 2);
        let stroke_id = NodeId(pending[0].node_id.clone());

        // Out-of-range confidence rejected.
        assert!(!engine.apply_ink_ocr(
            &stroke_id,
            InkOcrResult {
                ocr_text: "notes".to_owned(),
                confidence: 1.2,
                lang: None,
                updated_at_ms: 500,
            },
        ));

        assert!(engine.apply_ink_ocr(
            &stroke_id,
            InkOcrResult {
                ocr_text: "Meeting notes".to_owned(),
                confidence: 0.94,
                lang: Some("en-US".to_owned()),
                updated_at_ms: 500,
            },
        ));
        assert!(engine.pending_ocr_strokes().is_empty());

        let tree = engine.semantic_tree();
        assert!(
            tree.reading_order
                .iter()
                .any(|n| n.label == "Handwriting: Meeting notes")
        );

        // Undo reverts the ink stroke itself in 1 step (OCR writeback did not push an undo entry).
        assert!(engine.undo());
        assert!(engine.doc().nodes.is_empty());
    }

    #[test]
    fn ocr_batch_applies_atomically_and_never_requeues_processed_strokes() {
        let mut engine = CanvasEngine::new(BoardId("ocr-batch".to_owned()));
        engine.sync.on_connected();
        let _ = engine.drain_sync_outbox();
        engine.set_tool_mode(ToolMode::Ink);
        for i in 0..50 {
            let x = f64::from(i) * 20.0;
            let t = 1000 + i64::from(i) * 50;
            engine.handle_input(&InputEvent::PointerDown(sample(x, 10.0, t)));
            engine.handle_input(&InputEvent::PointerMove(vec![sample(
                x + 8.0,
                14.0,
                t + 10,
            )]));
            engine.handle_input(&InputEvent::PointerUp(sample(x + 14.0, 16.0, t + 20)));
        }
        let _ = engine.drain_sync_outbox();

        assert_eq!(engine.pending_ocr_count(), 50);
        let chunk = engine.pending_ocr_strokes_limited(32);
        assert_eq!(chunk.len(), 32);

        let batch: Vec<(NodeId, InkOcrResult)> = chunk
            .iter()
            .enumerate()
            .map(|(idx, s)| {
                (
                    NodeId(s.node_id.clone()),
                    InkOcrResult {
                        ocr_text: if idx == 0 {
                            "Cluster header".to_owned()
                        } else {
                            String::new()
                        },
                        confidence: 0.9,
                        lang: Some("en-US".to_owned()),
                        updated_at_ms: 9999,
                    },
                )
            })
            .collect();
        let applied = engine.apply_ink_ocr_batch(batch);
        assert_eq!(applied, 32);
        assert_eq!(engine.pending_ocr_count(), 18);

        // Must emit ONE atomic PushPatch instead of 32 separate WS patches.
        let outbox = engine.drain_sync_outbox();
        assert_eq!(outbox.len(), 1);
    }

    #[test]
    fn binary_snapshot_round_trip_preserves_seq_nodes_and_overlay_flags() {
        let mut src = CanvasEngine::new(BoardId("bin-rt".to_owned()));
        let mut nodes = Vec::with_capacity(64);
        for i in 0..64 {
            nodes.push(Node {
                id: NodeId(format!("ink-{i}")),
                parent: None,
                bounds: Rect::new(f64::from(i) * 12.0, 0.0, 10.0, 10.0),
                rotation_rad: 0.0,
                z_order: format!("a{i:04}"),
                kind: NodeKind::Ink(canvas_schema::InkStroke {
                    origin: Vec2::new(f64::from(i) * 12.0, 0.0),
                    created_at_ms: 100 + i64::from(i),
                    color: canvas_math::Oklch::new(0.25, 0.02, 240.0, 1.0),
                    base_width: 2.5,
                    points: vec![canvas_schema::InkPointDelta {
                        dx: 5.0,
                        dy: 4.0,
                        dt_ms: 4,
                        pressure: 0.5,
                        tilt_x: 0.0,
                        tilt_y: 0.0,
                    }],
                    ocr_text: None,
                    ocr_confidence: None,
                    ocr_lang: None,
                    ocr_updated_at_ms: None,
                }),
                extra: std::collections::BTreeMap::new(),
            });
        }
        let msg = canvas_schema::SyncServerMsg::Snapshot {
            board_id: BoardId("bin-rt".to_owned()),
            server_seq: 42,
            nodes,
            acked_ops: Vec::new(),
            text_snapshot_b64: None,
        };
        let encoded = canvas_sync::encode_snapshot_bin(&msg).unwrap();
        assert!(src.receive_snapshot_bin(&encoded).unwrap());
        assert_eq!(src.last_seen_seq(), 42);
        assert_eq!(src.doc().nodes.len(), 64);
        assert_eq!(src.frame_overlay_flags(), 0);

        let re_exported = src.export_snapshot_bin().unwrap();
        let mut dst = CanvasEngine::new(BoardId("bin-rt".to_owned()));
        assert!(dst.receive_snapshot_bin(&re_exported).unwrap());
        assert_eq!(dst.last_seen_seq(), 42);
        assert_eq!(dst.doc().nodes.len(), 64);
    }

    #[test]
    fn prepare_frame_stays_within_two_ms_budget_with_widgets_and_ocr_ink() {
        let mut engine = CanvasEngine::new(BoardId("perf".to_owned()));
        for i in 0..40 {
            let x = f64::from(i % 8) * 220.0;
            let y = f64::from(i / 8) * 200.0;
            let _ = engine
                .create_widget(
                    Rect::new(x, y, 180.0, 140.0),
                    WidgetCreateSpec {
                        bundle_id: format!("ai.w{i}"),
                        title: Some(format!("Widget {i}")),
                        html: Some("<div>ok</div>".to_owned()),
                        state_json: r#"{"n":1}"#.to_owned(),
                        summary: Some("ok".to_owned()),
                    },
                )
                .unwrap();
        }
        engine.set_tool_mode(ToolMode::Ink);
        for i in 0..30 {
            let base = f64::from(i) * 20.0;
            engine.handle_input(&InputEvent::PointerDown(sample(
                base,
                10.0,
                100 + i64::from(i),
            )));
            engine.handle_input(&InputEvent::PointerMove(vec![
                sample(base + 15.0, 25.0, 105 + i64::from(i)),
                sample(base + 30.0, 15.0, 110 + i64::from(i)),
            ]));
            engine.handle_input(&InputEvent::PointerUp(sample(
                base + 40.0,
                20.0,
                115 + i64::from(i),
            )));
        }
        let vp = Vec2::new(1920.0, 1080.0);
        // Warm scratch allocations.
        let _ = engine.prepare_frame(vp);
        #[expect(
            clippy::disallowed_methods,
            reason = "frame-budget benchmark test timing"
        )]
        let start = std::time::Instant::now();
        for _ in 0..50 {
            let frame = engine.prepare_frame(vp);
            assert_eq!(frame.rect_count(), 360);
        }
        let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0 / 50.0;
        assert!(
            elapsed_ms <= 2.0,
            "prepare_frame average {elapsed_ms:.3}ms exceeded 2.0ms budget"
        );
    }
}
