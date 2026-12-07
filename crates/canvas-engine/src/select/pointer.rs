use super::commit::{commit_transform_from_originals, restore_originals};
use super::create::{
    begin_drag_connector_end, commit_connector_end, finish_create_card, finish_create_connector,
    finish_create_loose_text, pointer_move_connector_end, pointer_move_creating_connector,
};
use super::drag::{
    begin_drag, commit_alt_drag, pointer_move_drag, remove_alt_preview_clones, sync_snapshot_links,
};
use super::handles::{hit_test_selection_handle, rotate_corner_base_rad};
use super::marquee::{pointer_move_lasso, pointer_move_marquee};
use super::overlay::{selection_world_box, single_selected_connector_handles};
use super::resize::{begin_resize, pointer_move_resize};
use super::rotate::{begin_rotate, pointer_move_rotate};
use crate::CanvasEngine;
use crate::connector::nearest_anchor_at;
use crate::geometry::{
    direct_group_parent, hit_test_candidates_with_layout, is_descendant_or_self,
    selectable_unit_for,
};
use crate::hierarchy::finish_create_section;
use crate::keymap::{MOD_ALT, MOD_PRIMARY, MOD_SHIFT};
use crate::scene::EffectiveScene;
use crate::state::{CreatingConnectorState, SelectionHandleHit, ToolMode, ToolState};
use crate::widget_header::{
    WidgetHeaderPart, hit_visible_widget_header_bridge, hit_visible_widget_header_part,
};
use canvas_math::{Camera, Vec2};
use canvas_schema::{ConnectorEndpoint, NodeId};
use canvas_sync::BoardDoc;
use std::collections::BTreeSet;

fn hovered_header_part(engine: &CanvasEngine) -> Option<(NodeId, WidgetHeaderPart)> {
    let screen = engine.hover_screen?;
    let world = engine.camera.screen_to_world(screen);
    crate::is_bounded_world(world)
        .then(|| hit_visible_widget_header_part(engine, world))
        .flatten()
}

/// Update hovered node & cursor hint when moving pointer in `Select`, `Text`, `Lasso`, `Section`, or `Connector` mode.
pub fn update_hover(engine: &mut CanvasEngine, screen: Vec2, mods: u8) {
    if !screen.is_finite() || !matches!(engine.tool, ToolState::Idle) {
        return;
    }
    let prev_hovered = engine.hovered_node.clone();
    let prev_part = hovered_header_part(engine);
    engine.hover_screen = Some(screen);
    engine.hover_mods = mods;
    engine.hovered_node = resolve_hover_node(engine, screen, mods);
    if engine.hovered_node != prev_hovered || hovered_header_part(engine) != prev_part {
        engine.needs_redraw = true;
    }
}

impl CanvasEngine {
    /// Clear pointer hover state when the cursor leaves the canvas viewport or enters non-canvas chrome.
    pub fn clear_hover(&mut self) {
        let had_hover = self.hovered_node.is_some() || self.hover_screen.is_some();
        self.hovered_node = None;
        self.hover_screen = None;
        if had_hover {
            self.needs_redraw = true;
        }
    }
}

fn hit_test_indexed(engine: &mut CanvasEngine, world: Vec2, deep: bool) -> Option<NodeId> {
    let zoom = Camera::clamped_zoom(engine.camera.zoom);
    let pad = (16.0 / zoom).max(12.0);
    let area = canvas_math::Rect::new(world.x - pad, world.y - pad, pad * 2.0, pad * 2.0);
    let mut ranks = Vec::new();
    engine
        .scratch
        .spatial_index
        .query_area_ranks(&engine.sync.view_doc, area, true, &mut ranks);
    let candidates: Vec<&canvas_schema::Node> = ranks
        .iter()
        .filter_map(|&r| {
            let id = engine.scratch.spatial_index.node_id_at(r)?;
            engine.sync.view_doc.nodes.get(id)
        })
        .collect();
    let hook = Some(engine.layout_hook());
    hit_test_candidates_with_layout(
        &engine.sync.view_doc,
        &candidates,
        (&engine.sync.text, hook),
        (world, zoom, engine.entered_group.as_ref(), deep),
        Some(&engine.scratch.spatial_index.hierarchy),
    )
}

fn resolve_hover_node(engine: &mut CanvasEngine, screen: Vec2, mods: u8) -> Option<NodeId> {
    if engine.tool_mode != ToolMode::Select {
        return None;
    }
    let world = engine.camera.screen_to_world(screen);
    if !crate::is_bounded_world(world) {
        return None;
    }
    if let Some(widget_id) = hit_visible_widget_header_bridge(engine, world) {
        return Some(widget_id);
    }
    hit_test_indexed(engine, world, (mods & MOD_PRIMARY) != 0)
}

/// Handle pointer down in `Select` (`V`), `Text` (`T`), `Lasso` (`L`), `Section` (`⇧S`), or `Connector` (`A`) mode.
pub fn pointer_down(engine: &mut CanvasEngine, screen: Vec2, mods: u8) {
    if !screen.is_finite() {
        return;
    }
    let world = engine.camera.screen_to_world(screen);
    if !crate::is_bounded_world(world) {
        return;
    }
    if matches!(engine.tool, ToolState::EditingText { .. }) {
        engine.end_editing();
    }
    if matches!(engine.tool, ToolState::InteractingWidget { .. }) {
        engine.end_widget_interaction();
    }
    let shift = (mods & MOD_SHIFT) != 0;
    let deep = (mods & MOD_PRIMARY) != 0;

    match engine.tool_mode {
        ToolMode::Text => {
            engine.selection.clear();
            engine.entered_group = None;
            engine.tool = ToolState::CreatingText {
                start_world: world,
                current_world: world,
            };
        }
        ToolMode::Card => {
            engine.selection.clear();
            engine.entered_group = None;
            engine.tool = ToolState::CreatingCard {
                start_world: world,
                current_world: world,
            };
        }
        ToolMode::Lasso => pointer_down_lasso(engine, world, shift, deep),
        ToolMode::Section => {
            engine.selection.clear();
            engine.entered_group = None;
            engine.tool = ToolState::CreatingSection {
                start_world: world,
                current_world: world,
            };
        }
        ToolMode::Connector => pointer_down_connector(engine, world),
        ToolMode::Select => pointer_down_select(engine, screen, world, mods),
        ToolMode::Ink | ToolMode::Highlighter | ToolMode::Eraser | ToolMode::Hand => {}
    }
}

fn pointer_down_lasso(engine: &mut CanvasEngine, world: Vec2, shift: bool, deep: bool) {
    let initial_selection = if shift {
        engine.selection.clone()
    } else {
        engine.selection.clear();
        BTreeSet::new()
    };
    engine.tool = ToolState::Lasso {
        polygon_world: vec![world],
        additive: shift,
        deep,
        initial_selection,
    };
}

fn pointer_down_connector(engine: &mut CanvasEngine, world: Vec2) {
    engine.selection.clear();
    engine.entered_group = None;
    let empty = BTreeSet::new();
    let scene =
        EffectiveScene::durable_with_layout(&engine.sync.view_doc, Some(engine.layout_hook()));
    let snapped = nearest_anchor_at(&scene, &engine.sync.text, world, engine.camera.zoom, &empty);
    let start = snapped
        .as_ref()
        .map_or(ConnectorEndpoint::Free { pos: world }, |(ep, _)| ep.clone());
    engine.tool = ToolState::CreatingConnector(CreatingConnectorState {
        start,
        current_world: world,
        hover_target: snapped,
    });
}

fn try_begin_handle_gesture(engine: &mut CanvasEngine, screen: Vec2, world: Vec2) -> bool {
    let Some(hit) = hit_test_selection_handle(engine, screen) else {
        return false;
    };
    if matches!(
        hit,
        SelectionHandleHit::ConnectorStart | SelectionHandleHit::ConnectorEnd
    ) {
        let Some((cid, _)) = single_selected_connector_handles(engine) else {
            return false;
        };
        begin_drag_connector_end(engine, &cid, hit == SelectionHandleHit::ConnectorStart);
        return true;
    }
    let Some((b, rot)) = selection_world_box(engine) else {
        return false;
    };
    match hit {
        SelectionHandleHit::RotateHandle => begin_rotate(engine, b, world, None),
        SelectionHandleHit::Resize { handle } => begin_resize(engine, handle, b, rot, world),
        SelectionHandleHit::CornerRotate { corner } => {
            begin_rotate(engine, b, world, Some(rotate_corner_base_rad(corner) + rot));
        }
        SelectionHandleHit::ConnectorStart | SelectionHandleHit::ConnectorEnd => return false,
    }
    true
}

fn toggle_selection_member(doc: &BoardDoc, selection: &mut BTreeSet<NodeId>, hit_id: &NodeId) {
    if selection.remove(hit_id) {
        return;
    }
    selection.retain(|existing| {
        !is_descendant_or_self(doc, hit_id, existing)
            && !is_descendant_or_self(doc, existing, hit_id)
    });
    selection.insert(hit_id.clone());
}

fn pointer_down_select(engine: &mut CanvasEngine, screen: Vec2, world: Vec2, mods: u8) {
    let shift = (mods & MOD_SHIFT) != 0;
    let deep = (mods & MOD_PRIMARY) != 0;

    // 0. Revealed widget GPU header pills sit 4px above the top edge; handle pause toggle & drag zone
    //    before selection resize/rotate handles so the pill never collides with top/NW handles.
    let header_hit = hit_visible_widget_header_part(engine, world);
    if let Some((widget_id, WidgetHeaderPart::Pause)) = header_hit {
        let _ = engine.toggle_widget_paused(&widget_id);
        return;
    }

    // 1. Check active selection/connector handles unless deep-selecting (`⌘`/`Ctrl`) or grabbing a widget header pill.
    if !deep && header_hit.is_none() && try_begin_handle_gesture(engine, screen, world) {
        return;
    }

    // 2. Hit-test top-most target: `deep` selects the deepest leaf directly; regular click
    //    resolves via `entered_group` while keeping already-selected deep leaves draggable.
    let header_drag_id = header_hit.map(|(id, _)| id);
    if let Some(leaf_id) = header_drag_id.or_else(|| hit_test_indexed(engine, world, true)) {
        let hit_id = if deep || (!shift && engine.selection.contains(&leaf_id)) {
            leaf_id
        } else {
            selectable_unit_for(
                &engine.sync.view_doc,
                &leaf_id,
                engine.entered_group.as_ref(),
            )
        };
        if shift {
            toggle_selection_member(&engine.sync.view_doc, &mut engine.selection, &hit_id);
            if deep {
                engine.entered_group = direct_group_parent(&engine.sync.view_doc, &hit_id);
            }
            return;
        }
        if deep {
            engine.entered_group = direct_group_parent(&engine.sync.view_doc, &hit_id);
        } else if let Some(ref entered) = engine.entered_group
            && engine
                .sync
                .view_doc
                .nodes
                .get(&hit_id)
                .and_then(|n| n.parent.as_ref())
                != Some(entered)
            && !engine.selection.contains(&hit_id)
        {
            engine.entered_group = None;
        }
        if !engine.selection.contains(&hit_id) {
            engine.selection.clear();
            engine.selection.insert(hit_id);
        }
        begin_drag(engine, world);
        return;
    }

    // 3. Empty canvas click/drag -> exit group drill-in & start marquee selection.
    engine.entered_group = None;
    let initial_selection = if shift {
        engine.selection.clone()
    } else {
        engine.selection.clear();
        BTreeSet::new()
    };
    engine.tool = ToolState::Marquee {
        start_world: world,
        current_world: world,
        additive: shift,
        deep,
        initial_selection,
    };
}

/// Handle pointer move for selection, lasso, transforms, section creation, and connectors.
pub fn pointer_move(engine: &mut CanvasEngine, screen: Vec2, mods: u8) {
    if !screen.is_finite() {
        return;
    }
    let world = engine.camera.screen_to_world(screen);
    if !crate::is_bounded_world(world) {
        return;
    }
    let shift = (mods & MOD_SHIFT) != 0;
    let alt = (mods & MOD_ALT) != 0;
    match &engine.tool {
        ToolState::Marquee { .. } => pointer_move_marquee(engine, world),
        ToolState::Lasso { .. } => pointer_move_lasso(engine, world),
        ToolState::Dragging(_) => pointer_move_drag(engine, world, mods),
        ToolState::Resizing(_) => pointer_move_resize(engine, world, shift, alt),
        ToolState::Rotating(rot) => pointer_move_rotate(engine, &rot.clone(), world, shift),
        ToolState::CreatingText { start_world, .. } => {
            engine.tool = ToolState::CreatingText {
                start_world: *start_world,
                current_world: world,
            };
        }
        ToolState::CreatingCard { start_world, .. } => {
            engine.tool = ToolState::CreatingCard {
                start_world: *start_world,
                current_world: world,
            };
        }
        ToolState::CreatingSection { start_world, .. } => {
            engine.tool = ToolState::CreatingSection {
                start_world: *start_world,
                current_world: world,
            };
        }
        ToolState::CreatingConnector(_) => pointer_move_creating_connector(engine, world),
        ToolState::DraggingConnectorEnd(_) => pointer_move_connector_end(engine, world),
        _ => update_hover(engine, screen, mods),
    }
}

/// Commit any in-flight selection/lasso/section/connector manipulation atomically on `PointerUp`.
pub fn pointer_up(engine: &mut CanvasEngine, screen: Vec2) {
    let prev = core::mem::take(&mut engine.tool);
    match prev {
        ToolState::Marquee { .. } => {}
        ToolState::Lasso { .. } => {
            if !engine.selection.is_empty() {
                engine.set_tool_mode(ToolMode::Select);
            }
        }
        ToolState::Dragging(mut drag) => {
            if let Some(ac) = drag.alt_clones.take() {
                commit_alt_drag(engine, drag, ac);
            } else {
                commit_transform_from_originals(engine, &drag.originals, None, true);
            }
        }
        ToolState::Resizing(res) => {
            commit_transform_from_originals(engine, &res.originals, Some(res.handle), false);
        }
        ToolState::Rotating(rot) => {
            commit_transform_from_originals(engine, &rot.originals, None, false);
        }
        ToolState::CreatingText {
            start_world,
            current_world,
        } => {
            let end_world = resolve_end_world(engine.camera, screen, current_world);
            finish_create_loose_text(engine, start_world, end_world);
        }
        ToolState::CreatingCard {
            start_world,
            current_world,
        } => {
            let end_world = resolve_end_world(engine.camera, screen, current_world);
            finish_create_card(engine, start_world, end_world);
        }
        ToolState::CreatingSection {
            start_world,
            current_world,
        } => {
            let end_world = resolve_end_world(engine.camera, screen, current_world);
            finish_create_section(engine, start_world, end_world);
        }
        ToolState::CreatingConnector(cc) => {
            let end_world = resolve_end_world(engine.camera, screen, cc.current_world);
            finish_create_connector(engine, cc, end_world);
        }
        ToolState::DraggingConnectorEnd(st) => commit_connector_end(engine, *st),
        other => {
            engine.tool = other;
        }
    }
}

fn resolve_end_world(cam: Camera, screen: Vec2, fallback: Vec2) -> Vec2 {
    if screen.is_finite() {
        let world = cam.screen_to_world(screen);
        if crate::is_bounded_world(world) {
            return world;
        }
    }
    fallback
}

/// Cancel an in-flight drag/resize/rotate/lasso/connector gesture cleanly and restore originals.
pub fn cancel_select_gesture(engine: &mut CanvasEngine, prev: ToolState) {
    match prev {
        ToolState::Dragging(d) => {
            if let Some(ac) = d.alt_clones {
                remove_alt_preview_clones(&mut engine.sync.view_doc, &ac.clones);
                engine.selection = d.original_selection;
            }
            restore_originals(&mut engine.sync.view_doc, &d.originals);
        }
        ToolState::Resizing(r) => restore_originals(&mut engine.sync.view_doc, &r.originals),
        ToolState::Rotating(r) => restore_originals(&mut engine.sync.view_doc, &r.originals),
        ToolState::DraggingConnectorEnd(mut st) => {
            if engine.sync.view_doc.nodes.contains_key(&st.node_id) {
                sync_snapshot_links(&mut st.original, &engine.sync.view_doc.nodes);
                engine.sync.view_doc.nodes.insert(st.node_id, st.original);
            }
        }
        ToolState::Marquee {
            initial_selection, ..
        }
        | ToolState::Lasso {
            initial_selection, ..
        } => {
            engine.selection = initial_selection;
        }
        _ => {}
    }
}
