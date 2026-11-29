use crate::CanvasEngine;
use crate::actions::{ActionId, context_action_for};
use crate::connector::{
    nearest_anchor_at, polyline_bounds, resolve_endpoint, route_between, route_connector,
    route_connector_in_scene,
};
pub(crate) use crate::geometry::{
    descendants_of, direct_group_parent, effective_node_bounds, effective_node_rotation,
    hit_test_deep_node, hit_test_node, is_descendant_or_self, node_local_to_world, node_world_aabb,
    polygon_intersects_node, rect_center, rotate_node_around, rotate_vec, scale_ink_in_bounds,
    section_header_rect, selectable_unit_for, translate_node, union_node_aabbs,
    world_to_node_local,
};
use crate::hierarchy::{
    apply_section_drop_reparenting, can_group_selection, can_ungroup_selection,
    finish_create_section,
};
use crate::keymap::{MOD_PRIMARY, MOD_SHIFT};
use crate::selection_style::{
    ConnectorStyleView, InkStyleView, SectionStyleView, TextStyleView, selected_connector_style,
    selected_ink_style, selected_section_style, selected_text_style,
};
use crate::state::{
    CreatingConnectorState, DraggingConnectorEndState, DraggingState, InputModality, ResizeHandle,
    ResizingState, RotatingState, SnapGuide, ToolMode, ToolState,
};
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{
    CardChrome, CardStyle, Command, ConnectorCap, ConnectorEndpoint, Node, NodeId, NodeKind,
    NodeTransform, TextSizing,
};
use canvas_sync::{BoardDoc, TextCrdt};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

const CONNECTOR_HANDLE_HIT_PX: f64 = 16.0;
const CORNER_HIT_FINE_PX: f64 = 10.0;
const CORNER_HIT_COARSE_PX: f64 = 14.0;
const CORNER_INNER_HIT_PX: f64 = 12.0;
const CORNER_ROTATE_OUTER_PX: f64 = 26.0;
const CORNER_ROTATE_OVERLAP_PX: f64 = 8.0;
const EDGE_OUTER_HIT_PX: f64 = 10.0;
const EDGE_INNER_HIT_PX: f64 = 6.0;
const ROTATE_HIT_PX: f64 = 22.0;
const ROTATE_OFFSET_PX: f64 = 32.0;
const SNAP_THRESHOLD_PX: f64 = 6.0;
const MIN_NODE_SIZE: f64 = 24.0;
const MIN_CARD_WIDTH: f64 = 120.0;
const MIN_SECTION_SIZE: f64 = 120.0;
const DEFAULT_CARD_W: f64 = 300.0;
const DEFAULT_CARD_H: f64 = 150.0;
const MIN_DRAG_CARD_W: f64 = 160.0;
const MIN_DRAG_CARD_H: f64 = 130.0;
const CARD_DRAG_THRESHOLD_PX: f64 = 6.0;

/// Screen-space oriented bounding box for selection & hover outlines.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ScreenBox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub rotation_rad: f64,
}

/// Screen-space position of one resize handle.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ScreenHandle {
    pub kind: ResizeHandle,
    pub x: f64,
    pub y: f64,
}

/// Screen-space smart-snap alignment or equal-gap guide line.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ScreenSnapGuide {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
    pub is_gap: bool,
}

/// Screen-space start/end drag handles projected when a single `Connector` is selected.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct ConnectorHandlesView {
    pub start: Vec2,
    pub end: Vec2,
    pub start_bound: bool,
    pub end_bound: bool,
}

/// Single contextual action projected from `ActionRegistry` for selection bars & context menus.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ContextAction {
    pub id: String,
    pub copy_id: String,
    pub fallback_title: String,
    pub shortcut: Option<String>,
    pub destructive: bool,
}

/// Complete Rust-projected overlay & contextual capability state for Web & iPad selection surfaces.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SelectionOverlayView {
    pub selected_ids: Vec<String>,
    pub selection_box: Option<ScreenBox>,
    pub handles: Vec<ScreenHandle>,
    pub rotate_handle: Option<Vec2>,
    pub hover_box: Option<ScreenBox>,
    pub marquee: Option<Rect>,
    pub lasso_polygon: Vec<Vec2>,
    pub creating_text: Option<Rect>,
    pub creating_card: Option<Rect>,
    pub creating_section: Option<Rect>,
    pub connector_handles: Option<ConnectorHandlesView>,
    pub connector_snap_point: Option<Vec2>,
    pub snap_guides: Vec<ScreenSnapGuide>,
    pub active_text_style: Option<TextStyleView>,
    pub active_ink_style: Option<InkStyleView>,
    pub active_section_style: Option<SectionStyleView>,
    pub active_connector_style: Option<ConnectorStyleView>,
    pub can_group: bool,
    pub can_ungroup: bool,
    pub context_actions: Vec<ContextAction>,
    pub hover_cursor: &'static str,
}

/// Update hovered node & cursor hint when moving pointer in `Select`, `Text`, `Lasso`, `Section`, or `Connector` mode.
pub fn update_hover(engine: &mut CanvasEngine, screen: Vec2, mods: u8) {
    if !screen.is_finite() || !matches!(engine.tool, ToolState::Idle) {
        return;
    }
    engine.hover_screen = Some(screen);
    engine.hover_mods = mods;
    if engine.tool_mode == ToolMode::Select {
        let world = engine.camera.screen_to_world(screen);
        let deep = (mods & MOD_PRIMARY) != 0;
        engine.hovered_node = if deep {
            hit_test_deep_node(
                &engine.sync.view_doc,
                &engine.sync.text,
                world,
                engine.camera.zoom,
            )
        } else {
            hit_test_node(
                &engine.sync.view_doc,
                &engine.sync.text,
                world,
                engine.camera.zoom,
                engine.entered_group.as_ref(),
            )
        };
    } else {
        engine.hovered_node = None;
    }
}

/// Handle pointer down in `Select` (`V`), `Text` (`T`), `Lasso` (`L`), `Section` (`⇧S`), or `Connector` (`A`) mode.
pub fn pointer_down(engine: &mut CanvasEngine, screen: Vec2, mods: u8) {
    if !screen.is_finite() {
        return;
    }
    if matches!(engine.tool, ToolState::EditingText { .. }) {
        engine.end_editing();
    }
    let world = engine.camera.screen_to_world(screen);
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
        ToolMode::Ink | ToolMode::Eraser | ToolMode::Hand => {}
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
    let snapped = nearest_anchor_at(
        &engine.sync.view_doc,
        &engine.sync.text,
        world,
        engine.camera.zoom,
        &empty,
    );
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
    if let Some((cid, handles)) = single_selected_connector_handles(engine) {
        let r2 = CONNECTOR_HANDLE_HIT_PX * CONNECTOR_HANDLE_HIT_PX;
        if (screen - handles.start).length_sq() <= r2 {
            begin_drag_connector_end(engine, &cid, true);
            return true;
        }
        if (screen - handles.end).length_sq() <= r2 {
            begin_drag_connector_end(engine, &cid, false);
            return true;
        }
    }

    if let Some((box_world, rot)) = selection_world_box(engine)
        && !is_single_connector_selected(engine)
    {
        if show_touch_rotate_handle(engine)
            && hit_rotate_handle(engine.camera, box_world, rot, screen)
        {
            begin_rotate(engine, box_world, world, None);
            return true;
        }
        if let Some(handle) = hit_resize_handle(
            engine.camera,
            (box_world, rot),
            screen,
            engine.input_modality,
        ) {
            begin_resize(engine, handle, box_world, rot, world);
            return true;
        }
        if can_rotate_selection(engine)
            && let Some(corner) = hit_corner_rotate(engine.camera, box_world, rot, screen)
        {
            let cursor_base = rotate_corner_base_rad(corner) + rot;
            begin_rotate(engine, box_world, world, Some(cursor_base));
            return true;
        }
    }
    false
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

    // 1. Check active selection/connector handles unless deep-selecting (`⌘`/`Ctrl`) through a group.
    if !deep && try_begin_handle_gesture(engine, screen, world) {
        return;
    }

    // 2. Hit-test top-most target: `deep` selects the deepest leaf directly; regular click
    //    resolves via `entered_group` while keeping already-selected deep leaves draggable.
    if let Some(leaf_id) = hit_test_deep_node(
        &engine.sync.view_doc,
        &engine.sync.text,
        world,
        engine.camera.zoom,
    ) {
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
    let shift = (mods & MOD_SHIFT) != 0;
    match &engine.tool {
        ToolState::Marquee { .. } => pointer_move_marquee(engine, world),
        ToolState::Lasso { .. } => pointer_move_lasso(engine, world),
        ToolState::Dragging(drag) => {
            let raw_delta = world - drag.anchor_world;
            let (snapped_delta, guides) = if shift {
                (raw_delta, Vec::new())
            } else {
                compute_snap(engine, &drag.originals, raw_delta)
            };
            apply_drag_preview(&mut engine.sync.view_doc, &drag.originals, snapped_delta);
            if let ToolState::Dragging(d) = &mut engine.tool {
                d.current_delta = snapped_delta;
                d.snap_guides = guides;
            }
        }
        ToolState::Resizing(res) => {
            let state = res.clone();
            apply_resize_preview(
                &mut engine.sync.view_doc,
                &engine.sync.text,
                &state,
                world,
                shift,
            );
        }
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

fn marquee_hits_node(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    node: &Node,
    start: Vec2,
    rect: Rect,
) -> bool {
    match node.kind {
        NodeKind::Group => false,
        NodeKind::Section { .. } => {
            if section_header_rect(node).intersects(rect) {
                return true;
            }
            if node.bounds.contains_point(start) {
                return false;
            }
            let strictly_inside = rect.x > node.bounds.x
                && rect.y > node.bounds.y
                && rect.x + rect.width < node.bounds.x + node.bounds.width
                && rect.y + rect.height < node.bounds.y + node.bounds.height;
            !strictly_inside && node.bounds.intersects(rect)
        }
        _ => node_world_aabb(doc, node, text).intersects(rect),
    }
}

fn pointer_move_marquee(engine: &mut CanvasEngine, world: Vec2) {
    let ToolState::Marquee {
        start_world,
        additive,
        deep,
        initial_selection,
        ..
    } = &engine.tool
    else {
        return;
    };
    let (start, add, is_deep, init) = (*start_world, *additive, *deep, initial_selection.clone());
    let rect = rect_from_points(start, world);
    let mut next_sel = if add { init.clone() } else { BTreeSet::new() };
    for node in engine.sync.view_doc.nodes.values() {
        if marquee_hits_node(&engine.sync.view_doc, &engine.sync.text, node, start, rect) {
            let unit = if is_deep {
                node.id.clone()
            } else {
                selectable_unit_for(
                    &engine.sync.view_doc,
                    &node.id,
                    engine.entered_group.as_ref(),
                )
            };
            next_sel.insert(unit);
        }
    }
    engine.selection = next_sel;
    engine.tool = ToolState::Marquee {
        start_world: start,
        current_world: world,
        additive: add,
        deep: is_deep,
        initial_selection: init,
    };
}

fn pointer_move_lasso(engine: &mut CanvasEngine, world: Vec2) {
    let min_step = (4.0 / Camera::clamped_zoom(engine.camera.zoom)).max(0.5);
    let min_step_sq = min_step * min_step;
    let (poly, add, is_deep, init) = {
        let ToolState::Lasso {
            polygon_world,
            additive,
            deep,
            initial_selection,
        } = &mut engine.tool
        else {
            return;
        };
        if polygon_world
            .last()
            .is_none_or(|prev| (world - *prev).length_sq() >= min_step_sq)
        {
            polygon_world.push(world);
        }
        (
            polygon_world.clone(),
            *additive,
            *deep,
            initial_selection.clone(),
        )
    };
    let mut next_sel = if add { init } else { BTreeSet::new() };
    if poly.len() >= 3 {
        for node in engine.sync.view_doc.nodes.values() {
            if polygon_intersects_node(&engine.sync.view_doc, &engine.sync.text, node, &poly) {
                let unit = if is_deep {
                    node.id.clone()
                } else {
                    selectable_unit_for(
                        &engine.sync.view_doc,
                        &node.id,
                        engine.entered_group.as_ref(),
                    )
                };
                next_sel.insert(unit);
            }
        }
    }
    engine.selection = next_sel;
}

fn pointer_move_rotate(engine: &mut CanvasEngine, rot: &RotatingState, world: Vec2, shift: bool) {
    let angle = (world.y - rot.pivot_world.y).atan2(world.x - rot.pivot_world.x);
    let mut delta = angle - rot.start_angle;
    if shift {
        let step = core::f64::consts::FRAC_PI_6 * 0.5;
        delta = (delta / step).round() * step;
    }
    apply_rotate_preview(
        &mut engine.sync.view_doc,
        &engine.sync.text,
        &rot.originals,
        rot.pivot_world,
        delta,
    );
    if let ToolState::Rotating(r) = &mut engine.tool {
        r.delta_rad = delta;
    }
}

fn pointer_move_creating_connector(engine: &mut CanvasEngine, world: Vec2) {
    let exclude = BTreeSet::new();
    let snapped = nearest_anchor_at(
        &engine.sync.view_doc,
        &engine.sync.text,
        world,
        engine.camera.zoom,
        &exclude,
    );
    if let ToolState::CreatingConnector(cc) = &mut engine.tool {
        cc.current_world = world;
        cc.hover_target = snapped;
    }
}

fn pointer_move_connector_end(engine: &mut CanvasEngine, world: Vec2) {
    let (node_id, is_start) = match &engine.tool {
        ToolState::DraggingConnectorEnd(st) => (st.node_id.clone(), st.is_start),
        _ => return,
    };
    let mut exclude = BTreeSet::new();
    exclude.insert(node_id.clone());
    let snapped = nearest_anchor_at(
        &engine.sync.view_doc,
        &engine.sync.text,
        world,
        engine.camera.zoom,
        &exclude,
    );
    let next_ep = snapped
        .as_ref()
        .map_or(ConnectorEndpoint::Free { pos: world }, |(ep, _)| ep.clone());
    if let Some(node) = engine.sync.view_doc.nodes.get_mut(&node_id)
        && let NodeKind::Connector { start, end, .. } = &mut node.kind
    {
        if is_start {
            *start = next_ep;
        } else {
            *end = next_ep;
        }
    }
    if let ToolState::DraggingConnectorEnd(st) = &mut engine.tool {
        st.hover_target = snapped;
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
        ToolState::Dragging(drag) => {
            commit_transform_from_originals(engine, &drag.originals, None, true);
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
        cam.screen_to_world(screen)
    } else {
        fallback
    }
}

/// Cancel an in-flight drag/resize/rotate/lasso/connector gesture cleanly and restore originals.
pub fn cancel_select_gesture(engine: &mut CanvasEngine, prev: ToolState) {
    match prev {
        ToolState::Dragging(d) => restore_originals(&mut engine.sync.view_doc, &d.originals),
        ToolState::Resizing(r) => restore_originals(&mut engine.sync.view_doc, &r.originals),
        ToolState::Rotating(r) => restore_originals(&mut engine.sync.view_doc, &r.originals),
        ToolState::DraggingConnectorEnd(st) => {
            engine.sync.view_doc.nodes.insert(st.node_id, st.original);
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

fn begin_drag(engine: &mut CanvasEngine, anchor_world: Vec2) {
    let originals = collect_selected_originals(engine, true);
    if originals.is_empty() {
        return;
    }
    engine.tool = ToolState::Dragging(DraggingState {
        anchor_world,
        current_delta: Vec2::ZERO,
        originals,
        snap_guides: Vec::new(),
    });
}

fn begin_resize(
    engine: &mut CanvasEngine,
    handle: ResizeHandle,
    initial_box: Rect,
    group_rotation: f64,
    start_world: Vec2,
) {
    // Resizing a single Section resizes ONLY the Section itself without squishing its children!
    let include_section_children = false;
    let originals = collect_selected_originals(engine, include_section_children);
    if originals.is_empty() {
        return;
    }
    engine.tool = ToolState::Resizing(ResizingState {
        handle,
        start_world,
        initial_box,
        group_rotation,
        originals,
    });
}

fn begin_rotate(
    engine: &mut CanvasEngine,
    box_world: Rect,
    start_world: Vec2,
    cursor_base_rad: Option<f64>,
) {
    let originals = collect_selected_originals(engine, false);
    if originals.is_empty() {
        return;
    }
    let pivot = rect_center(box_world);
    let start_angle = (start_world.y - pivot.y).atan2(start_world.x - pivot.x);
    engine.tool = ToolState::Rotating(RotatingState {
        pivot_world: pivot,
        start_angle,
        delta_rad: 0.0,
        cursor_base_rad,
        originals,
    });
}

fn begin_drag_connector_end(engine: &mut CanvasEngine, node_id: &NodeId, is_start: bool) {
    let Some(orig) = engine.sync.view_doc.nodes.get(node_id).cloned() else {
        return;
    };
    engine.tool = ToolState::DraggingConnectorEnd(Box::new(DraggingConnectorEndState {
        node_id: node_id.clone(),
        is_start,
        original: orig,
        hover_target: None,
    }));
}

fn collect_selected_originals(
    engine: &CanvasEngine,
    include_section_children: bool,
) -> BTreeMap<NodeId, Node> {
    let mut ids = BTreeSet::new();
    for id in &engine.selection {
        let Some(node) = engine.sync.view_doc.nodes.get(id) else {
            continue;
        };
        ids.insert(id.clone());
        let expand = matches!(node.kind, NodeKind::Group)
            || (include_section_children && matches!(node.kind, NodeKind::Section { .. }));
        if expand {
            ids.extend(descendants_of(&engine.sync.view_doc, id));
        }
    }
    let mut map = BTreeMap::new();
    for id in ids {
        if let Some(node) = engine.sync.view_doc.nodes.get(&id) {
            map.insert(id, node.clone());
        }
    }
    map
}

fn restore_originals(doc: &mut BoardDoc, originals: &BTreeMap<NodeId, Node>) {
    for (id, orig) in originals {
        doc.nodes.insert(id.clone(), orig.clone());
    }
}

fn commit_transform_from_originals(
    engine: &mut CanvasEngine,
    originals: &BTreeMap<NodeId, Node>,
    resize_handle: Option<ResizeHandle>,
    check_section_reparent: bool,
) {
    let mut updated_nodes = Vec::new();
    let mut transforms = Vec::new();
    let mut changed = false;
    let mut needs_full_update = false;
    let width_dragged = resize_handle.is_some_and(is_width_handle);
    let height_dragged = resize_handle.is_some_and(is_height_handle);

    for (id, orig) in originals {
        let Some(cur) = engine.sync.view_doc.nodes.get(id).cloned() else {
            continue;
        };
        let mut next = cur.clone();
        if let NodeKind::Card {
            text_key, style, ..
        } = &mut next.kind
        {
            if width_dragged && style.sizing == TextSizing::AutoWidth {
                style.sizing = TextSizing::AutoHeight;
            }
            if height_dragged
                && style.chrome == CardChrome::Loose
                && style.sizing != TextSizing::Fixed
            {
                let body = engine.sync.text.get_text(text_key);
                let laid = canvas_layout::layout_card_styled(&body, next.bounds.width, style);
                if next.bounds.height > laid.size_height + 1.0 {
                    style.sizing = TextSizing::Fixed;
                }
            }
        }
        let kind_changed = next.kind != orig.kind;
        let moved = (next.bounds.x - orig.bounds.x).abs() > 1e-4
            || (next.bounds.y - orig.bounds.y).abs() > 1e-4
            || (next.bounds.width - orig.bounds.width).abs() > 1e-4
            || (next.bounds.height - orig.bounds.height).abs() > 1e-4
            || (next.rotation_rad - orig.rotation_rad).abs() > 1e-5;
        if !(moved || kind_changed) {
            continue;
        }
        changed = true;
        needs_full_update |= kind_changed;
        transforms.push(NodeTransform {
            id: id.clone(),
            bounds: next.bounds,
            rotation_rad: next.rotation_rad,
        });
        updated_nodes.push(next);
    }

    if check_section_reparent && !updated_nodes.is_empty() {
        let roots = engine.selection.clone();
        if apply_section_drop_reparenting(engine, originals, &roots, &mut updated_nodes) {
            changed = true;
            needs_full_update = true;
        }
    }

    if changed {
        append_ancestor_group_updates(engine, originals, &mut transforms, &mut updated_nodes);
    }

    restore_originals(&mut engine.sync.view_doc, originals);
    if !changed {
        return;
    }

    if needs_full_update {
        let _ = engine.dispatch(&Command::UpdateNodes {
            nodes: updated_nodes,
            agent_turn: None,
        });
    } else {
        let _ = engine.dispatch(&Command::TransformNodes {
            updates: transforms,
            agent_turn: None,
        });
    }
}

fn append_ancestor_group_updates(
    engine: &CanvasEngine,
    originals: &BTreeMap<NodeId, Node>,
    transforms: &mut Vec<NodeTransform>,
    updated_nodes: &mut Vec<Node>,
) {
    let mut visited = BTreeSet::new();
    for id in originals.keys() {
        let mut cursor = engine
            .sync
            .view_doc
            .nodes
            .get(id)
            .and_then(|n| n.parent.as_ref());
        while let Some(pid) = cursor {
            if !visited.insert(pid) {
                break;
            }
            let Some(parent) = engine.sync.view_doc.nodes.get(pid) else {
                break;
            };
            if matches!(parent.kind, NodeKind::Group) && !originals.contains_key(pid) {
                let next_bounds =
                    effective_node_bounds(&engine.sync.view_doc, &engine.sync.text, parent);
                let bounds_changed = (next_bounds.x - parent.bounds.x).abs() > 1e-4
                    || (next_bounds.y - parent.bounds.y).abs() > 1e-4
                    || (next_bounds.width - parent.bounds.width).abs() > 1e-4
                    || (next_bounds.height - parent.bounds.height).abs() > 1e-4;
                if bounds_changed {
                    let mut updated = parent.clone();
                    updated.bounds = next_bounds;
                    transforms.push(NodeTransform {
                        id: updated.id.clone(),
                        bounds: updated.bounds,
                        rotation_rad: updated.rotation_rad,
                    });
                    updated_nodes.push(updated);
                }
            }
            cursor = parent.parent.as_ref();
        }
    }
}

fn finish_create_connector(engine: &mut CanvasEngine, cc: CreatingConnectorState, end_world: Vec2) {
    let empty = BTreeSet::new();
    let end_snap = cc.hover_target.or_else(|| {
        nearest_anchor_at(
            &engine.sync.view_doc,
            &engine.sync.text,
            end_world,
            engine.camera.zoom,
            &empty,
        )
    });
    let end = end_snap.map_or(ConnectorEndpoint::Free { pos: end_world }, |(ep, _)| ep);
    let r_s = resolve_endpoint(
        &engine.sync.view_doc,
        &engine.sync.text,
        &cc.start,
        end_world,
    );
    let r_e = resolve_endpoint(&engine.sync.view_doc, &engine.sync.text, &end, end_world);
    if (r_e.pos - r_s.pos).length_sq() < 9.0 {
        return;
    }

    let route = route_between(r_s, r_e);
    let bounds = polyline_bounds(&route.points, 8.0);
    let id = engine.alloc_node_id("conn");
    let z_order = format!("a{:06}", engine.next_id_seq);
    let node = Node {
        id: id.clone(),
        parent: None,
        bounds,
        rotation_rad: 0.0,
        z_order,
        kind: NodeKind::Connector {
            start: cc.start,
            end,
            color: engine.prefs.active_color(),
            width: 2.5,
            start_cap: ConnectorCap::None,
            end_cap: ConnectorCap::Arrow,
        },
        extra: BTreeMap::new(),
    };
    engine.set_tool_mode(ToolMode::Select);
    if engine
        .dispatch(&Command::CreateNode {
            node,
            agent_turn: None,
        })
        .is_ok()
    {
        engine.selection.clear();
        engine.selection.insert(id);
    }
}

fn commit_connector_end(engine: &mut CanvasEngine, st: DraggingConnectorEndState) {
    let Some(mut cur) = engine.sync.view_doc.nodes.get(&st.node_id).cloned() else {
        return;
    };
    if let Some(route) = route_connector(&engine.sync.view_doc, &engine.sync.text, &cur) {
        cur.bounds = polyline_bounds(&route.points, 8.0);
    }
    let changed = cur.kind != st.original.kind;
    engine
        .sync
        .view_doc
        .nodes
        .insert(st.node_id.clone(), st.original);
    if changed {
        let _ = engine.dispatch(&Command::UpdateNodes {
            nodes: vec![cur],
            agent_turn: None,
        });
    }
}

fn finish_create_loose_text(engine: &mut CanvasEngine, start_world: Vec2, end_world: Vec2) {
    let z = Camera::clamped_zoom(engine.camera.zoom);
    let drag_px = (end_world.x - start_world.x).abs() * z;
    if drag_px < 20.0
        && let Some(hit_id) = hit_test_node(
            &engine.sync.view_doc,
            &engine.sync.text,
            start_world,
            engine.camera.zoom,
            engine.entered_group.as_ref(),
        )
        && engine.sync.view_doc.nodes.get(&hit_id).is_some_and(|n| {
            matches!(
                n.kind,
                NodeKind::Card { style, .. } if style.chrome == CardChrome::Loose
            )
        })
    {
        let screen = engine.camera.world_to_screen(start_world);
        engine.set_tool_mode(ToolMode::Select);
        if engine.begin_editing_at(screen).is_some() {
            return;
        }
    }
    let (bounds, style) = if drag_px >= 20.0 {
        let r = rect_from_points(start_world, end_world);
        (
            Rect::new(r.x, r.y, r.width.max(80.0), r.height.max(32.0)),
            CardStyle::loose(TextSizing::AutoHeight),
        )
    } else {
        (
            Rect::new(start_world.x, start_world.y - 11.0, 16.0, 22.0),
            CardStyle::loose(TextSizing::AutoWidth),
        )
    };
    engine.set_tool_mode(ToolMode::Select);
    if let Ok(id) = engine.create_styled_card(bounds, "", style) {
        engine.selection.clear();
        engine.selection.insert(id.clone());
        let _ = engine.begin_editing_node(&id);
    }
}

fn finish_create_card(engine: &mut CanvasEngine, start_world: Vec2, end_world: Vec2) {
    let z = Camera::clamped_zoom(engine.camera.zoom);
    let drag_px = (end_world.x - start_world.x).hypot(end_world.y - start_world.y) * z;
    let bounds = if drag_px >= CARD_DRAG_THRESHOLD_PX {
        let r = rect_from_points(start_world, end_world);
        Rect::new(
            r.x,
            r.y,
            r.width.max(MIN_DRAG_CARD_W),
            r.height.max(MIN_DRAG_CARD_H),
        )
    } else {
        Rect::new(
            start_world.x - DEFAULT_CARD_W * 0.5,
            start_world.y - DEFAULT_CARD_H * 0.5,
            DEFAULT_CARD_W,
            DEFAULT_CARD_H,
        )
    };
    engine.set_tool_mode(ToolMode::Select);
    if let Ok(id) = engine.create_styled_card(bounds, "", CardStyle::default()) {
        engine.selection.clear();
        engine.selection.insert(id.clone());
        let _ = engine.begin_editing_node(&id);
    }
}

fn apply_drag_preview(doc: &mut BoardDoc, originals: &BTreeMap<NodeId, Node>, delta: Vec2) {
    for (id, orig) in originals {
        let mut next = orig.clone();
        translate_node(&mut next, delta);
        doc.nodes.insert(id.clone(), next);
    }
}

fn apply_resize_preview(
    doc: &mut BoardDoc,
    text: &impl TextCrdt,
    res: &ResizingState,
    world: Vec2,
    aspect_lock: bool,
) {
    let width_dragged = is_width_handle(res.handle);
    if res.originals.len() == 1
        && let Some((id, orig)) = res.originals.iter().next()
    {
        apply_single_resize(
            doc,
            text,
            (id, orig),
            res,
            (world, aspect_lock, width_dragged),
        );
        return;
    }
    apply_multi_resize(doc, text, res, (world, aspect_lock, width_dragged));
}

fn apply_single_resize(
    doc: &mut BoardDoc,
    text: &impl TextCrdt,
    target: (&NodeId, &Node),
    res: &ResizingState,
    drag: (Vec2, bool, bool),
) {
    let (id, orig) = target;
    let (world, aspect_lock, width_dragged) = drag;
    let mut next = orig.clone();
    let next_bounds = match &mut next.kind {
        NodeKind::Card {
            text_key, style, ..
        } => {
            if width_dragged && style.sizing == TextSizing::AutoWidth {
                style.sizing = TextSizing::AutoHeight;
            }
            let body = text.get_text(text_key);
            let b = resize_card_single_rotated(
                (res.initial_box, orig.rotation_rad),
                (res.handle, world, aspect_lock),
                (&body, *style),
            );
            if is_height_handle(res.handle)
                && style.chrome == CardChrome::Loose
                && style.sizing != TextSizing::Fixed
            {
                let laid = canvas_layout::layout_card_styled(&body, b.width, style);
                if b.height > laid.size_height + 1.0 {
                    style.sizing = TextSizing::Fixed;
                }
            }
            b
        }
        NodeKind::Ink(stroke) => {
            let b = resize_single_rotated(
                orig.bounds,
                orig.rotation_rad,
                res.handle,
                world,
                aspect_lock,
                MIN_NODE_SIZE,
            );
            scale_ink_in_bounds(stroke, orig.bounds, b);
            b
        }
        NodeKind::Section { .. } => resize_single_rotated(
            orig.bounds,
            0.0,
            res.handle,
            world,
            aspect_lock,
            MIN_SECTION_SIZE,
        ),
        NodeKind::Media { .. }
        | NodeKind::Widget { .. }
        | NodeKind::Group
        | NodeKind::Connector { .. } => resize_single_rotated(
            orig.bounds,
            effective_node_rotation(orig),
            res.handle,
            world,
            aspect_lock,
            MIN_NODE_SIZE,
        ),
    };
    next.bounds = next_bounds;
    doc.nodes.insert(id.clone(), next);
}

fn apply_multi_resize(
    doc: &mut BoardDoc,
    text: &impl TextCrdt,
    res: &ResizingState,
    drag: (Vec2, bool, bool),
) {
    let (world, aspect_lock, width_dragged) = drag;
    let next_group = resize_axis_aligned(res.initial_box, res.handle, world, aspect_lock);
    let sx = if res.initial_box.width > 1e-4 {
        next_group.width / res.initial_box.width
    } else {
        1.0
    };
    let sy = if res.initial_box.height > 1e-4 {
        next_group.height / res.initial_box.height
    } else {
        1.0
    };
    let orig_doc = doc.clone();
    for (id, orig) in &res.originals {
        if matches!(orig.kind, NodeKind::Group) {
            let mut next = orig.clone();
            next.bounds = next_group;
            doc.nodes.insert(id.clone(), next);
            continue;
        }
        let orig_eff = effective_node_bounds(&orig_doc, text, orig);
        let mut b = Rect::new(
            next_group.x + (orig_eff.x - res.initial_box.x) * sx,
            next_group.y + (orig_eff.y - res.initial_box.y) * sy,
            (orig_eff.width * sx).max(MIN_NODE_SIZE),
            (orig_eff.height * sy).max(MIN_NODE_SIZE),
        );
        let mut next = orig.clone();
        match &mut next.kind {
            NodeKind::Ink(stroke) => scale_ink_in_bounds(stroke, orig.bounds, b),
            NodeKind::Card {
                text_key, style, ..
            } => {
                if width_dragged && style.sizing == TextSizing::AutoWidth {
                    style.sizing = TextSizing::AutoHeight;
                }
                if style.sizing != TextSizing::Fixed {
                    let body = text.get_text(text_key);
                    b = clamp_card_rect_to_layout(b, &body, style);
                }
            }
            NodeKind::Connector { start, end, .. } => {
                scale_free_endpoint(start, res.initial_box, next_group, (sx, sy));
                scale_free_endpoint(end, res.initial_box, next_group, (sx, sy));
            }
            NodeKind::Section { .. }
            | NodeKind::Group
            | NodeKind::Media { .. }
            | NodeKind::Widget { .. } => {}
        }
        next.bounds = b;
        doc.nodes.insert(id.clone(), next);
    }
}

fn scale_free_endpoint(ep: &mut ConnectorEndpoint, old: Rect, new: Rect, scale: (f64, f64)) {
    if let ConnectorEndpoint::Free { pos } = ep {
        pos.x = new.x + (pos.x - old.x) * scale.0;
        pos.y = new.y + (pos.y - old.y) * scale.1;
    }
}

const fn is_width_handle(h: ResizeHandle) -> bool {
    matches!(
        h,
        ResizeHandle::E
            | ResizeHandle::W
            | ResizeHandle::Ne
            | ResizeHandle::Nw
            | ResizeHandle::Se
            | ResizeHandle::Sw
    )
}

const fn is_height_handle(h: ResizeHandle) -> bool {
    matches!(
        h,
        ResizeHandle::N
            | ResizeHandle::S
            | ResizeHandle::Ne
            | ResizeHandle::Nw
            | ResizeHandle::Se
            | ResizeHandle::Sw
    )
}

const fn card_min_width(style: CardStyle) -> f64 {
    match style.chrome {
        CardChrome::Card => MIN_CARD_WIDTH,
        CardChrome::Loose => MIN_NODE_SIZE,
    }
}

fn clamp_card_rect_to_layout(mut rect: Rect, text: &str, style: &CardStyle) -> Rect {
    let min_w = card_min_width(*style);
    let cand_w = rect.width.max(min_w);
    let mut laid = canvas_layout::layout_card_styled(text, cand_w, style);
    let actual_w = cand_w.max(laid.size_width);
    if actual_w > cand_w + 0.5 {
        laid = canvas_layout::layout_card_styled(text, actual_w, style);
    }
    rect.width = actual_w;
    rect.height = match style.chrome {
        CardChrome::Card => rect.height.max(laid.size_height).max(MIN_NODE_SIZE),
        CardChrome::Loose => laid.size_height,
    };
    rect
}

fn resize_card_vertical(
    handle: ResizeHandle,
    local_y: f64,
    chrome: CardChrome,
    bounds_and_min: (f64, f64, f64),
) -> (f64, f64) {
    let (mut t, mut b, actual_min_h) = bounds_and_min;
    match handle {
        ResizeHandle::Nw | ResizeHandle::N | ResizeHandle::Ne => {
            t = local_y.min(b - actual_min_h);
        }
        ResizeHandle::Sw | ResizeHandle::S | ResizeHandle::Se => {
            b = local_y.max(t + actual_min_h);
        }
        ResizeHandle::E | ResizeHandle::W => {
            if chrome == CardChrome::Loose || b - t < actual_min_h {
                b = t + actual_min_h;
            }
        }
    }
    (t, b)
}

fn resize_card_single_rotated(
    box_pose: (Rect, f64),
    drag: (ResizeHandle, Vec2, bool),
    card: (&str, CardStyle),
) -> Rect {
    let (orig, rot) = box_pose;
    let (handle, world_pt, aspect_lock) = drag;
    let (text, style) = card;
    if style.sizing == TextSizing::Fixed {
        return resize_single_rotated(orig, rot, handle, world_pt, aspect_lock, MIN_NODE_SIZE);
    }
    let min_w = card_min_width(style);
    let local = world_to_node_local(world_pt, orig, rot);
    let (mut l, mut t, mut r, mut b) = (0.0_f64, 0.0_f64, orig.width, orig.height);

    match handle {
        ResizeHandle::Nw | ResizeHandle::Sw | ResizeHandle::W => {
            l = local.x.min(r - min_w);
        }
        ResizeHandle::Ne | ResizeHandle::Se | ResizeHandle::E => {
            r = local.x.max(l + min_w);
        }
        ResizeHandle::N | ResizeHandle::S => {}
    }

    let cand_w = (r - l).max(min_w);
    let mut laid = canvas_layout::layout_card_styled(text, cand_w, &style);
    let actual_min_w = laid.size_width.max(min_w);
    if r - l < actual_min_w {
        if matches!(
            handle,
            ResizeHandle::Nw | ResizeHandle::Sw | ResizeHandle::W
        ) {
            l = r - actual_min_w;
        } else {
            r = l + actual_min_w;
        }
        if actual_min_w > cand_w + 0.5 {
            laid = canvas_layout::layout_card_styled(text, actual_min_w, &style);
        }
    }

    let actual_min_h = match style.chrome {
        CardChrome::Card => laid.size_height.max(MIN_NODE_SIZE),
        CardChrome::Loose => laid.size_height,
    };
    (t, b) = resize_card_vertical(handle, local.y, style.chrome, (t, b, actual_min_h));

    if aspect_lock && orig.height > 1e-4 && is_corner_handle(handle) {
        let ratio = orig.width / orig.height;
        let next_w = (r - l).max(actual_min_w);
        let target_h = (next_w / ratio).max(actual_min_h);
        if matches!(handle, ResizeHandle::Nw | ResizeHandle::Ne) {
            t = b - target_h;
        } else {
            b = t + target_h;
        }
    }

    let next_w = (r - l).max(actual_min_w);
    let next_h = (b - t).max(actual_min_h);
    let local_center = Vec2::new((l + r) * 0.5, (t + b) * 0.5);
    let world_center = node_local_to_world(local_center, orig, rot);
    Rect::new(
        world_center.x - next_w * 0.5,
        world_center.y - next_h * 0.5,
        next_w,
        next_h,
    )
}

#[allow(clippy::too_many_arguments)]
fn resize_single_rotated(
    orig: Rect,
    rot: f64,
    handle: ResizeHandle,
    world_pt: Vec2,
    aspect_lock: bool,
    min_size: f64,
) -> Rect {
    let local = world_to_node_local(world_pt, orig, rot);
    let (mut l, mut t, mut r, mut b) = (0.0_f64, 0.0_f64, orig.width, orig.height);
    match handle {
        ResizeHandle::Nw => {
            l = local.x.min(r - min_size);
            t = local.y.min(b - min_size);
        }
        ResizeHandle::N => t = local.y.min(b - min_size),
        ResizeHandle::Ne => {
            r = local.x.max(l + min_size);
            t = local.y.min(b - min_size);
        }
        ResizeHandle::E => r = local.x.max(l + min_size),
        ResizeHandle::Se => {
            r = local.x.max(l + min_size);
            b = local.y.max(t + min_size);
        }
        ResizeHandle::S => b = local.y.max(t + min_size),
        ResizeHandle::Sw => {
            l = local.x.min(r - min_size);
            b = local.y.max(t + min_size);
        }
        ResizeHandle::W => l = local.x.min(r - min_size),
    }

    if aspect_lock && orig.height > 1e-4 && is_corner_handle(handle) {
        let ratio = orig.width / orig.height;
        let next_w = (r - l).max(min_size);
        let target_h = (next_w / ratio).max(min_size);
        if matches!(handle, ResizeHandle::Nw | ResizeHandle::Ne) {
            t = b - target_h;
        } else {
            b = t + target_h;
        }
    }

    let next_w = (r - l).max(min_size);
    let next_h = (b - t).max(min_size);
    let local_center = Vec2::new((l + r) * 0.5, (t + b) * 0.5);
    let world_center = node_local_to_world(local_center, orig, rot);
    Rect::new(
        world_center.x - next_w * 0.5,
        world_center.y - next_h * 0.5,
        next_w,
        next_h,
    )
}

fn resize_axis_aligned(
    orig: Rect,
    handle: ResizeHandle,
    world_pt: Vec2,
    aspect_lock: bool,
) -> Rect {
    resize_single_rotated(orig, 0.0, handle, world_pt, aspect_lock, MIN_NODE_SIZE)
}

const fn is_corner_handle(h: ResizeHandle) -> bool {
    matches!(
        h,
        ResizeHandle::Nw | ResizeHandle::Ne | ResizeHandle::Se | ResizeHandle::Sw
    )
}

fn apply_rotate_preview(
    doc: &mut BoardDoc,
    text: &impl TextCrdt,
    originals: &BTreeMap<NodeId, Node>,
    pivot: Vec2,
    delta_rad: f64,
) {
    let orig_doc = doc.clone();
    for (id, orig) in originals {
        let mut next = orig.clone();
        rotate_node_around(&orig_doc, &mut next, orig, text, (pivot, delta_rad));
        doc.nodes.insert(id.clone(), next);
    }
}

fn compute_snap(
    engine: &CanvasEngine,
    originals: &BTreeMap<NodeId, Node>,
    raw_delta: Vec2,
) -> (Vec2, Vec<SnapGuide>) {
    let Some(base_aabb) =
        union_node_aabbs(&engine.sync.view_doc, originals.values(), &engine.sync.text)
    else {
        return (raw_delta, Vec::new());
    };
    let moving = Rect::new(
        base_aabb.x + raw_delta.x,
        base_aabb.y + raw_delta.y,
        base_aabb.width,
        base_aabb.height,
    );
    let threshold = SNAP_THRESHOLD_PX / Camera::clamped_zoom(engine.camera.zoom);
    let others: Vec<Rect> = engine
        .sync
        .view_doc
        .nodes
        .values()
        .filter(|n| {
            !originals.contains_key(&n.id)
                && !matches!(n.kind, NodeKind::Group | NodeKind::Connector { .. })
        })
        .map(|n| node_world_aabb(&engine.sync.view_doc, n, &engine.sync.text))
        .collect();

    let (dx, x_guide) = snap_axis_x(moving, &others, threshold);
    let (dy, y_guide) = snap_axis_y(moving, &others, threshold);
    let mut guides = Vec::new();
    if let Some(g) = x_guide {
        guides.push(g);
    }
    if let Some(g) = y_guide {
        guides.push(g);
    }
    (Vec2::new(raw_delta.x + dx, raw_delta.y + dy), guides)
}

fn snap_axis_x(moving: Rect, others: &[Rect], tol: f64) -> (f64, Option<SnapGuide>) {
    let m_pts = [
        moving.x,
        moving.x + moving.width * 0.5,
        moving.x + moving.width,
    ];
    let mut best: Option<(f64, f64, SnapGuide)> = None;
    for o in others {
        let o_pts = [o.x, o.x + o.width * 0.5, o.x + o.width];
        for mp in m_pts {
            for op in o_pts {
                let diff = op - mp;
                if diff.abs() <= tol && best.is_none_or(|(d, _, _)| diff.abs() < d) {
                    let y1 = moving.y.min(o.y) - 12.0;
                    let y2 = (moving.y + moving.height).max(o.y + o.height) + 12.0;
                    best = Some((
                        diff.abs(),
                        diff,
                        SnapGuide {
                            x1: op,
                            y1,
                            x2: op,
                            y2,
                            is_gap: false,
                        },
                    ));
                }
            }
        }
    }
    if let Some((_, diff, guide)) = best {
        return (diff, Some(guide));
    }
    snap_equal_gap_x(moving, others, tol)
}

fn snap_equal_gap_x(moving: Rect, others: &[Rect], tol: f64) -> (f64, Option<SnapGuide>) {
    let mut left_of: Vec<Rect> = others
        .iter()
        .copied()
        .filter(|o| o.x + o.width <= moving.x + tol)
        .collect();
    left_of.sort_by(|a, b| (a.x + a.width).total_cmp(&(b.x + b.width)));
    if left_of.len() >= 2
        && let (Some(a), Some(b)) = (left_of.get(left_of.len() - 2), left_of.last())
    {
        let gap = b.x - (a.x + a.width);
        if gap > 4.0 {
            let target_x = b.x + b.width + gap;
            let diff = target_x - moving.x;
            if diff.abs() <= tol {
                let y = moving.y + moving.height * 0.5;
                return (
                    diff,
                    Some(SnapGuide {
                        x1: b.x + b.width,
                        y1: y,
                        x2: target_x,
                        y2: y,
                        is_gap: true,
                    }),
                );
            }
        }
    }
    (0.0, None)
}

fn snap_axis_y(moving: Rect, others: &[Rect], tol: f64) -> (f64, Option<SnapGuide>) {
    let m_pts = [
        moving.y,
        moving.y + moving.height * 0.5,
        moving.y + moving.height,
    ];
    let mut best: Option<(f64, f64, SnapGuide)> = None;
    for o in others {
        let o_pts = [o.y, o.y + o.height * 0.5, o.y + o.height];
        for mp in m_pts {
            for op in o_pts {
                let diff = op - mp;
                if diff.abs() <= tol && best.is_none_or(|(d, _, _)| diff.abs() < d) {
                    let x1 = moving.x.min(o.x) - 12.0;
                    let x2 = (moving.x + moving.width).max(o.x + o.width) + 12.0;
                    best = Some((
                        diff.abs(),
                        diff,
                        SnapGuide {
                            x1,
                            y1: op,
                            x2,
                            y2: op,
                            is_gap: false,
                        },
                    ));
                }
            }
        }
    }
    if let Some((_, diff, guide)) = best {
        return (diff, Some(guide));
    }
    (0.0, None)
}

struct ToolOverlayPreviews {
    marquee: Option<Rect>,
    lasso_polygon: Vec<Vec2>,
    creating_text: Option<Rect>,
    creating_card: Option<Rect>,
    creating_section: Option<Rect>,
}

fn project_hover_box(engine: &CanvasEngine, cam: Camera, z: f64) -> Option<ScreenBox> {
    let scene = engine.effective_scene();
    engine
        .hovered_node
        .as_ref()
        .filter(|id| !engine.selection.contains(*id))
        .and_then(|id| engine.sync.view_doc.nodes.get(id))
        .filter(|n| !matches!(n.kind, NodeKind::Connector { .. }))
        .map(|node| {
            let eff = scene.effective_node_bounds(&engine.sync.text, node);
            let tl = cam.world_to_screen(Vec2::new(eff.x, eff.y));
            ScreenBox {
                x: tl.x,
                y: tl.y,
                width: eff.width * z,
                height: eff.height * z,
                rotation_rad: scene.node_rotation(node),
            }
        })
}

fn project_tool_previews(engine: &CanvasEngine, cam: Camera, z: f64) -> ToolOverlayPreviews {
    let marquee = match &engine.tool {
        ToolState::Marquee {
            start_world,
            current_world,
            ..
        } => Some(world_rect_to_screen(
            cam,
            rect_from_points(*start_world, *current_world),
        )),
        _ => None,
    };
    let lasso_polygon = match &engine.tool {
        ToolState::Lasso { polygon_world, .. } => polygon_world
            .iter()
            .map(|&p| cam.world_to_screen(p))
            .collect(),
        _ => Vec::new(),
    };
    let creating_text = match &engine.tool {
        ToolState::CreatingText {
            start_world,
            current_world,
        } => {
            let r = rect_from_points(*start_world, *current_world);
            (r.width * z >= 12.0).then(|| world_rect_to_screen(cam, r))
        }
        _ => None,
    };
    let creating_card = match &engine.tool {
        ToolState::CreatingCard {
            start_world,
            current_world,
        } => {
            let drag_px =
                (current_world.x - start_world.x).hypot(current_world.y - start_world.y) * z;
            (drag_px >= CARD_DRAG_THRESHOLD_PX)
                .then(|| world_rect_to_screen(cam, rect_from_points(*start_world, *current_world)))
        }
        _ => None,
    };
    let creating_section = match &engine.tool {
        ToolState::CreatingSection {
            start_world,
            current_world,
        } => {
            let r = rect_from_points(*start_world, *current_world);
            (r.width * z >= 8.0 || r.height * z >= 8.0).then(|| world_rect_to_screen(cam, r))
        }
        _ => None,
    };
    ToolOverlayPreviews {
        marquee,
        lasso_polygon,
        creating_text,
        creating_card,
        creating_section,
    }
}

/// Project complete selection/hover/marquee/lasso/section/connector/snap overlay state in screen coordinates.
#[must_use]
pub fn project_selection_overlay(engine: &CanvasEngine) -> SelectionOverlayView {
    let cam = engine.camera;
    let z = Camera::clamped_zoom(cam.zoom);
    let selected_ids: Vec<String> = engine.selection.iter().map(|id| id.0.clone()).collect();
    let connector_handles = single_selected_connector_handles(engine).map(|(_, h)| h);

    let selection_world = if connector_handles.is_none() {
        selection_world_box(engine)
    } else {
        None
    };

    let (selection_box, handles, rotate_handle) = if let Some((box_world, rot)) = selection_world {
        let tl = cam.world_to_screen(Vec2::new(box_world.x, box_world.y));
        let sbox = ScreenBox {
            x: tl.x,
            y: tl.y,
            width: box_world.width * z,
            height: box_world.height * z,
            rotation_rad: rot,
        };
        let hs = compute_screen_handles(cam, box_world, rot);
        let rh =
            show_touch_rotate_handle(engine).then(|| compute_rotate_handle(cam, box_world, rot));
        (Some(sbox), hs, rh)
    } else {
        (None, Vec::new(), None)
    };

    let previews = project_tool_previews(engine, cam, z);
    let hover_cursor =
        resolve_hover_cursor(engine, selection_world, rotate_handle, connector_handles);

    SelectionOverlayView {
        selected_ids,
        selection_box,
        handles,
        rotate_handle,
        hover_box: project_hover_box(engine, cam, z),
        marquee: previews.marquee,
        lasso_polygon: previews.lasso_polygon,
        creating_text: previews.creating_text,
        creating_card: previews.creating_card,
        creating_section: previews.creating_section,
        connector_handles,
        connector_snap_point: project_connector_snap_point(engine, cam),
        snap_guides: project_snap_guides(engine, cam),
        active_text_style: selected_text_style(engine),
        active_ink_style: selected_ink_style(engine),
        active_section_style: selected_section_style(engine),
        active_connector_style: selected_connector_style(engine),
        can_group: can_group_selection(engine),
        can_ungroup: can_ungroup_selection(engine),
        context_actions: selection_context_actions(engine, false),
        hover_cursor,
    }
}

fn project_connector_snap_point(engine: &CanvasEngine, cam: Camera) -> Option<Vec2> {
    match &engine.tool {
        ToolState::CreatingConnector(cc) => cc
            .hover_target
            .as_ref()
            .map(|(_, wp)| cam.world_to_screen(*wp)),
        ToolState::DraggingConnectorEnd(st) => st
            .hover_target
            .as_ref()
            .map(|(_, wp)| cam.world_to_screen(*wp)),
        ToolState::Idle if engine.tool_mode == ToolMode::Connector => {
            let screen = engine.hover_screen?;
            let world = cam.screen_to_world(screen);
            let empty = BTreeSet::new();
            nearest_anchor_at(
                &engine.sync.view_doc,
                &engine.sync.text,
                world,
                cam.zoom,
                &empty,
            )
            .map(|(_, wp)| cam.world_to_screen(wp))
        }
        _ => None,
    }
}

fn single_selected_connector_handles(
    engine: &CanvasEngine,
) -> Option<(NodeId, ConnectorHandlesView)> {
    if engine.selection.len() != 1 || matches!(engine.tool, ToolState::EditingText { .. }) {
        return None;
    }
    let scene = engine.effective_scene();
    let id = engine.selection.iter().next()?;
    let node = engine.sync.view_doc.nodes.get(id)?;
    let (start, end) = scene.connector_endpoints(node)?;
    let route = route_connector_in_scene(&scene, &engine.sync.text, node)?;
    Some((
        id.clone(),
        ConnectorHandlesView {
            start: engine.camera.world_to_screen(route.start_pos),
            end: engine.camera.world_to_screen(route.end_pos),
            start_bound: start.bound_node_id().is_some(),
            end_bound: end.bound_node_id().is_some(),
        },
    ))
}

fn is_single_connector_selected(engine: &CanvasEngine) -> bool {
    engine.selection.len() == 1
        && engine.selection.iter().next().is_some_and(|id| {
            engine
                .sync
                .view_doc
                .nodes
                .get(id)
                .is_some_and(|n| matches!(n.kind, NodeKind::Connector { .. }))
        })
}

fn can_rotate_selection(engine: &CanvasEngine) -> bool {
    !(engine.selection.len() == 1
        && engine.selection.iter().next().is_some_and(|id| {
            engine
                .sync
                .view_doc
                .nodes
                .get(id)
                .is_some_and(|n| matches!(n.kind, NodeKind::Section { .. }))
        }))
}

fn show_touch_rotate_handle(engine: &CanvasEngine) -> bool {
    engine.input_modality == InputModality::Coarse && can_rotate_selection(engine)
}

fn project_snap_guides(engine: &CanvasEngine, cam: Camera) -> Vec<ScreenSnapGuide> {
    let ToolState::Dragging(drag) = &engine.tool else {
        return Vec::new();
    };
    drag.snap_guides
        .iter()
        .map(|g| {
            let p1 = cam.world_to_screen(Vec2::new(g.x1, g.y1));
            let p2 = cam.world_to_screen(Vec2::new(g.x2, g.y2));
            ScreenSnapGuide {
                x1: p1.x,
                y1: p1.y,
                x2: p2.x,
                y2: p2.y,
                is_gap: g.is_gap,
            }
        })
        .collect()
}

fn resolve_hover_cursor(
    engine: &CanvasEngine,
    selection_world: Option<(Rect, f64)>,
    rotate_handle: Option<Vec2>,
    connector_handles: Option<ConnectorHandlesView>,
) -> &'static str {
    if let Some(active) = active_tool_cursor(engine) {
        return active;
    }
    if let Some(pos) = engine.hover_screen
        && engine.tool_mode == ToolMode::Select
        && (engine.hover_mods & MOD_PRIMARY) == 0
    {
        return resolve_select_hover_cursor(
            engine,
            pos,
            selection_world,
            rotate_handle,
            connector_handles,
        );
    }
    "default"
}

fn active_tool_cursor(engine: &CanvasEngine) -> Option<&'static str> {
    if matches!(engine.tool, ToolState::Panning { .. }) {
        return Some("grabbing");
    }
    if let ToolState::Rotating(rot) = &engine.tool {
        return Some(rot.cursor_base_rad.map_or("grabbing", |base| {
            rotate_cursor_for_angle(base + rot.delta_rad)
        }));
    }
    if let ToolState::Resizing(res) = &engine.tool {
        return Some(cursor_for_handle(res.handle, res.group_rotation));
    }
    if engine.space_pan_active || engine.tool_mode == ToolMode::Hand {
        return Some("grab");
    }
    if engine.tool_mode == ToolMode::Text {
        return Some("text");
    }
    if matches!(
        engine.tool_mode,
        ToolMode::Card | ToolMode::Lasso | ToolMode::Section | ToolMode::Connector
    ) {
        return Some("crosshair");
    }
    if matches!(
        engine.tool,
        ToolState::Dragging(_) | ToolState::DraggingConnectorEnd(_)
    ) {
        return Some("move");
    }
    None
}

fn resolve_select_hover_cursor(
    engine: &CanvasEngine,
    pos: Vec2,
    selection_world: Option<(Rect, f64)>,
    rotate_handle: Option<Vec2>,
    connector_handles: Option<ConnectorHandlesView>,
) -> &'static str {
    if let Some(ch) = connector_handles {
        let r2 = CONNECTOR_HANDLE_HIT_PX * CONNECTOR_HANDLE_HIT_PX;
        if (pos - ch.start).length_sq() <= r2 || (pos - ch.end).length_sq() <= r2 {
            return "grab";
        }
    }
    if rotate_handle.is_some_and(|rh| (pos - rh).length_sq() <= ROTATE_HIT_PX * ROTATE_HIT_PX) {
        return "grab";
    }
    if let Some((box_world, rot)) = selection_world {
        if let Some(kind) =
            hit_resize_handle(engine.camera, (box_world, rot), pos, engine.input_modality)
        {
            return cursor_for_handle(kind, rot);
        }
        if can_rotate_selection(engine)
            && let Some(corner) = hit_corner_rotate(engine.camera, box_world, rot, pos)
        {
            return rotate_cursor_for_angle(rotate_corner_base_rad(corner) + rot);
        }
    }
    "default"
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RotateCorner {
    Nw,
    Ne,
    Se,
    Sw,
}

const ROTATE_CURSORS: [&str; 24] = [
    "rotate-0",
    "rotate-15",
    "rotate-30",
    "rotate-45",
    "rotate-60",
    "rotate-75",
    "rotate-90",
    "rotate-105",
    "rotate-120",
    "rotate-135",
    "rotate-150",
    "rotate-165",
    "rotate-180",
    "rotate-195",
    "rotate-210",
    "rotate-225",
    "rotate-240",
    "rotate-255",
    "rotate-270",
    "rotate-285",
    "rotate-300",
    "rotate-315",
    "rotate-330",
    "rotate-345",
];

const fn rotate_corner_base_rad(corner: RotateCorner) -> f64 {
    use core::f64::consts::{FRAC_PI_2, PI};
    match corner {
        RotateCorner::Nw => 0.0,
        RotateCorner::Ne => FRAC_PI_2,
        RotateCorner::Se => PI,
        RotateCorner::Sw => 3.0 * FRAC_PI_2,
    }
}

fn rotate_cursor_for_angle(angle_rad: f64) -> &'static str {
    let rad = if angle_rad.is_finite() {
        angle_rad
    } else {
        0.0
    };
    let deg = rad.to_degrees().rem_euclid(360.0);
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let idx = ((deg / 15.0).round() as usize) % ROTATE_CURSORS.len();
    ROTATE_CURSORS.get(idx).copied().unwrap_or("rotate-0")
}

fn cursor_for_handle(h: ResizeHandle, rotation_rad: f64) -> &'static str {
    use core::f64::consts::{FRAC_PI_2, FRAC_PI_4, FRAC_PI_8, PI};
    let base = match h {
        ResizeHandle::E | ResizeHandle::W => 0.0,
        ResizeHandle::Nw | ResizeHandle::Se => FRAC_PI_4,
        ResizeHandle::N | ResizeHandle::S => FRAC_PI_2,
        ResizeHandle::Ne | ResizeHandle::Sw => 3.0 * FRAC_PI_4,
    };
    let rot = if rotation_rad.is_finite() {
        rotation_rad
    } else {
        0.0
    };
    let norm = (base + rot).rem_euclid(PI);
    if !(FRAC_PI_8..7.0 * FRAC_PI_8).contains(&norm) {
        "ew-resize"
    } else if norm < 3.0 * FRAC_PI_8 {
        "nwse-resize"
    } else if norm < 5.0 * FRAC_PI_8 {
        "ns-resize"
    } else {
        "nesw-resize"
    }
}

/// Project contextual actions from `ActionRegistry` for the current selection (or empty canvas).
#[must_use]
pub fn selection_context_actions(engine: &CanvasEngine, is_apple: bool) -> Vec<ContextAction> {
    let mut out = Vec::new();
    let specs: &[(ActionId, bool)] = if engine.selection.is_empty() {
        &[
            (ActionId::ToolCard, false),
            (ActionId::ToolSection, false),
            (ActionId::SelectAll, false),
            (ActionId::Undo, false),
            (ActionId::Redo, false),
            (ActionId::ZoomReset, false),
        ]
    } else {
        &[
            (ActionId::EditSelectedCard, false),
            (ActionId::GroupSelection, false),
            (ActionId::UngroupSelection, false),
            (ActionId::CycleConnectorCaps, false),
            (ActionId::DuplicateSelection, false),
            (ActionId::BringForward, false),
            (ActionId::SendBackward, false),
            (ActionId::DeleteSelection, true),
        ]
    };
    for &(id, destructive) in specs {
        if let Some(action) = context_action_for(engine, id, is_apple, destructive) {
            out.push(action);
        }
    }
    out
}

/// Prepare selection & return the canonical Rust context menu at `screen` (Web right-click & iPad long-press).
pub fn prepare_context_menu_at(
    engine: &mut CanvasEngine,
    screen: Vec2,
    is_apple: bool,
) -> Vec<ContextAction> {
    if screen.is_finite() {
        if matches!(engine.tool, ToolState::EditingText { .. }) {
            engine.end_editing();
        }
        let world = engine.camera.screen_to_world(screen);
        let in_selection_box = selection_world_box(engine).is_some_and(|(b, rot)| {
            let local = world_to_node_local(world, b, rot);
            local.x >= 0.0 && local.x <= b.width && local.y >= 0.0 && local.y <= b.height
        });
        if let Some(hit_id) = hit_test_node(
            &engine.sync.view_doc,
            &engine.sync.text,
            world,
            engine.camera.zoom,
            engine.entered_group.as_ref(),
        ) {
            if !engine.selection.contains(&hit_id) {
                engine.selection.clear();
                engine.selection.insert(hit_id);
            }
        } else if !in_selection_box {
            engine.selection.clear();
        }
    }
    selection_context_actions(engine, is_apple)
}

fn selection_world_box(engine: &CanvasEngine) -> Option<(Rect, f64)> {
    if engine.selection.is_empty() || matches!(engine.tool, ToolState::EditingText { .. }) {
        return None;
    }
    let scene = engine.effective_scene();
    if engine.selection.len() == 1
        && let Some(id) = engine.selection.iter().next()
        && let Some(node) = engine.sync.view_doc.nodes.get(id)
    {
        return Some((
            scene.effective_node_bounds(&engine.sync.text, node),
            scene.node_rotation(node),
        ));
    }
    let nodes: Vec<&Node> = engine
        .selection
        .iter()
        .filter_map(|id| engine.sync.view_doc.nodes.get(id))
        .collect();
    scene
        .union_node_aabbs(nodes.into_iter(), &engine.sync.text)
        .map(|r| (r, 0.0))
}

fn compute_screen_handles(cam: Camera, b: Rect, rot: f64) -> Vec<ScreenHandle> {
    // Figma-style selection chrome: project only the 4 corner knobs; all 4 side edges remain
    // invisibly draggable along their full border segments via `hit_resize_handle`.
    let specs = [
        (ResizeHandle::Nw, Vec2::new(0.0, 0.0)),
        (ResizeHandle::Ne, Vec2::new(b.width, 0.0)),
        (ResizeHandle::Se, Vec2::new(b.width, b.height)),
        (ResizeHandle::Sw, Vec2::new(0.0, b.height)),
    ];
    specs
        .into_iter()
        .map(|(kind, local)| {
            let s = cam.world_to_screen(node_local_to_world(local, b, rot));
            ScreenHandle {
                kind,
                x: s.x,
                y: s.y,
            }
        })
        .collect()
}

fn compute_rotate_handle(cam: Camera, b: Rect, rot: f64) -> Vec2 {
    let bottom_mid = node_local_to_world(Vec2::new(b.width * 0.5, b.height), b, rot);
    let down_world = rotate_vec(Vec2::new(0.0, 1.0), rot);
    let offset_world = ROTATE_OFFSET_PX / Camera::clamped_zoom(cam.zoom);
    cam.world_to_screen(bottom_mid + down_world.scale(offset_world))
}

const fn corner_hit_radius(modality: InputModality) -> f64 {
    match modality {
        InputModality::Fine => CORNER_HIT_FINE_PX,
        InputModality::Coarse => CORNER_HIT_COARSE_PX,
    }
}

fn hit_resize_handle(
    cam: Camera,
    box_pose: (Rect, f64),
    screen: Vec2,
    modality: InputModality,
) -> Option<ResizeHandle> {
    let (b, rot) = box_pose;
    let z = Camera::clamped_zoom(cam.zoom);
    let w = b.width * z;
    let h = b.height * z;
    let local = world_to_node_local(cam.screen_to_world(screen), b, rot).scale(z);
    hit_corner_handle_local(local, w, h, corner_hit_radius(modality))
        .or_else(|| hit_edge_handle_local(local, w, h))
}

fn hit_corner_handle_local(local: Vec2, w: f64, h: f64, radius: f64) -> Option<ResizeHandle> {
    let r2 = radius * radius;
    let inner_x = CORNER_INNER_HIT_PX.min(w * 0.25);
    let inner_y = CORNER_INNER_HIT_PX.min(h * 0.25);
    let corners = [
        (ResizeHandle::Nw, 0.0, 0.0, 1.0, 1.0),
        (ResizeHandle::Ne, w, 0.0, -1.0, 1.0),
        (ResizeHandle::Se, w, h, -1.0, -1.0),
        (ResizeHandle::Sw, 0.0, h, 1.0, -1.0),
    ];
    let mut best: Option<(f64, ResizeHandle)> = None;
    for (kind, cx, cy, sx, sy) in corners {
        let dx = local.x - cx;
        let dy = local.y - cy;
        let d2 = dx * dx + dy * dy;
        if d2 <= r2
            && dx * sx <= inner_x
            && dy * sy <= inner_y
            && best.is_none_or(|(bd2, _)| d2 < bd2)
        {
            best = Some((d2, kind));
        }
    }
    best.map(|(_, kind)| kind)
}

fn hit_corner_rotate(cam: Camera, b: Rect, rot: f64, screen: Vec2) -> Option<RotateCorner> {
    let z = Camera::clamped_zoom(cam.zoom);
    let w = b.width * z;
    let h = b.height * z;
    let local = world_to_node_local(cam.screen_to_world(screen), b, rot).scale(z);
    hit_corner_rotate_local(local, w, h)
}

fn hit_corner_rotate_local(local: Vec2, w: f64, h: f64) -> Option<RotateCorner> {
    let overlap_x = CORNER_ROTATE_OVERLAP_PX.min(w * 0.25);
    let overlap_y = CORNER_ROTATE_OVERLAP_PX.min(h * 0.25);
    let corners = [
        (RotateCorner::Nw, 0.0, 0.0, -1.0, -1.0),
        (RotateCorner::Ne, w, 0.0, 1.0, -1.0),
        (RotateCorner::Se, w, h, 1.0, 1.0),
        (RotateCorner::Sw, 0.0, h, -1.0, 1.0),
    ];
    let mut best: Option<(f64, RotateCorner)> = None;
    for (corner, cx, cy, out_x, out_y) in corners {
        let ox = (local.x - cx) * out_x;
        let oy = (local.y - cy) * out_y;
        let in_outer_box = (ox > 0.0 || oy > 0.0)
            && ox >= -overlap_x
            && ox <= CORNER_ROTATE_OUTER_PX
            && oy >= -overlap_y
            && oy <= CORNER_ROTATE_OUTER_PX;
        if in_outer_box {
            let d2 = ox * ox + oy * oy;
            if best.is_none_or(|(bd2, _)| d2 < bd2) {
                best = Some((d2, corner));
            }
        }
    }
    best.map(|(_, corner)| corner)
}

fn hit_edge_handle_local(local: Vec2, w: f64, h: f64) -> Option<ResizeHandle> {
    let inner_x = EDGE_INNER_HIT_PX.min(w * 0.25);
    let inner_y = EDGE_INNER_HIT_PX.min(h * 0.25);
    let mut best: Option<(f64, ResizeHandle)> = None;
    let mut consider = |dist: f64, kind: ResizeHandle| {
        if best.is_none_or(|(bd, _)| dist < bd) {
            best = Some((dist, kind));
        }
    };
    if local.y >= 0.0 && local.y <= h {
        if local.x >= -EDGE_OUTER_HIT_PX && local.x <= inner_x {
            consider(local.x.abs(), ResizeHandle::W);
        }
        if local.x >= w - inner_x && local.x <= w + EDGE_OUTER_HIT_PX {
            consider((local.x - w).abs(), ResizeHandle::E);
        }
    }
    if local.x >= 0.0 && local.x <= w {
        if local.y >= -EDGE_OUTER_HIT_PX && local.y <= inner_y {
            consider(local.y.abs(), ResizeHandle::N);
        }
        if local.y >= h - inner_y && local.y <= h + EDGE_OUTER_HIT_PX {
            consider((local.y - h).abs(), ResizeHandle::S);
        }
    }
    best.map(|(_, kind)| kind)
}

fn hit_rotate_handle(cam: Camera, b: Rect, rot: f64, screen: Vec2) -> bool {
    let rh = compute_rotate_handle(cam, b, rot);
    (screen - rh).length_sq() <= ROTATE_HIT_PX * ROTATE_HIT_PX
}

fn world_rect_to_screen(cam: Camera, r: Rect) -> Rect {
    let tl = cam.world_to_screen(Vec2::new(r.x, r.y));
    let z = Camera::clamped_zoom(cam.zoom);
    Rect::new(tl.x, tl.y, r.width * z, r.height * z)
}

fn rect_from_points(a: Vec2, b: Vec2) -> Rect {
    Rect::new(
        a.x.min(b.x),
        a.y.min(b.y),
        (b.x - a.x).abs(),
        (b.y - a.y).abs(),
    )
}

/// Delete all selected nodes atomically and clear selection.
pub fn delete_selection(engine: &mut CanvasEngine) {
    let ids: Vec<NodeId> = engine
        .selection
        .iter()
        .filter(|id| engine.sync.view_doc.nodes.contains_key(*id))
        .cloned()
        .collect();
    if ids.is_empty() {
        return;
    }
    let _ = engine.dispatch(&Command::DeleteNodes {
        ids,
        agent_turn: None,
    });
    engine.selection.clear();
    engine.entered_group = None;
}

/// Duplicate all selected nodes (including Group/Section descendants and Connector remapping) with a `(24, 24)` offset.
pub fn duplicate_selection(engine: &mut CanvasEngine) {
    let orig_map = collect_selected_originals(engine, true);
    if orig_map.is_empty() {
        return;
    }
    let mut id_remap: BTreeMap<NodeId, NodeId> = BTreeMap::new();
    for (old_id, orig) in &orig_map {
        let prefix = match orig.kind {
            NodeKind::Ink(_) => "ink",
            NodeKind::Card { .. } => "card",
            NodeKind::Group => "group",
            NodeKind::Section { .. } => "section",
            NodeKind::Connector { .. } => "conn",
            NodeKind::Media { .. } => "media",
            NodeKind::Widget { .. } => "widget",
        };
        id_remap.insert(old_id.clone(), engine.alloc_node_id(prefix));
    }

    let delta = Vec2::new(24.0, 24.0);
    let mut new_nodes = Vec::with_capacity(orig_map.len());
    let mut text_copies: Vec<(String, String)> = Vec::new();
    for (old_id, orig) in &orig_map {
        let Some(new_id) = id_remap.get(old_id).cloned() else {
            continue;
        };
        let mut copy = orig.clone();
        copy.id = new_id.clone();
        copy.z_order = format!("a{:06}", engine.next_id_seq);
        engine.next_id_seq = engine.next_id_seq.saturating_add(1);
        copy.parent = orig
            .parent
            .as_ref()
            .and_then(|p| id_remap.get(p).cloned().or_else(|| Some(p.clone())));
        translate_node(&mut copy, delta);
        match &mut copy.kind {
            NodeKind::Card { text_key, .. } => {
                let text = engine.sync.text.get_text(text_key);
                text_key.clone_from(&new_id.0);
                text_copies.push((new_id.0.clone(), text));
            }
            NodeKind::Connector { start, end, .. } => {
                remap_endpoint(start, &id_remap);
                remap_endpoint(end, &id_remap);
            }
            _ => {}
        }
        new_nodes.push(copy);
    }

    let new_selection: BTreeSet<NodeId> = engine
        .selection
        .iter()
        .filter_map(|id| id_remap.get(id).cloned())
        .collect();

    if engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert: new_nodes,
            agent_turn: None,
        })
        .is_ok()
    {
        for (key, text) in text_copies {
            if !text.is_empty() {
                let _ = engine.sync.apply_local_text_splice(
                    &key,
                    &canvas_sync::Utf16Splice {
                        utf16_start: 0,
                        utf16_delete_len: 0,
                        insert_text: text,
                    },
                );
            }
        }
        engine.selection = new_selection;
    }
}

fn remap_endpoint(ep: &mut ConnectorEndpoint, remap: &BTreeMap<NodeId, NodeId>) {
    if let ConnectorEndpoint::Bound { node_id, .. } = ep
        && let Some(cloned_target) = remap.get(node_id)
    {
        *node_id = cloned_target.clone();
    }
}

/// Nudge selected nodes by `(dx, dy)` in world pixels.
pub fn nudge_selection(engine: &mut CanvasEngine, dx: f64, dy: f64) {
    let ids: Vec<NodeId> = engine
        .selection
        .iter()
        .filter(|id| engine.sync.view_doc.nodes.contains_key(*id))
        .cloned()
        .collect();
    if ids.is_empty() {
        return;
    }
    let _ = engine.dispatch(&Command::TranslateNodes {
        ids,
        delta: Vec2::new(dx, dy),
        agent_turn: None,
    });
}

/// Move selected nodes to the front (`forward = true`) or back (`forward = false`) of `z_order`.
pub fn reorder_selection(engine: &mut CanvasEngine, forward: bool) {
    let mut updated = Vec::new();
    let (min_z, max_z) = engine.sync.view_doc.nodes.values().fold(
        (None::<String>, None::<String>),
        |(lo, hi), n| {
            let next_lo = match lo {
                Some(cur) if cur <= n.z_order => Some(cur),
                _ => Some(n.z_order.clone()),
            };
            let next_hi = match hi {
                Some(cur) if cur >= n.z_order => Some(cur),
                _ => Some(n.z_order.clone()),
            };
            (next_lo, next_hi)
        },
    );
    for id in &engine.selection {
        let Some(existing) = engine.sync.view_doc.nodes.get(id) else {
            continue;
        };
        let mut next = existing.clone();
        next.z_order = if forward {
            let seq = engine.next_id_seq;
            engine.next_id_seq = engine.next_id_seq.saturating_add(1);
            format!("{}z{:06}", max_z.as_deref().unwrap_or("a"), seq)
        } else {
            format!("0{}", min_z.as_deref().unwrap_or("a"))
        };
        updated.push(next);
    }
    if !updated.is_empty() {
        let _ = engine.dispatch(&Command::UpdateNodes {
            nodes: updated,
            agent_turn: None,
        });
    }
}
