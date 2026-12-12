use crate::CanvasEngine;
use crate::connector::{connector_bounds_in_scene, connector_midpoint, route_connector_in_scene};
use crate::geometry::{hit_test_leaf_node_with_layout, selectable_unit_for, world_to_node_local};
use crate::state::ToolState;
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{CardChrome, CardStyle, Node, NodeId, NodeKind, TextAlign, TextSizing};
use canvas_sync::{TextCrdt, Utf16Splice};
use serde::Serialize;

const UPRIGHT_LENS_THRESHOLD_RAD: f64 = 0.034_906_585; // ~2 degrees (ADR #3)

/// Screen-space geometry & `Loro` text payload for mounting the Focus-Swap native editor.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EditSessionView {
    pub node_id: String,
    pub screen_x: f64,
    pub screen_y: f64,
    pub screen_width: f64,
    pub screen_height: f64,
    pub rotation_rad: f64,
    pub use_upright_lens: bool,
    pub zoom: f64,
    pub text: String,
    pub caret_utf16: usize,
    pub style: CardStyle,
    pub fill: Option<Oklch>,
}

/// Visible `FigJam` Section header pill projected to screen coords for thin Web/iPad label overlays.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct VisibleSection {
    pub node_id: String,
    pub title: String,
    pub fill: Oklch,
    pub header_x: f64,
    pub header_y: f64,
    pub header_width: f64,
    pub header_height: f64,
    pub screen_x: f64,
    pub screen_y: f64,
    pub screen_width: f64,
    pub screen_height: f64,
    pub zoom: f64,
    pub is_selected: bool,
    pub is_hidden: bool,
}

/// Visible `FigJam` Connector mid-line label anchor projected to screen coords for thin Web/iPad overlays.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct VisibleConnector {
    pub node_id: String,
    pub label: Option<String>,
    pub mid_x: f64,
    pub mid_y: f64,
    pub color: Oklch,
    pub zoom: f64,
    pub is_selected: bool,
}

impl CanvasEngine {
    /// Double-click / double-tap handler at `screen_pos`:
    /// - If clicking inside a collapsed `NodeKind::Group`, drills into the group and selects the child (returns `None`).
    /// - Otherwise enters Focus-Swap editing on a `Card` / loose text node with exact caret placement.
    pub fn begin_editing_at(&mut self, screen_pos: Vec2) -> Option<EditSessionView> {
        if !screen_pos.is_finite() {
            return None;
        }
        let world = self.camera.screen_to_world(screen_pos);
        if !crate::is_bounded_world(world) {
            return None;
        }
        let leaf_id = hit_test_leaf_node_with_layout(
            &self.sync.view_doc,
            &self.sync.text,
            world,
            self.camera.zoom,
            Some(self.layout_hook()),
        )?;

        // Figma-style Group drill-in: double-click enters one group nesting level instead of jumping straight into text.
        let outer = selectable_unit_for(&self.sync.view_doc, &leaf_id, self.entered_group.as_ref());
        if outer != leaf_id
            && self
                .sync
                .view_doc
                .nodes
                .get(&outer)
                .is_some_and(|n| matches!(n.kind, NodeKind::Group))
        {
            self.entered_group = Some(outer);
            let next_unit =
                selectable_unit_for(&self.sync.view_doc, &leaf_id, self.entered_group.as_ref());
            self.selection.clear();
            self.selection.insert(next_unit);
            return None;
        }

        let target = self.sync.view_doc.nodes.get(&leaf_id)?.clone();
        let (text_key, style) = card_text_and_style(&target)?;
        let text = self.sync.text.get_text(text_key);
        let (eff_bounds, rot) = {
            let scene = self.effective_scene();
            (
                scene.effective_node_bounds(&self.sync.text, &target),
                scene.node_rotation(&target),
            )
        };
        let layout = self.layout_card(&text, eff_bounds.width, &style);
        let local = world_to_node_local(world, eff_bounds, rot);
        let dy =
            canvas_layout::card_vertical_offset(&style, eff_bounds.height, layout.content_height);
        let caret_utf16 = layout.hit_test_utf16(&text, local.x, local.y - dy);
        self.selection.clear();
        self.selection.insert(target.id.clone());
        self.tool = ToolState::EditingText {
            node_id: target.id,
            caret_utf16,
        };
        self.active_edit_session()
    }

    /// Begin Focus-Swap editing on a specific card node ID (placing caret at the end of its text).
    pub fn begin_editing_node(&mut self, node_id: &NodeId) -> Option<EditSessionView> {
        let target = self.sync.view_doc.nodes.get(node_id)?;
        let text_key = card_text_key(target)?;
        let text = self.sync.text.get_text(text_key);
        let caret_utf16 = text.encode_utf16().count();
        self.tool = ToolState::EditingText {
            node_id: node_id.clone(),
            caret_utf16,
        };
        self.active_edit_session()
    }

    /// Exit editing cleanly; auto-deletes empty `CardChrome::Loose` nodes (Figma polish)
    /// and ensures persisted bounds match the final layout tightly.
    pub fn end_editing(&mut self) {
        let ToolState::EditingText { node_id, .. } = &self.tool else {
            return;
        };
        let node_id = node_id.clone();
        self.tool = ToolState::Idle;
        let info = self
            .sync
            .view_doc
            .nodes
            .get(&node_id)
            .and_then(card_text_and_style)
            .map(|(key, style)| (key.to_owned(), style));
        if let Some((text_key, style)) = info
            && style.chrome == CardChrome::Loose
        {
            if self.sync.text.get_text(&text_key).trim().is_empty() {
                let _ = self.sync.queue_local_patch(canvas_schema::AtomicPatch::new(
                    vec![canvas_schema::NodeOp::Remove(node_id.clone())],
                    Vec::new(),
                    None,
                ));
                self.selection.remove(&node_id);
            } else {
                fit_card_bounds_to_layout(self, &node_id, &text_key);
            }
        }
    }

    /// Project the active Focus-Swap edit session into screen coordinates (or `None` if not editing).
    #[must_use]
    pub fn active_edit_session(&self) -> Option<EditSessionView> {
        let ToolState::EditingText {
            node_id,
            caret_utf16,
        } = &self.tool
        else {
            return None;
        };
        let node = self.sync.view_doc.nodes.get(node_id)?;
        let (text_key, style) = card_text_and_style(node)?;
        let raw_fill = match &node.kind {
            NodeKind::Card { fill, .. } => *fill,
            _ => Oklch::new(0.0, 0.0, 0.0, 0.0),
        };
        let fill = (style.chrome == CardChrome::Card)
            .then(|| crate::resolve_card_fill_oklch(raw_fill, self.is_dark))
            .flatten();
        let text = self.sync.text.get_text(text_key);
        let scene = self.effective_scene();
        let style = scene.card_style(node, style);
        let eff = scene.effective_node_bounds(&self.sync.text, node);
        let rot = scene.node_rotation(node);
        let z = Camera::clamped_zoom(self.camera.zoom);
        let top_left = self.camera.world_to_screen(Vec2::new(eff.x, eff.y));
        Some(EditSessionView {
            node_id: node.id.0.clone(),
            screen_x: top_left.x,
            screen_y: top_left.y,
            screen_width: eff.width * z,
            screen_height: eff.height * z,
            rotation_rad: rot,
            use_upright_lens: rot.abs() > UPRIGHT_LENS_THRESHOLD_RAD,
            zoom: z,
            text,
            caret_utf16: *caret_utf16,
            style,
            fill,
        })
    }

    /// Apply a UTF-16 splice from the Focus-Swap native editor into `Loro` and update card/loose bounds.
    pub fn apply_text_splice(
        &mut self,
        node_id: &NodeId,
        splice: &Utf16Splice,
        next_caret: usize,
    ) -> bool {
        let Some(text_key) = self
            .sync
            .view_doc
            .nodes
            .get(node_id)
            .and_then(card_text_key)
            .map(str::to_owned)
        else {
            return false;
        };
        let changed = self.sync.apply_local_text_splice(&text_key, splice);
        if let ToolState::EditingText {
            node_id: active_id,
            caret_utf16,
        } = &mut self.tool
            && active_id == node_id
        {
            *caret_utf16 = next_caret;
        }
        if changed && self.peers.active_pose(node_id).is_none() {
            fit_card_bounds_to_layout(self, node_id, &text_key);
        }
        changed
    }

    /// Project all visible `FigJam` Sections with screen-space header pill geometry.
    #[must_use]
    pub fn visible_sections(&self, viewport: Vec2) -> Vec<VisibleSection> {
        let z = Camera::clamped_zoom(self.camera.zoom);
        let view_world = sanitize_view_world(self.camera, viewport, z);
        let scene = self.effective_scene();
        let sections = crate::selection_style::section_nested::visible_sections_ordered(
            &self.sync.view_doc,
            self.sync.view_doc.nodes.values(),
        );

        sections
            .into_iter()
            .filter_map(|node| {
                let NodeKind::Section {
                    title,
                    fill,
                    is_hidden,
                } = &node.kind
                else {
                    return None;
                };
                let bounds = scene.node_bounds_raw(node);
                let hdr = scene.section_header_rect(node);
                if !bounds.intersects(view_world) && !hdr.intersects(view_world) {
                    return None;
                }
                let tl = self.camera.world_to_screen(Vec2::new(bounds.x, bounds.y));
                let htl = self.camera.world_to_screen(Vec2::new(hdr.x, hdr.y));
                Some(VisibleSection {
                    node_id: node.id.0.clone(),
                    title: title.clone(),
                    fill: *fill,
                    header_x: htl.x,
                    header_y: htl.y,
                    header_width: hdr.width * z,
                    header_height: hdr.height * z,
                    screen_x: tl.x,
                    screen_y: tl.y,
                    screen_width: bounds.width * z,
                    screen_height: bounds.height * z,
                    zoom: z,
                    is_selected: self.selection.contains(&node.id),
                    is_hidden: *is_hidden,
                })
            })
            .collect()
    }

    /// Project all visible `FigJam` Connectors with screen-space mid-line label positions.
    #[must_use]
    pub fn visible_connectors(&self, viewport: Vec2) -> Vec<VisibleConnector> {
        let z = Camera::clamped_zoom(self.camera.zoom);
        let view_world = sanitize_view_world(self.camera, viewport, z);
        let mut conns: Vec<&Node> = self
            .sync
            .view_doc
            .nodes
            .values()
            .filter(|n| matches!(n.kind, NodeKind::Connector { .. }))
            .collect();
        conns.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));

        let scene = self.effective_scene();
        conns
            .into_iter()
            .filter_map(|node| {
                let NodeKind::Connector { color, label, .. } = &node.kind else {
                    return None;
                };
                let bounds = connector_bounds_in_scene(&scene, &self.sync.text, node);
                if !bounds.intersects(view_world) {
                    return None;
                }
                let route = route_connector_in_scene(&scene, &self.sync.text, node)?;
                let mid_world = connector_midpoint(&route);
                let mid_screen = self.camera.world_to_screen(mid_world);
                Some(VisibleConnector {
                    node_id: node.id.0.clone(),
                    label: label.clone(),
                    mid_x: mid_screen.x,
                    mid_y: mid_screen.y,
                    color: *color,
                    zoom: z,
                    is_selected: self.selection.contains(&node.id),
                })
            })
            .collect()
    }
}

fn sanitize_view_world(camera: Camera, viewport: Vec2, zoom: f64) -> Rect {
    let vp_w = if viewport.x.is_finite() {
        viewport.x.max(0.0)
    } else {
        0.0
    };
    let vp_h = if viewport.y.is_finite() {
        viewport.y.max(0.0)
    } else {
        0.0
    };
    Rect::new(
        camera.origin.x,
        camera.origin.y,
        (vp_w / zoom).min(f64::MAX),
        (vp_h / zoom).min(f64::MAX),
    )
}

pub(crate) fn card_text_key(node: &Node) -> Option<&str> {
    match &node.kind {
        NodeKind::Card { text_key, .. } => Some(text_key.as_str()),
        _ => None,
    }
}

pub(crate) fn card_text_and_style(node: &Node) -> Option<(&str, CardStyle)> {
    match &node.kind {
        NodeKind::Card {
            text_key, style, ..
        } => Some((text_key.as_str(), *style)),
        _ => None,
    }
}

fn fit_card_bounds_to_layout(engine: &mut CanvasEngine, node_id: &NodeId, text_key: &str) {
    let Some(existing) = engine.sync.view_doc.nodes.get(node_id).cloned() else {
        return;
    };
    let Some((_, style)) = card_text_and_style(&existing) else {
        return;
    };
    if style.sizing == TextSizing::Fixed {
        return;
    }
    let text = engine.sync.text.get_text(text_key);
    let layout = engine.layout_card(&text, existing.bounds.width, &style);
    let needed_h = match style.chrome {
        CardChrome::Card => existing.bounds.height.max(layout.size_height).max(130.0),
        CardChrome::Loose => layout.size_height,
    };
    let needed_w = if style.sizing == TextSizing::AutoWidth {
        layout.size_width
    } else {
        existing.bounds.width.max(layout.size_width)
    };
    let dw = needed_w - existing.bounds.width;
    let dh = needed_h - existing.bounds.height;
    if dw.abs() < 0.25 && dh.abs() < 0.25 {
        return;
    }
    let mut resized = existing.clone();
    resized.bounds.width = needed_w;
    resized.bounds.height = needed_h;
    if style.sizing == TextSizing::AutoWidth && dw.abs() >= 0.25 {
        match style.align {
            TextAlign::Left => {}
            TextAlign::Center => resized.bounds.x -= dw * 0.5,
            TextAlign::Right => resized.bounds.x -= dw,
        }
    }
    let _ = engine
        .sync
        .queue_local_patch(canvas_schema::AtomicPatch::new(
            vec![canvas_schema::NodeOp::Upsert(resized)],
            vec![canvas_schema::NodeOp::Upsert(existing)],
            None,
        ));
}
