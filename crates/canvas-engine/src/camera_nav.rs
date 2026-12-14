//! Pure camera framing, fit-to-content, fit-to-selection, and center-preserving zoom helpers.

use crate::{CanvasEngine, MAX_CAMERA_ORIGIN, is_safe_camera};
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{Node, NodeId};
use canvas_sync::BoardDoc;
use std::collections::BTreeSet;

/// Default screen-space padding (CSS/pt px) around content when fitting a whole board.
pub const FIT_CONTENT_PAD_PX: f64 = 72.0;
/// Maximum auto-fit zoom for a whole board so single small items open at calm 100% scale.
pub const FIT_CONTENT_MAX_ZOOM: f64 = 1.0;
/// Default screen-space padding around selected nodes when fitting a selection.
pub const FIT_SELECTION_PAD_PX: f64 = 80.0;
/// Maximum zoom when fitting a user-chosen selection.
pub const FIT_SELECTION_MAX_ZOOM: f64 = 2.0;

#[derive(Debug, Clone, Copy)]
struct BoundsAccum {
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
    sum_cx: f64,
    sum_cy: f64,
    count: u64,
}

impl BoundsAccum {
    const fn new() -> Self {
        Self {
            min_x: f64::INFINITY,
            min_y: f64::INFINITY,
            max_x: f64::NEG_INFINITY,
            max_y: f64::NEG_INFINITY,
            sum_cx: 0.0,
            sum_cy: 0.0,
            count: 0,
        }
    }

    fn push_node(&mut self, node: &Node) {
        if !node.has_valid_geometry() {
            return;
        }
        let w = node.bounds.width.max(0.0);
        let h = node.bounds.height.max(0.0);
        self.min_x = self.min_x.min(node.bounds.x);
        self.min_y = self.min_y.min(node.bounds.y);
        self.max_x = self.max_x.max(node.bounds.x + w);
        self.max_y = self.max_y.max(node.bounds.y + h);
        self.sum_cx += node.bounds.x + w * 0.5;
        self.sum_cy += node.bounds.y + h * 0.5;
        self.count = self.count.saturating_add(1);
    }

    fn finish(self) -> Option<(Rect, Vec2)> {
        if self.count == 0
            || !(self.min_x.is_finite()
                && self.min_y.is_finite()
                && self.max_x.is_finite()
                && self.max_y.is_finite())
        {
            return None;
        }
        let rect = Rect::new(
            self.min_x,
            self.min_y,
            (self.max_x - self.min_x).max(1.0),
            (self.max_y - self.min_y).max(1.0),
        );
        #[expect(clippy::cast_precision_loss, reason = "node counts fit f64 cleanly")]
        let denom = self.count as f64;
        let centroid = Vec2::new(
            (self.sum_cx / denom).clamp(self.min_x, self.max_x),
            (self.sum_cy / denom).clamp(self.min_y, self.max_y),
        );
        Some((rect, centroid))
    }
}

/// Frame `bounds` cleanly inside `viewport` with `pad` CSS/pt margin and zoom capped at `max_zoom`.
///
/// When `bounds` is too vast to fit even at `Camera::MIN_ZOOM`, `overflow_focus` (if provided,
/// e.g. the node-count centroid) is centered so huge sparse boards land squarely on their dense
/// content cluster rather than an empty bounding-box midpoint.
#[must_use]
pub fn compute_bounds_fit_camera(
    bounds: Rect,
    viewport: Vec2,
    pad: f64,
    max_zoom: f64,
    overflow_focus: Option<Vec2>,
) -> Camera {
    let vw = if viewport.x.is_finite() {
        viewport.x.max(64.0)
    } else {
        1280.0
    };
    let vh = if viewport.y.is_finite() {
        viewport.y.max(64.0)
    } else {
        720.0
    };
    let safe_pad = pad.max(0.0).min((vw.min(vh) * 0.25).max(16.0));
    let cw = bounds.width.max(1.0);
    let ch = bounds.height.max(1.0);
    let horiz_zoom = (vw - safe_pad * 2.0).max(32.0) / cw;
    let vert_zoom = (vh - safe_pad * 2.0).max(32.0) / ch;
    let raw_zoom = horiz_zoom.min(vert_zoom);
    let upper = Camera::clamped_zoom(max_zoom);
    let zoom = raw_zoom.clamp(Camera::MIN_ZOOM, upper);
    let focus = if raw_zoom < Camera::MIN_ZOOM {
        overflow_focus.unwrap_or_else(|| Vec2::new(bounds.x + cw * 0.5, bounds.y + ch * 0.5))
    } else {
        Vec2::new(bounds.x + cw * 0.5, bounds.y + ch * 0.5)
    };
    let view_w = vw / zoom;
    let view_h = vh / zoom;
    Camera {
        origin: Vec2::new(focus.x - view_w * 0.5, focus.y - view_h * 0.5),
        zoom,
    }
}

/// Compute an interactive fit-to-content camera for all valid nodes in `doc`
/// (excluding comment pins unless the board contains only comments).
#[must_use]
pub fn compute_doc_fit_camera(doc: &BoardDoc, viewport: Vec2) -> Option<Camera> {
    let mut accum = BoundsAccum::new();
    for node in doc.nodes.values() {
        if !node.is_comment() {
            accum.push_node(node);
        }
    }
    let result = accum.finish().or_else(|| {
        let mut comment_accum = BoundsAccum::new();
        for node in doc.nodes.values() {
            if node.is_comment() {
                comment_accum.push_node(node);
            }
        }
        comment_accum.finish()
    });
    let (rect, centroid) = result?;
    Some(compute_bounds_fit_camera(
        rect,
        viewport,
        FIT_CONTENT_PAD_PX,
        FIT_CONTENT_MAX_ZOOM,
        Some(centroid),
    ))
}

/// Compute a fit-to-selection camera for currently selected nodes in `doc`.
#[must_use]
pub fn compute_selection_fit_camera(
    doc: &BoardDoc,
    selection: &BTreeSet<NodeId>,
    viewport: Vec2,
) -> Option<Camera> {
    if selection.is_empty() {
        return None;
    }
    let mut accum = BoundsAccum::new();
    for id in selection {
        if let Some(node) = doc.nodes.get(id) {
            accum.push_node(node);
        }
    }
    let (rect, centroid) = accum.finish()?;
    Some(compute_bounds_fit_camera(
        rect,
        viewport,
        FIT_SELECTION_PAD_PX,
        FIT_SELECTION_MAX_ZOOM,
        Some(centroid),
    ))
}

/// Reset zoom to `1.0` (100%) while keeping the current viewport center fixed in world space.
#[must_use]
pub fn zoom_to_actual_size(camera: Camera, viewport: Vec2) -> Camera {
    let vw = if viewport.x.is_finite() && viewport.x > 0.0 {
        viewport.x
    } else {
        1280.0
    };
    let vh = if viewport.y.is_finite() && viewport.y > 0.0 {
        viewport.y
    } else {
        720.0
    };
    let cur_zoom = Camera::clamped_zoom(camera.zoom);
    let center_world = Vec2::new(
        camera.origin.x + (vw * 0.5) / cur_zoom,
        camera.origin.y + (vh * 0.5) / cur_zoom,
    );
    Camera {
        origin: Vec2::new(center_world.x - vw * 0.5, center_world.y - vh * 0.5),
        zoom: 1.0,
    }
}

impl CanvasEngine {
    /// Reset camera to world origin `(0, 0)` at `100%` zoom.
    pub fn reset_camera(&mut self) {
        self.camera = Camera::default();
    }

    /// Set camera origin and zoom directly when finite and within safe bounds.
    pub fn set_camera(&mut self, origin_x: f64, origin_y: f64, zoom: f64) -> bool {
        let next = Camera {
            origin: Vec2::new(origin_x, origin_y),
            zoom: Camera::clamped_zoom(zoom),
        };
        if !is_safe_camera(next) {
            return false;
        }
        self.camera = next;
        true
    }

    /// Reset zoom to `100%` while preserving the current viewport center in world space.
    pub fn zoom_to_actual_size(&mut self, viewport: Vec2) {
        let next = zoom_to_actual_size(self.camera, viewport);
        if is_safe_camera(next) {
            self.camera = next;
        }
    }

    /// Zoom around the center of `viewport` by `factor`.
    pub fn zoom_center(&mut self, viewport: Vec2, factor: f64) {
        if !viewport.is_finite()
            || viewport.x < 0.0
            || viewport.y < 0.0
            || viewport.x > MAX_CAMERA_ORIGIN
            || viewport.y > MAX_CAMERA_ORIGIN
        {
            return;
        }
        let anchor = Vec2::new(viewport.x * 0.5, viewport.y * 0.5);
        let next = self.camera.zoom_around(anchor, factor);
        if is_safe_camera(next) {
            self.camera = next;
        }
    }

    /// Frame all board content inside `viewport` (or reset to origin if the board is empty).
    pub fn fit_to_content(&mut self, viewport: Vec2) -> bool {
        let target = compute_doc_fit_camera(&self.sync.view_doc, viewport).unwrap_or_default();
        if !is_safe_camera(target) {
            return false;
        }
        self.camera = target;
        true
    }

    /// Frame the currently selected nodes inside `viewport`; returns `false` if nothing is selected.
    pub fn fit_to_selection(&mut self, viewport: Vec2) -> bool {
        let Some(target) =
            compute_selection_fit_camera(&self.sync.view_doc, &self.selection, viewport)
        else {
            return false;
        };
        if !is_safe_camera(target) {
            return false;
        }
        self.camera = target;
        true
    }

    /// True when the board contains at least one valid node and zero nodes intersect the current viewport.
    #[must_use]
    pub fn is_content_offscreen(&self) -> bool {
        if self.sync.view_doc.nodes.is_empty()
            || !self.viewport.is_finite()
            || self.viewport.x <= 0.0
            || self.viewport.y <= 0.0
        {
            return false;
        }
        let zoom = Camera::clamped_zoom(self.camera.zoom);
        let view_world = Rect::new(
            self.camera.origin.x,
            self.camera.origin.y,
            (self.viewport.x / zoom).max(0.0),
            (self.viewport.y / zoom).max(0.0),
        );
        if self.scratch.spatial_index.rank_len() > 0 {
            return !self.scratch.spatial_index.has_exact_in_rect(view_world);
        }
        let mut any_valid = false;
        for node in self.sync.view_doc.nodes.values() {
            if !node.has_valid_geometry() {
                continue;
            }
            any_valid = true;
            if node.bounds.intersects(view_world) {
                return false;
            }
        }
        any_valid
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use canvas_math::Oklch;
    use canvas_schema::{BoardId, CardStyle, NodeKind};
    use std::collections::BTreeMap;

    fn card(id: &str, x: f64, y: f64, w: f64, h: f64) -> Node {
        Node {
            id: NodeId(id.to_owned()),
            parent: None,
            bounds: Rect::new(x, y, w, h),
            rotation_rad: 0.0,
            z_order: format!("a{id}"),
            kind: NodeKind::Card {
                text_key: id.to_owned(),
                fill: Oklch::new(0.95, 0.0, 0.0, 1.0),
                style: CardStyle::card(),
            },
            extra: BTreeMap::new(),
        }
    }

    #[test]
    fn empty_doc_returns_none() {
        let doc = BoardDoc::new(BoardId("empty".to_owned()));
        assert!(compute_doc_fit_camera(&doc, Vec2::new(1280.0, 800.0)).is_none());
    }

    #[test]
    fn single_small_card_caps_zoom_at_one_hundred_percent() {
        let mut doc = BoardDoc::new(BoardId("single".to_owned()));
        let n = card("c1", 5000.0, 3000.0, 200.0, 120.0);
        doc.nodes.insert(n.id.clone(), n);
        let cam = compute_doc_fit_camera(&doc, Vec2::new(1200.0, 800.0)).expect("fit camera");
        assert!((cam.zoom - 1.0).abs() < 1e-9);
        // Card center (5100, 3060) sits at viewport center (600, 400).
        assert!((cam.origin.x - 4500.0).abs() < 1e-6);
        assert!((cam.origin.y - 2660.0).abs() < 1e-6);
    }

    #[test]
    fn huge_sparse_board_focuses_dense_cluster_at_min_zoom() {
        let mut doc = BoardDoc::new(BoardId("huge".to_owned()));
        // One distant outlier at (0, 0) plus a cluster of 20 cards around (40000, 16000) and one at (52000, 89000).
        doc.nodes.insert(
            NodeId("outlier_tl".to_owned()),
            card("outlier_tl", 0.0, 0.0, 100.0, 100.0),
        );
        doc.nodes.insert(
            NodeId("outlier_br".to_owned()),
            card("outlier_br", 52_000.0, 89_000.0, 300.0, 300.0),
        );
        for i in 0..20 {
            let id = format!("cluster_{i}");
            let offset = f64::from(i) * 50.0;
            doc.nodes.insert(
                NodeId(id.clone()),
                card(&id, 40_000.0 + offset, 16_000.0 + offset, 200.0, 150.0),
            );
        }
        let vp = Vec2::new(1400.0, 900.0);
        let cam = compute_doc_fit_camera(&doc, vp).expect("fit camera");
        assert!((cam.zoom - Camera::MIN_ZOOM).abs() < 1e-9);
        let view = Rect::new(cam.origin.x, cam.origin.y, vp.x / cam.zoom, vp.y / cam.zoom);
        // Main cluster at (40500, 16500) must be visible inside the viewport!
        assert!(view.intersects(Rect::new(40_000.0, 16_000.0, 1000.0, 1000.0)));
    }

    #[test]
    fn zoom_to_actual_size_preserves_viewport_center() {
        let vp = Vec2::new(1000.0, 600.0);
        let cam = Camera {
            origin: Vec2::new(2000.0, 1000.0),
            zoom: 0.25,
        };
        // Center world before: (2000 + 500/0.25, 1000 + 300/0.25) = (4000, 2200)
        let next = zoom_to_actual_size(cam, vp);
        assert!((next.zoom - 1.0).abs() < 1e-9);
        assert!((next.origin.x - 3500.0).abs() < 1e-6);
        assert!((next.origin.y - 1900.0).abs() < 1e-6);
    }

    #[test]
    fn selection_fit_frames_only_selected_nodes() {
        let mut doc = BoardDoc::new(BoardId("sel".to_owned()));
        doc.nodes
            .insert(NodeId("a".to_owned()), card("a", 0.0, 0.0, 100.0, 100.0));
        doc.nodes.insert(
            NodeId("b".to_owned()),
            card("b", 10_000.0, 5_000.0, 400.0, 200.0),
        );
        let mut sel = BTreeSet::new();
        sel.insert(NodeId("b".to_owned()));
        let cam = compute_selection_fit_camera(&doc, &sel, Vec2::new(1000.0, 600.0))
            .expect("selection fit");
        // Selection center (10200, 5100) sits at viewport center (500, 300).
        let center_x = cam.origin.x + 500.0 / cam.zoom;
        let center_y = cam.origin.y + 300.0 / cam.zoom;
        assert!((center_x - 10_200.0).abs() < 1e-6);
        assert!((center_y - 5_100.0).abs() < 1e-6);
    }
}
