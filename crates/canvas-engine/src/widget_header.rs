//! Canonical geometry, hit-testing, and manual pause state for GPU-drawn widget header pills.

use crate::CanvasEngine;
use crate::geometry::rotated_rect_aabb;
use crate::pack_viewport::{InlineRole, InlineTextCache};
use crate::scene::EffectiveScene;
use crate::state::ToolState;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{Command, Node, NodeId, NodeKind};
use std::borrow::Cow;
use std::collections::BTreeSet;

pub(crate) const WIDGET_HEADER_HEIGHT_PX: f64 = 24.0;
pub(crate) const WIDGET_HEADER_GAP_PX: f64 = 4.0;
pub(crate) const WIDGET_PAUSE_BTN_PX: f64 = 24.0;
pub(crate) const WIDGET_HEADER_TITLE_PX: f64 = 11.0;
pub(crate) const WIDGET_HEADER_MIN_ZOOM: f64 = 0.35;
pub(crate) const WIDGET_HEADER_MIN_SCREEN_W: f64 = 110.0;
pub(crate) const WIDGET_HEADER_MAX_TOP_WORLD: f64 =
    (WIDGET_HEADER_HEIGHT_PX + WIDGET_HEADER_GAP_PX) / WIDGET_HEADER_MIN_ZOOM;

const PAD_LEFT_PX: f64 = 6.0;
const GRIP_ICON_PX: f64 = 12.0;
const GRIP_GAP_PX: f64 = 4.0;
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

const LEGACY_LIVE_FRAME_TITLE: &str = "localhost:5175";
const MAX_WIDGET_TITLE_CHARS: usize = 120;

#[must_use]
fn extract_url_host(url: &str) -> Option<&str> {
    let stripped = url
        .trim()
        .strip_prefix("https://")
        .or_else(|| url.trim().strip_prefix("http://"))
        .unwrap_or(url.trim());
    let authority = stripped.split(['/', '?', '#']).next().unwrap_or("").trim();
    let host = authority.strip_prefix("www.").unwrap_or(authority);
    (!host.is_empty()).then_some(host)
}

#[must_use]
pub(crate) fn live_frame_host_from_state(state_json: &str) -> Option<String> {
    let val = serde_json::from_str::<serde_json::Value>(state_json).ok()?;
    let url = val.get("url").and_then(serde_json::Value::as_str)?;
    extract_url_host(url).map(str::to_owned)
}

/// Canonical display label for a widget's GPU header pill given an optional pre-resolved host.
#[must_use]
pub(crate) fn widget_header_display_title_with_host<'a>(
    title: Option<&'a str>,
    bundle_id: &'a str,
    live_host: Option<String>,
) -> Cow<'a, str> {
    if let Some(custom) = title.map(str::trim).filter(|s| !s.is_empty()) {
        let is_stale_legacy = bundle_id == "app.frame"
            && custom == LEGACY_LIVE_FRAME_TITLE
            && live_host
                .as_deref()
                .is_some_and(|host| host != LEGACY_LIVE_FRAME_TITLE);
        if !is_stale_legacy {
            return Cow::Borrowed(custom);
        }
    }
    if let Some(host) = live_host {
        return Cow::Owned(host);
    }
    if bundle_id == "app.frame" {
        return Cow::Borrowed("Website");
    }
    Cow::Borrowed(bundle_id)
}

/// Canonical display label for a widget's GPU header pill: uses explicit user `title` override,
/// or derives the live URL host for `app.frame` widgets (auto-healing stale `localhost:5175` titles).
#[must_use]
pub(crate) fn widget_header_display_title<'a>(
    title: Option<&'a str>,
    bundle_id: &'a str,
    state_json: &str,
) -> Cow<'a, str> {
    let live_host = (bundle_id == "app.frame")
        .then(|| live_frame_host_from_state(state_json))
        .flatten();
    widget_header_display_title_with_host(title, bundle_id, live_host)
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

/// Convert a shaped `width_per_px` advance from `InlineTextCache` into pill label screen px.
#[must_use]
pub(crate) fn shaped_title_px(width_per_px: f64) -> f64 {
    (width_per_px * WIDGET_HEADER_TITLE_PX).ceil() + 0.5
}

/// Compute screen-normalized world-space rects for a widget's floating GPU header pill using an
/// exact shaped title width when available (falling back to character estimates when unshaped).
#[must_use]
pub(crate) fn widget_header_layout_measured(
    node: &Node,
    pose: (Rect, f64),
    zoom: f64,
    measured_label_px: Option<f64>,
) -> Option<WidgetHeaderLayout> {
    let (bounds, rot) = pose;
    let NodeKind::Widget {
        bundle_id,
        title,
        state_json,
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
    let display_title = widget_header_display_title(title.as_deref(), bundle_id, state_json);
    let has_pause = bundle_id != "app.frame"
        && error_message
            .as_deref()
            .map(str::trim)
            .is_none_or(str::is_empty);
    let pause_px = if has_pause { WIDGET_PAUSE_BTN_PX } else { 0.0 };
    let chrome_px = PAD_LEFT_PX + GRIP_ICON_PX + GRIP_GAP_PX + PAD_RIGHT_PX;
    let max_pill_px = (aabb.width * z).min(MAX_PILL_PX);
    let min_pill_px = (chrome_px + MIN_LABEL_PX + pause_px).min(max_pill_px);
    let text_px = measured_label_px.unwrap_or_else(|| estimate_label_px(&display_title));
    let pill_px = (chrome_px + text_px + pause_px).clamp(min_pill_px, max_pill_px);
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

/// Compute screen-normalized world-space rects for a widget's floating GPU header pill.
#[must_use]
pub(crate) fn widget_header_layout(
    node: &Node,
    bounds: Rect,
    rot: f64,
    zoom: f64,
) -> Option<WidgetHeaderLayout> {
    widget_header_layout_measured(node, (bounds, rot), zoom, None)
}

fn cached_node_title_px(node: &Node, cache: Option<&InlineTextCache>) -> Option<f64> {
    let NodeKind::Widget {
        bundle_id,
        title,
        state_json,
        ..
    } = &node.kind
    else {
        return None;
    };
    let display = widget_header_display_title(title.as_deref(), bundle_id, state_json);
    cache?
        .cached_width_per_px(&display, InlineRole::SansMedium)
        .map(shaped_title_px)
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

/// Canonical visibility inputs for contextual widget header pills.
pub(crate) struct WidgetHeaderVisibility<'a> {
    pub(crate) selection: &'a BTreeSet<NodeId>,
    pub(crate) paused: &'a BTreeSet<NodeId>,
    pub(crate) hovered_node: Option<&'a NodeId>,
    pub(crate) interacting_widget: Option<&'a NodeId>,
    pub(crate) editing_widget: Option<&'a NodeId>,
}

impl<'a> WidgetHeaderVisibility<'a> {
    #[must_use]
    pub(crate) fn from_engine(engine: &'a CanvasEngine) -> Self {
        let interacting_widget = match &engine.tool {
            ToolState::InteractingWidget { node_id } => Some(node_id),
            _ => None,
        };
        Self {
            selection: &engine.selection,
            paused: &engine.paused_widgets,
            hovered_node: engine.hovered_node.as_ref(),
            interacting_widget,
            editing_widget: engine.inline_edit.widget.as_ref(),
        }
    }
}

/// True when a widget's floating GPU header pill should be revealed (and hit-testable).
/// Keeps boards clean at rest while surfacing chrome on hover, selection, pause, interaction, edit, or error.
#[must_use]
pub(crate) fn is_widget_header_visible(node: &Node, vis: &WidgetHeaderVisibility<'_>) -> bool {
    let NodeKind::Widget { error_message, .. } = &node.kind else {
        return false;
    };
    let has_error = error_message
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty());
    vis.selection.contains(&node.id)
        || vis.paused.contains(&node.id)
        || vis.hovered_node == Some(&node.id)
        || vis.interacting_widget == Some(&node.id)
        || vis.editing_widget == Some(&node.id)
        || has_error
}

/// Extended rect covering a revealed widget pill plus the narrow gap bridging it to the widget's top edge,
/// so moving from the widget body up onto its pill never drops hover or flickers.
#[must_use]
pub(crate) fn widget_header_bridge_rect(
    layout: WidgetHeaderLayout,
    aabb_top: f64,
    zoom: f64,
) -> Rect {
    let z = Camera::clamped_zoom(zoom);
    let pad_x = 4.0 / z;
    let bottom = aabb_top + 1.0 / z;
    Rect::new(
        layout.pill.x - pad_x,
        layout.pill.y,
        layout.pill.width + 2.0 * pad_x,
        (bottom - layout.pill.y).max(layout.pill.height),
    )
}

fn visible_unlocked_widgets_desc(engine: &CanvasEngine) -> Vec<&Node> {
    if !engine
        .scratch
        .spatial_index
        .has_widgets(&engine.sync.view_doc)
    {
        return Vec::new();
    }
    let vis = WidgetHeaderVisibility::from_engine(engine);
    let mut widgets: Vec<&Node> = engine
        .sync
        .view_doc
        .nodes
        .values()
        .filter(|n| !n.is_locked() && is_widget_header_visible(n, &vis))
        .collect();
    widgets.sort_by(|a, b| b.z_order.cmp(&a.z_order).then_with(|| b.id.0.cmp(&a.id.0)));
    widgets
}

/// Hit-test the top-most currently visible widget header pill (drag zone or pause toggle button).
#[must_use]
pub(crate) fn hit_visible_widget_header_part(
    engine: &CanvasEngine,
    world: Vec2,
) -> Option<(NodeId, WidgetHeaderPart)> {
    let zoom = engine.camera.zoom;
    let inline_cache = Some(&engine.scratch.bufs.inline_cache);
    for node in visible_unlocked_widgets_desc(engine) {
        let measured = cached_node_title_px(node, inline_cache);
        let Some(layout) =
            widget_header_layout_measured(node, (node.bounds, node.rotation_rad), zoom, measured)
        else {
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

/// Hit-test the top-most currently visible widget header pill or its narrow top-edge hover bridge.
#[must_use]
pub(crate) fn hit_visible_widget_header_bridge(
    engine: &CanvasEngine,
    world: Vec2,
) -> Option<NodeId> {
    let zoom = engine.camera.zoom;
    let inline_cache = Some(&engine.scratch.bufs.inline_cache);
    for node in visible_unlocked_widgets_desc(engine) {
        let measured = cached_node_title_px(node, inline_cache);
        let Some(layout) =
            widget_header_layout_measured(node, (node.bounds, node.rotation_rad), zoom, measured)
        else {
            continue;
        };
        let aabb = rotated_rect_aabb(node.bounds, node.rotation_rad);
        if widget_header_bridge_rect(layout, aabb.y, zoom).contains_point(world) {
            return Some(node.id.clone());
        }
    }
    None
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

    /// Record whether a `Widget` header title is currently being edited inline in the host shell.
    pub fn set_editing_widget(&mut self, id: Option<NodeId>) {
        if self.inline_edit.widget != id {
            self.inline_edit.widget = id;
            self.needs_redraw = true;
        }
    }

    /// Set or clear a Widget's custom header title atomically (empty string reverts to auto label).
    pub fn set_widget_title(&mut self, node_id: &NodeId, title: &str) -> bool {
        let Some(mut updated) = self.sync.view_doc.nodes.get(node_id).cloned() else {
            return false;
        };
        let NodeKind::Widget {
            title: ref mut cur, ..
        } = updated.kind
        else {
            return false;
        };
        let trimmed = title.trim();
        let next = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.chars().take(MAX_WIDGET_TITLE_CHARS).collect())
        };
        if *cur == next {
            return false;
        }
        *cur = next;
        self.dispatch(&Command::UpdateNodes {
            nodes: vec![updated],
            agent_turn: None,
        })
        .is_ok()
    }
}

#[cfg(test)]
#[path = "widget_header_tests.rs"]
mod tests;
