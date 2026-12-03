use crate::CanvasEngine;
use crate::connector::{connector_midpoint, route_connector};
use crate::editing::EditSessionView;
use crate::geometry::{hit_test_deep_node_with_layout, hit_test_leaf_node};
use crate::select::hit_test_selection_handle;
use crate::state::{SelectionHandleHit, ToolMode};
use crate::widget_header::{WidgetHeaderPart, hit_widget_header_part};
use canvas_math::{Camera, Vec2};
use canvas_schema::{Node, NodeId, NodeKind};
use serde::Serialize;

const CONNECTOR_LABEL_MIN_HALF_W_PX: f64 = 28.0;
const CONNECTOR_LABEL_CHAR_HALF_W_PX: f64 = 4.0;
const CONNECTOR_LABEL_PAD_X_PX: f64 = 14.0;
const CONNECTOR_LABEL_HALF_H_PX: f64 = 14.0;

/// Canonical double-click / double-tap resolution outcome shared across Web and iPad.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DoubleClickOutcome {
    None,
    EditSection { node_id: String },
    EditConnector { node_id: String },
    EditWidgetTitle { node_id: String },
    ActivateWidget { node_id: String },
    EnteredGroup { group_id: String },
    EditCard { session: EditSessionView },
}

fn hit_section_header_at(engine: &CanvasEngine, screen_pos: Vec2) -> Option<String> {
    let z = Camera::clamped_zoom(engine.camera.zoom);
    let scene = engine.effective_scene();
    let mut sections: Vec<&Node> = engine
        .sync
        .view_doc
        .nodes
        .values()
        .filter(|n| matches!(n.kind, NodeKind::Section { .. }))
        .collect();
    sections.sort_by(|a, b| b.z_order.cmp(&a.z_order).then_with(|| b.id.0.cmp(&a.id.0)));
    for node in sections {
        let hdr = scene.section_header_rect(node);
        let tl = engine.camera.world_to_screen(Vec2::new(hdr.x, hdr.y));
        let w = hdr.width * z;
        let h = hdr.height * z;
        if screen_pos.x >= tl.x
            && screen_pos.x <= tl.x + w
            && screen_pos.y >= tl.y
            && screen_pos.y <= tl.y + h
        {
            return Some(node.id.0.clone());
        }
    }
    None
}

fn hit_connector_label_at(engine: &CanvasEngine, screen_pos: Vec2) -> Option<String> {
    let mut conns: Vec<&Node> = engine
        .sync
        .view_doc
        .nodes
        .values()
        .filter(|n| matches!(n.kind, NodeKind::Connector { .. }))
        .collect();
    conns.sort_by(|a, b| b.z_order.cmp(&a.z_order).then_with(|| b.id.0.cmp(&a.id.0)));
    for node in conns {
        let NodeKind::Connector {
            label: Some(label), ..
        } = &node.kind
        else {
            continue;
        };
        if label.is_empty() {
            continue;
        }
        let Some(route) = route_connector(&engine.sync.view_doc, &engine.sync.text, node) else {
            continue;
        };
        let mid_screen = engine.camera.world_to_screen(connector_midpoint(&route));
        #[expect(clippy::cast_precision_loss, reason = "label char count fits f64")]
        let char_count = label.chars().count() as f64;
        let hw = (char_count * CONNECTOR_LABEL_CHAR_HALF_W_PX + CONNECTOR_LABEL_PAD_X_PX)
            .max(CONNECTOR_LABEL_MIN_HALF_W_PX);
        if (screen_pos.x - mid_screen.x).abs() <= hw
            && (screen_pos.y - mid_screen.y).abs() <= CONNECTOR_LABEL_HALF_H_PX
        {
            return Some(node.id.0.clone());
        }
    }
    None
}

impl CanvasEngine {
    /// Hit-test a connector (polyline or label pill) at `screen_pos`.
    #[must_use]
    pub fn hit_test_connector_at(&self, screen_pos: Vec2) -> Option<NodeId> {
        if !screen_pos.is_finite() {
            return None;
        }
        let world = self.camera.screen_to_world(screen_pos);
        if !crate::is_bounded_world(world) {
            return None;
        }
        let hit = hit_test_deep_node_with_layout(
            &self.sync.view_doc,
            &self.sync.text,
            world,
            self.camera.zoom,
            Some(self.layout_hook()),
        )?;
        self.sync
            .view_doc
            .nodes
            .get(&hit)
            .is_some_and(|n| matches!(n.kind, NodeKind::Connector { .. }))
            .then_some(hit)
    }

    /// Hit-test active selection transform handles (connector endpoints, touch rotate button,
    /// rotated corner/edge resize handles, and outer-corner rotate zones) at `screen_pos`.
    #[must_use]
    pub fn hit_test_selection_handle(&self, screen_pos: Vec2) -> Option<SelectionHandleHit> {
        hit_test_selection_handle(self, screen_pos)
    }

    /// Resolve double-click / double-tap editing target at `screen_pos` using canonical priority:
    /// `Section header -> Connector label pill -> Widget -> Connector polyline -> Group drill-in / Card`.
    pub fn resolve_double_click_at(&mut self, screen_pos: Vec2) -> DoubleClickOutcome {
        if self.action_context.read_only
            || self.tool_mode != ToolMode::Select
            || !screen_pos.is_finite()
        {
            return DoubleClickOutcome::None;
        }
        let world = self.camera.screen_to_world(screen_pos);
        if !crate::is_bounded_world(world) {
            return DoubleClickOutcome::None;
        }
        if let Some(node_id) = hit_section_header_at(self, screen_pos) {
            return DoubleClickOutcome::EditSection { node_id };
        }
        if let Some(node_id) = hit_connector_label_at(self, screen_pos) {
            return DoubleClickOutcome::EditConnector { node_id };
        }
        if let Some((widget_id, part)) = hit_widget_header_part(
            &self.sync.view_doc,
            world,
            self.camera.zoom,
            Some(&self.scratch.inline_cache),
        ) {
            return match part {
                WidgetHeaderPart::Drag => DoubleClickOutcome::EditWidgetTitle {
                    node_id: widget_id.0,
                },
                WidgetHeaderPart::Pause => DoubleClickOutcome::None,
            };
        }
        if let Some(leaf_id) = hit_test_leaf_node(
            &self.sync.view_doc,
            &self.sync.text,
            world,
            self.camera.zoom,
        ) && self
            .sync
            .view_doc
            .nodes
            .get(&leaf_id)
            .is_some_and(|n| matches!(n.kind, NodeKind::Widget { .. }))
        {
            return DoubleClickOutcome::ActivateWidget { node_id: leaf_id.0 };
        }
        if let Some(conn_id) = self.hit_test_connector_at(screen_pos) {
            return DoubleClickOutcome::EditConnector { node_id: conn_id.0 };
        }
        let prev_entered = self.entered_group.clone();
        if let Some(session) = self.begin_editing_at(screen_pos) {
            return DoubleClickOutcome::EditCard { session };
        }
        if self.entered_group != prev_entered
            && let Some(group_id) = &self.entered_group
        {
            return DoubleClickOutcome::EnteredGroup {
                group_id: group_id.0.clone(),
            };
        }
        DoubleClickOutcome::None
    }
}
