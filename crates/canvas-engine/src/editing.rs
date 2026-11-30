use crate::CanvasEngine;
use crate::connector::{connector_bounds, connector_midpoint, route_connector};
use crate::geometry::{
    effective_card_size, hit_test_leaf_node, rotated_rect_aabb, selectable_unit_for,
    world_to_node_local,
};
use crate::state::ToolState;
use canvas_layout::CardLayout;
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
}

/// Visible card or loose text node with Rust-computed layout projected to screen coords.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RenderedCard {
    pub node_id: String,
    pub screen_x: f64,
    pub screen_y: f64,
    pub screen_width: f64,
    pub screen_height: f64,
    pub rotation_rad: f64,
    pub zoom: f64,
    pub is_editing: bool,
    pub style: CardStyle,
    pub layout: CardLayout,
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

/// Double-click / double-tap handler at `screen_pos`:
/// - If clicking inside a collapsed `NodeKind::Group`, drills into the group and selects the child (returns `None`).
/// - Otherwise enters Focus-Swap editing on a `Card` / loose text node with exact caret placement.
pub fn begin_editing_at(engine: &mut CanvasEngine, screen_pos: Vec2) -> Option<EditSessionView> {
    if !screen_pos.is_finite() {
        return None;
    }
    let world = engine.camera.screen_to_world(screen_pos);
    if !crate::is_bounded_world(world) {
        return None;
    }
    let leaf_id = hit_test_leaf_node(
        &engine.sync.view_doc,
        &engine.sync.text,
        world,
        engine.camera.zoom,
    )?;

    // Figma-style Group drill-in: double-click enters one group nesting level instead of jumping straight into text.
    let outer = selectable_unit_for(
        &engine.sync.view_doc,
        &leaf_id,
        engine.entered_group.as_ref(),
    );
    if outer != leaf_id
        && engine
            .sync
            .view_doc
            .nodes
            .get(&outer)
            .is_some_and(|n| matches!(n.kind, NodeKind::Group))
    {
        engine.entered_group = Some(outer);
        let next_unit = selectable_unit_for(
            &engine.sync.view_doc,
            &leaf_id,
            engine.entered_group.as_ref(),
        );
        engine.selection.clear();
        engine.selection.insert(next_unit);
        return None;
    }

    let target = engine.sync.view_doc.nodes.get(&leaf_id)?.clone();
    let (text_key, style) = card_text_and_style(&target)?;
    let text = engine.sync.text.get_text(text_key);
    let (eff_bounds, rot) = {
        let scene = engine.effective_scene();
        (
            scene.effective_node_bounds(&engine.sync.text, &target),
            scene.node_rotation(&target),
        )
    };
    let layout = engine.layout_card(&text, eff_bounds.width, &style);
    let local = world_to_node_local(world, eff_bounds, rot);
    let caret_utf16 = layout.hit_test_utf16(&text, local.x, local.y);
    engine.selection.clear();
    engine.selection.insert(target.id.clone());
    engine.tool = ToolState::EditingText {
        node_id: target.id,
        caret_utf16,
    };
    active_edit_session(engine)
}

/// Begin Focus-Swap editing on a specific card node ID (placing caret at the end of its text).
pub fn begin_editing_node(engine: &mut CanvasEngine, node_id: &NodeId) -> Option<EditSessionView> {
    let target = engine.sync.view_doc.nodes.get(node_id)?;
    let text_key = card_text_key(target)?;
    let text = engine.sync.text.get_text(text_key);
    let caret_utf16 = text.encode_utf16().count();
    engine.tool = ToolState::EditingText {
        node_id: node_id.clone(),
        caret_utf16,
    };
    active_edit_session(engine)
}

/// Exit editing cleanly; auto-deletes empty `CardChrome::Loose` nodes (Figma polish)
/// and ensures persisted bounds match the final layout tightly.
pub fn end_editing(engine: &mut CanvasEngine) {
    let ToolState::EditingText { node_id, .. } = &engine.tool else {
        return;
    };
    let node_id = node_id.clone();
    engine.tool = ToolState::Idle;
    let info = engine
        .sync
        .view_doc
        .nodes
        .get(&node_id)
        .and_then(card_text_and_style)
        .map(|(key, style)| (key.to_owned(), style));
    if let Some((text_key, style)) = info
        && style.chrome == CardChrome::Loose
    {
        if engine.sync.text.get_text(&text_key).trim().is_empty() {
            let _ = engine.sync.queue_local_patch(canvas_schema::AtomicPatch {
                ops: vec![canvas_schema::NodeOp::Remove(node_id.clone())],
                inverse: Vec::new(),
                agent_turn: None,
            });
            engine.selection.remove(&node_id);
        } else {
            fit_card_bounds_to_layout(engine, &node_id, &text_key);
        }
    }
}

/// Project the active Focus-Swap edit session into screen coordinates (or `None` if not editing).
#[must_use]
pub fn active_edit_session(engine: &CanvasEngine) -> Option<EditSessionView> {
    let ToolState::EditingText {
        node_id,
        caret_utf16,
    } = &engine.tool
    else {
        return None;
    };
    let node = engine.sync.view_doc.nodes.get(node_id)?;
    let (text_key, style) = card_text_and_style(node)?;
    let text = engine.sync.text.get_text(text_key);
    let scene = engine.effective_scene();
    let eff = scene.effective_node_bounds(&engine.sync.text, node);
    let rot = scene.node_rotation(node);
    let z = Camera::clamped_zoom(engine.camera.zoom);
    let top_left = engine.camera.world_to_screen(Vec2::new(eff.x, eff.y));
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
    })
}

/// Apply a UTF-16 splice from the Focus-Swap native editor into `Loro` and update card/loose bounds.
pub fn apply_text_splice(
    engine: &mut CanvasEngine,
    node_id: &NodeId,
    splice: &Utf16Splice,
    next_caret: usize,
) -> bool {
    let Some(text_key) = engine
        .sync
        .view_doc
        .nodes
        .get(node_id)
        .and_then(card_text_key)
        .map(str::to_owned)
    else {
        return false;
    };
    let changed = engine.sync.apply_local_text_splice(&text_key, splice);
    if let ToolState::EditingText {
        node_id: active_id,
        caret_utf16,
    } = &mut engine.tool
        && active_id == node_id
    {
        *caret_utf16 = next_caret;
    }
    if changed && engine.peers.active_pose(node_id).is_none() {
        fit_card_bounds_to_layout(engine, node_id, &text_key);
    }
    changed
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

/// Project all visible cards and loose text nodes with their deterministic Rust layouts.
#[must_use]
pub fn visible_rendered_cards(engine: &CanvasEngine, viewport: Vec2) -> Vec<RenderedCard> {
    let z = Camera::clamped_zoom(engine.camera.zoom);
    let view_world = sanitize_view_world(engine.camera, viewport, z);
    let scene = engine.effective_scene();
    let editing_id = match &engine.tool {
        ToolState::EditingText { node_id, .. } => Some(node_id),
        _ => None,
    };
    let mut cards: Vec<&Node> = engine
        .sync
        .view_doc
        .nodes
        .values()
        .filter(|n| matches!(n.kind, NodeKind::Card { .. }))
        .collect();
    cards.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));

    cards
        .into_iter()
        .filter_map(|node| {
            let (text_key, style) = card_text_and_style(node)?;
            let raw_bounds = scene.node_bounds_raw(node);
            let rot = scene.node_rotation(node);
            let text = engine.sync.text.get_text(text_key);
            let layout = engine.layout_card(&text, raw_bounds.width, &style);
            let (world_w, world_h) = effective_card_size(raw_bounds, style, &layout);
            let eff_bounds = Rect::new(raw_bounds.x, raw_bounds.y, world_w, world_h);
            if !rotated_rect_aabb(eff_bounds, rot).intersects(view_world) {
                return None;
            }
            let top_left = engine
                .camera
                .world_to_screen(Vec2::new(eff_bounds.x, eff_bounds.y));
            Some(RenderedCard {
                node_id: node.id.0.clone(),
                screen_x: top_left.x,
                screen_y: top_left.y,
                screen_width: world_w * z,
                screen_height: world_h * z,
                rotation_rad: rot,
                zoom: z,
                is_editing: editing_id == Some(&node.id),
                style,
                layout: (*layout).clone(),
            })
        })
        .collect()
}

/// Project all visible `FigJam` Sections with screen-space header pill geometry.
#[must_use]
pub fn visible_sections(engine: &CanvasEngine, viewport: Vec2) -> Vec<VisibleSection> {
    let z = Camera::clamped_zoom(engine.camera.zoom);
    let view_world = sanitize_view_world(engine.camera, viewport, z);
    let scene = engine.effective_scene();
    let mut sections: Vec<&Node> = engine
        .sync
        .view_doc
        .nodes
        .values()
        .filter(|n| matches!(n.kind, NodeKind::Section { .. }))
        .collect();
    sections.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));

    sections
        .into_iter()
        .filter_map(|node| {
            let NodeKind::Section { title, fill } = &node.kind else {
                return None;
            };
            let bounds = scene.node_bounds_raw(node);
            let hdr = scene.section_header_rect(node);
            if !bounds.intersects(view_world) && !hdr.intersects(view_world) {
                return None;
            }
            let tl = engine.camera.world_to_screen(Vec2::new(bounds.x, bounds.y));
            let htl = engine.camera.world_to_screen(Vec2::new(hdr.x, hdr.y));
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
                is_selected: engine.selection.contains(&node.id),
            })
        })
        .collect()
}

/// Project all visible `FigJam` Connectors with screen-space mid-line label positions.
#[must_use]
pub fn visible_connectors(engine: &CanvasEngine, viewport: Vec2) -> Vec<VisibleConnector> {
    let z = Camera::clamped_zoom(engine.camera.zoom);
    let view_world = sanitize_view_world(engine.camera, viewport, z);
    let mut conns: Vec<&Node> = engine
        .sync
        .view_doc
        .nodes
        .values()
        .filter(|n| matches!(n.kind, NodeKind::Connector { .. }))
        .collect();
    conns.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));

    conns
        .into_iter()
        .filter_map(|node| {
            let NodeKind::Connector { color, label, .. } = &node.kind else {
                return None;
            };
            let bounds = connector_bounds(&engine.sync.view_doc, &engine.sync.text, node);
            if !bounds.intersects(view_world) {
                return None;
            }
            let route = route_connector(&engine.sync.view_doc, &engine.sync.text, node)?;
            let mid_world = connector_midpoint(&route);
            let mid_screen = engine.camera.world_to_screen(mid_world);
            Some(VisibleConnector {
                node_id: node.id.0.clone(),
                label: label.clone(),
                mid_x: mid_screen.x,
                mid_y: mid_screen.y,
                color: *color,
                zoom: z,
                is_selected: engine.selection.contains(&node.id),
            })
        })
        .collect()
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
    let _ = engine.sync.queue_local_patch(canvas_schema::AtomicPatch {
        ops: vec![canvas_schema::NodeOp::Upsert(resized)],
        inverse: vec![canvas_schema::NodeOp::Upsert(existing)],
        agent_turn: None,
    });
}
