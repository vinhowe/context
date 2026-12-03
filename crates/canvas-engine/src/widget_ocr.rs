use crate::CanvasEngine;
use crate::resolve::resolve_command;
use canvas_math::{Rect, Vec2};
use canvas_schema::{Command, InkStroke, Node, NodeId, NodeKind};
use serde::{Deserialize, Serialize};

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

/// Recognized handwriting OCR payload written back onto an ink stroke.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InkOcrResult {
    pub ocr_text: String,
    pub confidence: f32,
    pub lang: Option<String>,
    pub updated_at_ms: i64,
}

impl CanvasEngine {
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
