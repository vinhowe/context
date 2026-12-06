#[path = "widget_ocr.rs"]
mod ocr;

pub use ocr::{InkOcrResult, PendingOcrStroke};

use crate::CanvasEngine;
use crate::geometry::{hit_test_leaf_node_with_layout, rotated_rect_aabb};
use crate::resolve::resolve_command;
use crate::state::ToolState;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{Command, Node, NodeId, NodeKind, Rejection, is_safe_widget_snapshot_url};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Visible AI widget projected to screen coordinates for `WidgetLayer` / `WidgetOverlayView`.
/// Carries lightweight metadata only (`html_hash` + `has_snapshot`); raw HTML is fetched lazily
/// via `CanvasEngine::widget_html(node_id)` when mounting or reloading a sandbox.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[allow(
    clippy::struct_excessive_bools,
    reason = "Flat JSON DTO serialized across FFI/WASM with independent boolean flags"
)]
pub struct VisibleWidget {
    pub node_id: String,
    pub bundle_id: String,
    pub title: Option<String>,
    pub html_hash: Option<u64>,
    pub state_json: String,
    pub has_snapshot: bool,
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
    pub untrusted: bool,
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

    /// Fetch non-empty raw HTML for a single widget `node_id` lazily (used when mounting/reloading a sandbox).
    #[must_use]
    pub fn widget_html(&self, node_id: &str) -> Option<&str> {
        let node = self.sync.view_doc.nodes.get(&NodeId(node_id.to_owned()))?;
        let NodeKind::Widget { html, .. } = &node.kind else {
            return None;
        };
        html.as_deref().filter(|s| !s.trim().is_empty())
    }

    /// Fetch the raw `data_url` of a frame image asset descriptor by `texture_id` on cold cache miss.
    #[must_use]
    pub fn image_asset_data_url(&self, texture_id: u32) -> Option<&str> {
        self.scratch
            .image_assets()
            .iter()
            .find(|d| d.texture_id == texture_id)
            .and_then(|d| d.data_url.as_deref())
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
        let leaf_id = hit_test_leaf_node_with_layout(
            &self.sync.view_doc,
            &self.sync.text,
            world_pt,
            self.camera.zoom,
            Some(self.layout_hook()),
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
    let (html_hash, has_snapshot) = engine.layout_runtime.lock().map_or_else(
        |_| {
            let hh = html.as_deref().and_then(|s| {
                (!s.trim().is_empty()).then(|| crate::pack_viewport::cache::fnv1a_str_js53(s))
            });
            let hs = snapshot_data_url
                .as_deref()
                .is_some_and(crate::pack_media::is_safe_raster_snapshot_url);
            (hh, hs)
        },
        |mut rt| {
            rt.widget_meta.resolve(
                &engine.sync.view_doc,
                &node.id.0,
                html.as_deref(),
                snapshot_data_url.as_deref(),
            )
        },
    );
    let top_left = engine
        .camera
        .world_to_screen(Vec2::new(node.bounds.x, node.bounds.y));
    Some(VisibleWidget {
        node_id: node.id.0.clone(),
        bundle_id: bundle_id.clone(),
        title: title.clone(),
        html_hash,
        state_json: state_json.clone(),
        has_snapshot,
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
        untrusted: node.is_untrusted_widget(),
    })
}
