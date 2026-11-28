use crate::CanvasEngine;
use crate::select::{effective_node_bounds, hit_test_node, rotated_rect_aabb, world_to_node_local};
use crate::state::ToolState;
use canvas_layout::{CardLayout, layout_card_styled};
use canvas_math::{Camera, Rect, Vec2};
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

/// Hit-test the top-most card/loose-text containing `screen_pos` and enter `ToolState::EditingText`
/// with the caret positioned on the clicked character via `CardLayout::hit_test_utf16`.
pub fn begin_editing_at(engine: &mut CanvasEngine, screen_pos: Vec2) -> Option<EditSessionView> {
    if !screen_pos.is_finite() {
        return None;
    }
    let world = engine.camera.screen_to_world(screen_pos);
    let hit_id = hit_test_node(
        &engine.sync.view_doc,
        &engine.sync.text,
        world,
        engine.camera.zoom,
    )?;
    let target = engine.sync.view_doc.nodes.get(&hit_id)?.clone();
    let (text_key, style) = card_text_and_style(&target)?;
    let text = engine.sync.text.get_text(text_key);
    let layout = layout_card_styled(&text, target.bounds.width, &style);
    let eff_bounds = effective_node_bounds(&engine.sync.text, &target);
    let local = world_to_node_local(world, eff_bounds, target.rotation_rad);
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

/// Exit editing cleanly; auto-deletes empty `CardChrome::Loose` nodes (Figma polish).
pub fn end_editing(engine: &mut CanvasEngine) {
    let ToolState::EditingText { node_id, .. } = &engine.tool else {
        return;
    };
    let node_id = node_id.clone();
    engine.tool = ToolState::Idle;
    let is_empty_loose = engine
        .sync
        .view_doc
        .nodes
        .get(&node_id)
        .and_then(card_text_and_style)
        .is_some_and(|(key, style)| {
            style.chrome == CardChrome::Loose && engine.sync.text.get_text(key).trim().is_empty()
        });
    if is_empty_loose {
        let _ = engine.sync.queue_local_patch(canvas_schema::AtomicPatch {
            ops: vec![canvas_schema::NodeOp::Remove(node_id.clone())],
            inverse: Vec::new(),
            agent_turn: None,
        });
        engine.selection.remove(&node_id);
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
    let eff = effective_node_bounds(&engine.sync.text, node);
    let z = Camera::clamped_zoom(engine.camera.zoom);
    let top_left = engine.camera.world_to_screen(Vec2::new(eff.x, eff.y));
    Some(EditSessionView {
        node_id: node.id.0.clone(),
        screen_x: top_left.x,
        screen_y: top_left.y,
        screen_width: eff.width * z,
        screen_height: eff.height * z,
        rotation_rad: node.rotation_rad,
        use_upright_lens: node.rotation_rad.abs() > UPRIGHT_LENS_THRESHOLD_RAD,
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
    if changed {
        fit_card_bounds_to_layout(engine, node_id, &text_key);
    }
    changed
}

/// Project all visible cards and loose text nodes with their deterministic Rust layouts.
#[must_use]
pub fn visible_rendered_cards(engine: &CanvasEngine, viewport: Vec2) -> Vec<RenderedCard> {
    let z = Camera::clamped_zoom(engine.camera.zoom);
    let view_world = Rect::new(
        engine.camera.origin.x,
        engine.camera.origin.y,
        (viewport.x / z).max(0.0),
        (viewport.y / z).max(0.0),
    );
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
            let text = engine.sync.text.get_text(text_key);
            let layout = layout_card_styled(&text, node.bounds.width, &style);
            let world_w = if style.sizing == TextSizing::Fixed {
                node.bounds.width
            } else {
                node.bounds.width.max(layout.size_width)
            };
            let world_h = if style.sizing == TextSizing::Fixed {
                node.bounds.height
            } else {
                node.bounds.height.max(layout.size_height)
            };
            let eff_bounds = Rect::new(node.bounds.x, node.bounds.y, world_w, world_h);
            if !rotated_rect_aabb(eff_bounds, node.rotation_rad).intersects(view_world) {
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
                rotation_rad: node.rotation_rad,
                zoom: z,
                is_editing: editing_id == Some(&node.id),
                style,
                layout,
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
    let layout = layout_card_styled(&text, existing.bounds.width, &style);
    let min_h = match style.chrome {
        CardChrome::Card => 130.0,
        CardChrome::Loose => 24.0,
    };
    let needed_h = layout.size_height.max(min_h);
    let needed_w = if style.sizing == TextSizing::AutoWidth {
        layout.size_width.max(24.0)
    } else {
        existing.bounds.width.max(layout.size_width)
    };
    let dw = needed_w - existing.bounds.width;
    let dh = needed_h - existing.bounds.height;
    if dw.abs() < 2.0 && dh.abs() < 3.0 {
        return;
    }
    let mut resized = existing.clone();
    resized.bounds.width = needed_w;
    resized.bounds.height = needed_h;
    // Figma AutoWidth growth anchor: expand right (Left), outward (Center), or left (Right).
    if style.sizing == TextSizing::AutoWidth && dw.abs() >= 2.0 {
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
