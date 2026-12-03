//! Canonical geometry, hit-testing, and manual pause state for GPU-drawn widget header pills.

use crate::CanvasEngine;
use crate::geometry::rotated_rect_aabb;
use crate::scene::EffectiveScene;
use crate::state::ToolState;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{Node, NodeId, NodeKind};
use canvas_sync::BoardDoc;

pub(crate) const WIDGET_HEADER_HEIGHT_PX: f64 = 24.0;
pub(crate) const WIDGET_HEADER_GAP_PX: f64 = 4.0;
pub(crate) const WIDGET_PAUSE_BTN_PX: f64 = 24.0;
pub(crate) const WIDGET_HEADER_MIN_ZOOM: f64 = 0.35;
pub(crate) const WIDGET_HEADER_MIN_SCREEN_W: f64 = 110.0;
pub(crate) const WIDGET_HEADER_MAX_TOP_WORLD: f64 =
    (WIDGET_HEADER_HEIGHT_PX + WIDGET_HEADER_GAP_PX) / WIDGET_HEADER_MIN_ZOOM;

const PAD_LEFT_PX: f64 = 7.0;
const GRIP_ICON_PX: f64 = 12.0;
const GRIP_GAP_PX: f64 = 5.0;
const PAD_RIGHT_PX: f64 = 8.0;
const MAX_PILL_PX: f64 = 280.0;
const MIN_LABEL_PX: f64 = 24.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WidgetHeaderPart {
    Drag,
    Pause,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct WidgetHeaderLayout {
    pub(crate) pill: Rect,
    pub(crate) drag_rect: Rect,
    pub(crate) pause_rect: Option<Rect>,
    pub(crate) grip_rect: Rect,
    pub(crate) label_x: f64,
    pub(crate) label_max_w: f64,
}

#[must_use]
pub(crate) fn widget_header_title<'a>(title: Option<&'a str>, bundle_id: &'a str) -> &'a str {
    title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(bundle_id)
}

#[must_use]
fn estimate_label_px(text: &str) -> f64 {
    let mut px = 0.0_f64;
    for ch in text.chars().take(48) {
        px += match ch {
            ' ' | 'i' | 'l' | 'I' | '!' | '.' | ',' | ':' | ';' | '\'' | '|' | 'j' | 't' | 'f'
            | 'r' => 3.6,
            'm' | 'w' | 'M' | 'W' => 8.6,
            'A'..='Z' => 7.0,
            _ => 6.0,
        };
    }
    px + 6.0
}

/// Compute screen-normalized world-space rects for a widget's floating GPU header pill.
#[must_use]
pub(crate) fn widget_header_layout(
    node: &Node,
    bounds: Rect,
    rot: f64,
    zoom: f64,
) -> Option<WidgetHeaderLayout> {
    let NodeKind::Widget {
        bundle_id,
        title,
        error_message,
        ..
    } = &node.kind
    else {
        return None;
    };
    let z = Camera::clamped_zoom(zoom);
    let aabb = rotated_rect_aabb(bounds, rot);
    if z < WIDGET_HEADER_MIN_ZOOM || aabb.width * z < WIDGET_HEADER_MIN_SCREEN_W {
        return None;
    }
    let display_title = widget_header_title(title.as_deref(), bundle_id);
    let has_pause = bundle_id != "app.frame"
        && error_message
            .as_deref()
            .map(str::trim)
            .is_none_or(str::is_empty);
    let pause_px = if has_pause { WIDGET_PAUSE_BTN_PX } else { 0.0 };
    let chrome_px = PAD_LEFT_PX + GRIP_ICON_PX + GRIP_GAP_PX + PAD_RIGHT_PX;
    let max_pill_px = (aabb.width * z).min(MAX_PILL_PX);
    let min_pill_px = (chrome_px + MIN_LABEL_PX + pause_px).min(max_pill_px);
    let pill_px =
        (chrome_px + estimate_label_px(display_title) + pause_px).clamp(min_pill_px, max_pill_px);
    let drag_px = (pill_px - pause_px).max(0.0);
    let label_max_px = (drag_px - chrome_px).max(0.0);

    let h = WIDGET_HEADER_HEIGHT_PX / z;
    let gap = WIDGET_HEADER_GAP_PX / z;
    let pill = Rect::new(aabb.x, aabb.y - h - gap, pill_px / z, h);
    let drag_rect = Rect::new(pill.x, pill.y, drag_px / z, h);
    let pause_rect =
        has_pause.then(|| Rect::new(pill.x + drag_px / z, pill.y, WIDGET_PAUSE_BTN_PX / z, h));
    let grip_rect = Rect::new(
        pill.x + PAD_LEFT_PX / z,
        pill.y + (WIDGET_HEADER_HEIGHT_PX - GRIP_ICON_PX) * 0.5 / z,
        GRIP_ICON_PX / z,
        GRIP_ICON_PX / z,
    );
    Some(WidgetHeaderLayout {
        pill,
        drag_rect,
        pause_rect,
        grip_rect,
        label_x: pill.x + (PAD_LEFT_PX + GRIP_ICON_PX + GRIP_GAP_PX) / z,
        label_max_w: label_max_px / z,
    })
}

/// True when `node` is a widget whose GPU header pill intersects `view_world` at `zoom`.
#[must_use]
pub(crate) fn widget_header_intersects(
    node: &Node,
    scene: &EffectiveScene<'_>,
    view: (Rect, f64),
) -> bool {
    let (view_world, zoom) = view;
    widget_header_layout(
        node,
        scene.node_bounds_raw(node),
        scene.node_rotation(node),
        zoom,
    )
    .is_some_and(|h| h.pill.intersects(view_world))
}

/// Hit-test the top-most widget header pill (either its drag zone or pause toggle button).
#[must_use]
pub(crate) fn hit_widget_header_part(
    doc: &BoardDoc,
    world: Vec2,
    zoom: f64,
) -> Option<(NodeId, WidgetHeaderPart)> {
    let mut widgets: Vec<&Node> = doc
        .nodes
        .values()
        .filter(|n| !n.is_locked() && matches!(n.kind, NodeKind::Widget { .. }))
        .collect();
    widgets.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));
    for node in widgets.into_iter().rev() {
        let Some(layout) = widget_header_layout(node, node.bounds, node.rotation_rad, zoom) else {
            continue;
        };
        if !layout.pill.contains_point(world) {
            continue;
        }
        let part = if layout.pause_rect.is_some_and(|r| r.contains_point(world)) {
            WidgetHeaderPart::Pause
        } else {
            WidgetHeaderPart::Drag
        };
        return Some((node.id.clone(), part));
    }
    None
}

/// Hit-test only the draggable portion of any unlocked widget header pill in descending z-order.
#[must_use]
pub(crate) fn hit_widget_header_drag_nodes(
    nodes: &[&Node],
    world: Vec2,
    zoom: f64,
) -> Option<NodeId> {
    nodes
        .iter()
        .rev()
        .find(|n| {
            !n.is_locked()
                && widget_header_layout(n, n.bounds, n.rotation_rad, zoom)
                    .is_some_and(|l| l.drag_rect.contains_point(world))
        })
        .map(|n| n.id.clone())
}

impl CanvasEngine {
    /// Return whether a live widget is currently manually paused.
    #[must_use]
    pub fn is_widget_paused(&self, node_id: &NodeId) -> bool {
        self.paused_widgets.contains(node_id)
    }

    /// Explicitly pause or resume a live widget. Returns `true` if the widget exists and its pause
    /// state changed.
    pub fn set_widget_paused(&mut self, node_id: &NodeId, paused: bool) -> bool {
        let is_widget = self
            .sync
            .view_doc
            .nodes
            .get(node_id)
            .is_some_and(|n| matches!(n.kind, NodeKind::Widget { .. }));
        if !is_widget {
            return false;
        }
        let changed = if paused {
            if matches!(&self.tool, ToolState::InteractingWidget { node_id: id } if id == node_id) {
                self.end_widget_interaction();
            }
            self.paused_widgets.insert(node_id.clone())
        } else {
            self.paused_widgets.remove(node_id)
        };
        if changed {
            self.needs_redraw = true;
        }
        changed
    }

    /// Toggle a live widget's manual pause state and return the resulting `is_paused` value.
    pub fn toggle_widget_paused(&mut self, node_id: &NodeId) -> bool {
        let next = !self.is_widget_paused(node_id);
        let _ = self.set_widget_paused(node_id, next);
        self.is_widget_paused(node_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::canvas_icons::{CanvasIcon, canvas_icon_data};
    use crate::widget::WidgetCreateSpec;
    use canvas_schema::{BoardId, StylusSample};

    fn stylus(screen: Vec2, timestamp_ms: i64) -> StylusSample {
        StylusSample {
            screen,
            pressure: 0.5,
            tilt_x: 0.0,
            tilt_y: 0.0,
            timestamp_ms,
            is_predicted: false,
        }
    }

    fn sample_widget_engine() -> (CanvasEngine, NodeId) {
        let mut engine = CanvasEngine::new(BoardId("wh-test".to_owned()));
        let id = engine
            .create_widget(
                Rect::new(100.0, 120.0, 320.0, 240.0),
                WidgetCreateSpec {
                    bundle_id: "ai.demo".to_owned(),
                    title: Some("Three.js Demo".to_owned()),
                    html: Some("<div>hi</div>".to_owned()),
                    state_json: "{}".to_owned(),
                    summary: None,
                },
            )
            .expect("create widget");
        (engine, id)
    }

    #[test]
    fn exported_canvas_icons_have_geometry() {
        assert!(
            !canvas_icon_data(CanvasIcon::AlertTriangle)
                .segments
                .is_empty()
        );
        assert!(!canvas_icon_data(CanvasIcon::AlertTriangle).dots.is_empty());
        assert_eq!(canvas_icon_data(CanvasIcon::GripHorizontal).dots.len(), 6);
        assert!(!canvas_icon_data(CanvasIcon::Pause).segments.is_empty());
        assert!(!canvas_icon_data(CanvasIcon::Play).segments.is_empty());
    }

    #[test]
    fn pause_click_toggles_state_and_interaction_auto_resumes() {
        let (mut engine, id) = sample_widget_engine();
        let node = engine.sync.view_doc.nodes.get(&id).expect("node");
        let layout =
            widget_header_layout(node, node.bounds, node.rotation_rad, 1.0).expect("header layout");
        let pause_rect = layout.pause_rect.expect("pause button");
        let pause_center = Vec2::new(
            pause_rect.x + pause_rect.width * 0.5,
            pause_rect.y + pause_rect.height * 0.5,
        );
        let screen = engine.camera.world_to_screen(pause_center);
        assert_eq!(
            hit_widget_header_part(&engine.sync.view_doc, pause_center, 1.0),
            Some((id.clone(), WidgetHeaderPart::Pause))
        );

        engine.pointer_down_unified(stylus(screen, 10), 0, false);
        assert!(engine.is_widget_paused(&id));
        let vis = engine.visible_widgets(Vec2::new(1280.0, 800.0));
        assert!(vis.iter().any(|w| w.node_id == id.0 && w.is_paused));

        // Entering interaction auto-resumes paused widget.
        let session = engine.begin_widget_interaction(&id).expect("session");
        assert!(!session.is_paused);
        assert!(!engine.is_widget_paused(&id));
    }

    #[test]
    fn drag_pill_hits_widget_and_moves_it_even_when_selected() {
        let (mut engine, id) = sample_widget_engine();
        engine.selection.insert(id.clone());
        let node = engine.sync.view_doc.nodes.get(&id).expect("node");
        let orig = node.bounds;
        let layout =
            widget_header_layout(node, node.bounds, node.rotation_rad, 1.0).expect("header layout");
        let drag_center = Vec2::new(
            layout.drag_rect.x + layout.drag_rect.width * 0.5,
            layout.drag_rect.y + layout.drag_rect.height * 0.5,
        );
        let start = engine.camera.world_to_screen(drag_center);
        let end = Vec2::new(start.x + 40.0, start.y + 25.0);
        engine.pointer_down_unified(stylus(start, 10), 0, false);
        engine.pointer_move_unified(&[stylus(end, 20)], 0);
        engine.pointer_up_unified(stylus(end, 30));
        let moved = engine.sync.view_doc.nodes.get(&id).expect("moved").bounds;
        assert!((moved.x - (orig.x + 40.0)).abs() < 1e-6);
        assert!((moved.y - (orig.y + 25.0)).abs() < 1e-6);
    }

    #[test]
    fn hover_cursor_reports_pointer_on_pause_and_grab_on_drag() {
        let (mut engine, id) = sample_widget_engine();
        let node = engine.sync.view_doc.nodes.get(&id).expect("node");
        let layout =
            widget_header_layout(node, node.bounds, node.rotation_rad, 1.0).expect("header layout");
        let pause_rect = layout.pause_rect.expect("pause button");
        let pause_screen = engine.camera.world_to_screen(Vec2::new(
            pause_rect.x + pause_rect.width * 0.5,
            pause_rect.y + pause_rect.height * 0.5,
        ));
        engine.pointer_hover_unified(pause_screen);
        assert_eq!(engine.selection_overlay().hover_cursor, "pointer");

        let drag_screen = engine.camera.world_to_screen(Vec2::new(
            layout.drag_rect.x + layout.drag_rect.width * 0.5,
            layout.drag_rect.y + layout.drag_rect.height * 0.5,
        ));
        engine.pointer_hover_unified(drag_screen);
        assert_eq!(engine.selection_overlay().hover_cursor, "grab");
    }
}
