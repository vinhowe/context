use crate::CanvasEngine;
use crate::state::ToolState;
use canvas_layout::{CardLayout, layout_card_markdown};
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{Node, NodeId, NodeKind};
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
}

/// Visible card with Rust-computed portable Markdown + LaTeX layout projected to screen coords.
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
    pub layout: CardLayout,
}

/// Hit-test the top-most card containing `screen_pos` and enter `ToolState::EditingText`
/// with the caret positioned on the clicked character via `CardLayout::hit_test_utf16`.
pub fn begin_editing_at(engine: &mut CanvasEngine, screen_pos: Vec2) -> Option<EditSessionView> {
    if !screen_pos.is_finite() {
        return None;
    }
    let world = engine.camera.screen_to_world(screen_pos);
    let mut candidates: Vec<&Node> = engine
        .sync
        .view_doc
        .nodes
        .values()
        .filter(|n| matches!(n.kind, NodeKind::Card { .. }) && point_in_rect(world, n.bounds))
        .collect();
    candidates.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));
    let target = candidates.pop()?.clone();
    let text_key = card_text_key(&target)?;
    let text = engine.sync.text.get_text(text_key);
    let layout = layout_card_markdown(&text, target.bounds.width);
    let local_x = world.x - target.bounds.x;
    let local_y = world.y - target.bounds.y;
    let caret_utf16 = layout.hit_test_utf16(&text, local_x, local_y);
    engine.tool = ToolState::EditingText {
        node_id: target.id.clone(),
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
    let text_key = card_text_key(node)?;
    let text = engine.sync.text.get_text(text_key);
    let z = Camera::clamped_zoom(engine.camera.zoom);
    let top_left = engine
        .camera
        .world_to_screen(Vec2::new(node.bounds.x, node.bounds.y));
    Some(EditSessionView {
        node_id: node.id.0.clone(),
        screen_x: top_left.x,
        screen_y: top_left.y,
        screen_width: node.bounds.width * z,
        screen_height: node.bounds.height * z,
        rotation_rad: node.rotation_rad,
        use_upright_lens: node.rotation_rad.abs() > UPRIGHT_LENS_THRESHOLD_RAD,
        zoom: z,
        text,
        caret_utf16: *caret_utf16,
    })
}

/// Apply a UTF-16 splice from the Focus-Swap native editor into `Loro` and update card height.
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
        fit_card_height_to_layout(engine, node_id, &text_key);
    }
    changed
}

/// Project all visible cards with their deterministic Rust Markdown + LaTeX layouts.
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
        .filter(|n| matches!(n.kind, NodeKind::Card { .. }) && n.bounds.intersects(view_world))
        .collect();
    cards.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));

    cards
        .into_iter()
        .filter_map(|node| {
            let text_key = card_text_key(node)?;
            let text = engine.sync.text.get_text(text_key);
            let layout = layout_card_markdown(&text, node.bounds.width);
            let top_left = engine
                .camera
                .world_to_screen(Vec2::new(node.bounds.x, node.bounds.y));
            Some(RenderedCard {
                node_id: node.id.0.clone(),
                screen_x: top_left.x,
                screen_y: top_left.y,
                screen_width: node.bounds.width * z,
                screen_height: node.bounds.height.max(layout.size_height) * z,
                rotation_rad: node.rotation_rad,
                zoom: z,
                is_editing: editing_id == Some(&node.id),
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

fn fit_card_height_to_layout(engine: &mut CanvasEngine, node_id: &NodeId, text_key: &str) {
    let Some(existing) = engine.sync.view_doc.nodes.get(node_id).cloned() else {
        return;
    };
    let text = engine.sync.text.get_text(text_key);
    let layout = layout_card_markdown(&text, existing.bounds.width);
    let needed_h = layout.size_height.max(130.0);
    if (needed_h - existing.bounds.height).abs() < 4.0 {
        return;
    }
    let mut resized = existing.clone();
    resized.bounds.height = needed_h;
    let _ = engine.sync.queue_local_patch(canvas_schema::AtomicPatch {
        ops: vec![canvas_schema::NodeOp::Upsert(resized)],
        inverse: vec![canvas_schema::NodeOp::Upsert(existing)],
        agent_turn: None,
    });
}

fn point_in_rect(p: Vec2, r: Rect) -> bool {
    p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height
}
