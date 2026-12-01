use crate::CanvasEngine;
use crate::actions::{ActionId, context_action_for};
use crate::clipboard::{
    apply_text_copies, detach_external_connector_endpoints, prefix_for_kind, record_smart_step,
    remap_endpoint, set_smart_duplicate,
};
use crate::connector::{
    nearest_anchor_at, polyline_bounds, resolve_endpoint, route_between, route_connector,
    route_connector_in_scene,
};
pub(crate) use crate::geometry::{
    LayoutHook, descendants_of, direct_group_parent, effective_node_bounds_with_layout,
    effective_node_rotation, hit_test_context_menu_node_with_layout,
    hit_test_deep_node_with_layout, hit_test_node_with_layout, is_descendant_or_self,
    layout_card_cached, node_local_to_world, node_world_aabb_with_layout,
    polygon_intersects_node_with_layout, rect_center, rotate_node_around_with_layout, rotate_vec,
    scale_ink_in_bounds, section_header_rect, selectable_unit_for, translate_node,
    union_node_aabbs_with_layout, world_to_node_local,
};
use crate::hierarchy::{
    apply_section_drop_reparenting, can_group_selection, can_ungroup_selection,
    finish_create_section,
};
use crate::keymap::{MOD_ALT, MOD_PRIMARY, MOD_SHIFT};
use crate::scene::EffectiveScene;
use crate::selection_style::{
    ConnectorStyleView, InkStyleView, PropertyState, SectionStyleView, TextStyleView,
    selected_aspect_lock, selected_connector_style, selected_ink_style, selected_media_lock,
    selected_section_style, selected_text_style,
};
use crate::state::{
    AltDragClones, CreatingConnectorState, DraggingConnectorEndState, DraggingState, InputModality,
    ResizeHandle, ResizingState, RotateCorner, RotatingState, SelectionHandleHit, SnapGuide,
    ToolMode, ToolState,
};
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{
    CardChrome, CardStyle, Command, ConnectorCap, ConnectorEndpoint, Node, NodeId, NodeKind,
    NodeTransform, TextSizing,
};
use canvas_sync::{BoardDoc, TextCrdt};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

pub use crate::clipboard::duplicate_selection;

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
    pub active_media_lock: Option<PropertyState<bool>>,
    pub active_aspect_lock: Option<PropertyState<bool>>,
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
        if !crate::is_bounded_world(world) {
            engine.hovered_node = None;
            return;
        }
        let deep = (mods & MOD_PRIMARY) != 0;
        let hook = Some(engine.layout_hook());
        engine.hovered_node = if deep {
            hit_test_deep_node_with_layout(
                &engine.sync.view_doc,
                &engine.sync.text,
                world,
                engine.camera.zoom,
                hook,
            )
        } else {
            hit_test_node_with_layout(
                &engine.sync.view_doc,
                &engine.sync.text,
                world,
                (engine.camera.zoom, engine.entered_group.as_ref()),
                hook,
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

/// Hit-test active selection transform handles at `screen` (connector endpoints, touch rotate button,
/// rotated corner/edge resize handles, and outer-corner rotate zones).
#[must_use]
pub fn hit_test_selection_handle(
    engine: &CanvasEngine,
    screen: Vec2,
) -> Option<SelectionHandleHit> {
    if !screen.is_finite() {
        return None;
    }
    if let Some((_, handles)) = single_selected_connector_handles(engine) {
        let r2 = CONNECTOR_HANDLE_HIT_PX * CONNECTOR_HANDLE_HIT_PX;
        if (screen - handles.start).length_sq() <= r2 {
            return Some(SelectionHandleHit::ConnectorStart);
        }
        if (screen - handles.end).length_sq() <= r2 {
            return Some(SelectionHandleHit::ConnectorEnd);
        }
    }
    let (box_world, rot) = selection_world_box(engine)?;
    if is_single_connector_selected(engine) {
        return None;
    }
    if show_touch_rotate_handle(engine) && hit_rotate_handle(engine.camera, box_world, rot, screen)
    {
        return Some(SelectionHandleHit::RotateHandle);
    }
    if let Some(handle) = hit_resize_handle(
        engine.camera,
        (box_world, rot),
        screen,
        engine.input_modality,
    ) {
        return Some(SelectionHandleHit::Resize { handle });
    }
    if can_rotate_selection(engine)
        && let Some(corner) = hit_corner_rotate(engine.camera, box_world, rot, screen)
    {
        return Some(SelectionHandleHit::CornerRotate { corner });
    }
    None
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

    // 1. Check active selection/connector handles unless deep-selecting (`⌘`/`Ctrl`) through a group.
    if !deep && try_begin_handle_gesture(engine, screen, world) {
        return;
    }

    // 2. Hit-test top-most target: `deep` selects the deepest leaf directly; regular click
    //    resolves via `entered_group` while keeping already-selected deep leaves draggable.
    if let Some(leaf_id) = hit_test_deep_node_with_layout(
        &engine.sync.view_doc,
        &engine.sync.text,
        world,
        engine.camera.zoom,
        Some(engine.layout_hook()),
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

fn marquee_hits_node(
    doc: &BoardDoc,
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    node: &Node,
    start: Vec2,
    rect: Rect,
) -> bool {
    let (text, layout) = text_and_layout;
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
        _ => node_world_aabb_with_layout(doc, node, text, layout).intersects(rect),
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
    let hook = Some(engine.layout_hook());
    let mut next_sel = if add { init.clone() } else { BTreeSet::new() };
    for node in engine.sync.view_doc.nodes.values() {
        if !node.is_locked()
            && marquee_hits_node(
                &engine.sync.view_doc,
                (&engine.sync.text, hook),
                node,
                start,
                rect,
            )
        {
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
        let hook = Some(engine.layout_hook());
        for node in engine.sync.view_doc.nodes.values() {
            if !node.is_locked()
                && polygon_intersects_node_with_layout(
                    &engine.sync.view_doc,
                    &engine.sync.text,
                    node,
                    &poly,
                    hook,
                )
            {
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

fn resize_default_aspect_lock(originals: &BTreeMap<NodeId, Node>) -> bool {
    let mut saw_resizable = false;
    for node in originals.values() {
        if !node.supports_aspect_lock() {
            continue;
        }
        saw_resizable = true;
        if !node.is_aspect_locked() {
            return false;
        }
    }
    saw_resizable
}

fn pointer_move_resize(engine: &mut CanvasEngine, world: Vec2, shift: bool, alt: bool) {
    let (state, aspect_lock) = {
        let ToolState::Resizing(res) = &mut engine.tool else {
            return;
        };
        let aspect_lock = resize_default_aspect_lock(&res.originals) || shift;
        res.last_preview = Some((world, aspect_lock, alt));
        (res.clone(), aspect_lock)
    };
    let font_gen = engine.fonts.generation();
    apply_resize_preview(
        &mut engine.sync.view_doc,
        (&engine.sync.text, Some((&engine.layout_runtime, font_gen))),
        &state,
        world,
        ResizeFlags {
            aspect_lock,
            from_center: alt,
        },
    );
}

fn pointer_move_rotate(engine: &mut CanvasEngine, rot: &RotatingState, world: Vec2, shift: bool) {
    let angle = (world.y - rot.pivot_world.y).atan2(world.x - rot.pivot_world.x);
    let mut delta = angle - rot.start_angle;
    if shift {
        let step = core::f64::consts::FRAC_PI_6 * 0.5;
        delta = (delta / step).round() * step;
    }
    let font_gen = engine.fonts.generation();
    apply_rotate_preview(
        &mut engine.sync.view_doc,
        (&engine.sync.text, Some((&engine.layout_runtime, font_gen))),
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
            *start = next_ep.clone();
        } else {
            *end = next_ep.clone();
        }
    }
    if let ToolState::DraggingConnectorEnd(st) = &mut engine.tool {
        st.hover_target = snapped;
        st.current_endpoint = Some(next_ep);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AxisLock {
    Horizontal,
    Vertical,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct ResizeFlags {
    pub(crate) aspect_lock: bool,
    pub(crate) from_center: bool,
}

#[derive(Debug, Clone, Copy)]
struct ResizeOpts {
    handle: ResizeHandle,
    world_pt: Vec2,
    flags: ResizeFlags,
    min_size: f64,
}

fn spawn_alt_drag_clones(
    engine: &mut CanvasEngine,
    originals: &BTreeMap<NodeId, Node>,
    original_selection: &BTreeSet<NodeId>,
) -> AltDragClones {
    let covered_ids: BTreeSet<NodeId> = originals.keys().cloned().collect();
    let mut id_remap: BTreeMap<NodeId, NodeId> = BTreeMap::new();
    for (old_id, orig) in originals {
        id_remap.insert(
            old_id.clone(),
            engine.alloc_node_id(prefix_for_kind(&orig.kind)),
        );
    }
    let mut clones = BTreeMap::new();
    let mut text_copies = Vec::new();
    for (old_id, orig) in originals {
        let Some(new_id) = id_remap.get(old_id).cloned() else {
            continue;
        };
        let mut copy = orig.clone();
        copy.id = new_id.clone();
        copy.z_order = engine.alloc_foreground_z_order();
        copy.parent = orig
            .parent
            .as_ref()
            .and_then(|p| id_remap.get(p).cloned().or_else(|| Some(p.clone())));
        detach_external_connector_endpoints(
            &engine.sync.view_doc,
            &engine.sync.text,
            &mut copy,
            &covered_ids,
        );
        match &mut copy.kind {
            NodeKind::Card { text_key, .. } => {
                // Keep original text_key during live preview; remap + splice Loro only on commit.
                text_copies.push((new_id.0.clone(), engine.sync.text.get_text(text_key)));
            }
            NodeKind::Connector { start, end, .. } => {
                remap_endpoint(start, &id_remap);
                remap_endpoint(end, &id_remap);
            }
            _ => {}
        }
        engine
            .sync
            .view_doc
            .nodes
            .insert(new_id.clone(), copy.clone());
        clones.insert(new_id, copy);
    }
    let root_ids: BTreeSet<NodeId> = original_selection
        .iter()
        .filter_map(|id| id_remap.get(id).cloned())
        .collect();
    engine.selection.clone_from(&root_ids);
    AltDragClones {
        clones,
        root_ids,
        id_remap,
        text_copies,
    }
}

fn remove_alt_preview_clones(doc: &mut BoardDoc, clones: &BTreeMap<NodeId, Node>) {
    for id in clones.keys() {
        doc.nodes.remove(id);
    }
}

fn pointer_move_drag(engine: &mut CanvasEngine, world: Vec2, mods: u8) {
    let ToolState::Dragging(mut drag) = core::mem::take(&mut engine.tool) else {
        return;
    };
    let shift = (mods & MOD_SHIFT) != 0;
    let primary = (mods & MOD_PRIMARY) != 0;
    let alt = (mods & MOD_ALT) != 0;

    let raw_delta = world - drag.anchor_world;
    let axis_lock = if shift {
        Some(if raw_delta.x.abs() >= raw_delta.y.abs() {
            AxisLock::Horizontal
        } else {
            AxisLock::Vertical
        })
    } else {
        None
    };
    let base_delta = match axis_lock {
        Some(AxisLock::Horizontal) => Vec2::new(raw_delta.x, 0.0),
        Some(AxisLock::Vertical) => Vec2::new(0.0, raw_delta.y),
        None => raw_delta,
    };

    if alt && drag.alt_clones.is_none() {
        restore_originals(&mut engine.sync.view_doc, &drag.originals);
        drag.alt_clones = Some(spawn_alt_drag_clones(
            engine,
            &drag.originals,
            &drag.original_selection,
        ));
    } else if !alt && let Some(ac) = drag.alt_clones.take() {
        remove_alt_preview_clones(&mut engine.sync.view_doc, &ac.clones);
        engine.selection.clone_from(&drag.original_selection);
    }

    let (snapped_delta, guides) = if let Some(ac) = &drag.alt_clones {
        let res = if primary {
            (base_delta, Vec::new())
        } else {
            compute_snap(engine, &ac.clones, base_delta, axis_lock)
        };
        apply_drag_preview(
            &mut engine.sync.view_doc,
            &ac.clones,
            &BTreeMap::new(),
            res.0,
        );
        res
    } else {
        let res = if primary {
            (base_delta, Vec::new())
        } else {
            compute_snap(engine, &drag.originals, base_delta, axis_lock)
        };
        apply_drag_preview(
            &mut engine.sync.view_doc,
            &drag.originals,
            &drag.pre_detached_bases,
            res.0,
        );
        res
    };

    drag.current_delta = snapped_delta;
    drag.snap_guides = guides;
    engine.tool = ToolState::Dragging(drag);
}

fn commit_alt_drag(engine: &mut CanvasEngine, drag: DraggingState, ac: AltDragClones) {
    remove_alt_preview_clones(&mut engine.sync.view_doc, &ac.clones);
    restore_originals(&mut engine.sync.view_doc, &drag.originals);
    if drag.current_delta.length_sq() <= 1e-6 {
        engine.selection = drag.original_selection;
        return;
    }

    let mut insert_nodes: Vec<Node> = ac
        .clones
        .values()
        .map(|orig| {
            let mut node = orig.clone();
            translate_node(&mut node, drag.current_delta);
            if let NodeKind::Card { text_key, .. } = &mut node.kind {
                text_key.clone_from(&node.id.0);
            }
            node
        })
        .collect();
    let _ = apply_section_drop_reparenting(engine, &ac.clones, &ac.root_ids, &mut insert_nodes);

    if engine
        .dispatch(&Command::ReplaceNodes {
            remove: Vec::new(),
            insert: insert_nodes,
            agent_turn: None,
        })
        .is_ok()
    {
        apply_text_copies(engine, ac.text_copies);
        engine.selection.clone_from(&ac.root_ids);
        set_smart_duplicate(engine, ac.root_ids, drag.current_delta, true);
    } else {
        engine.selection = drag.original_selection;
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

fn build_pre_detached_bases(
    engine: &CanvasEngine,
    originals: &BTreeMap<NodeId, Node>,
) -> BTreeMap<NodeId, Node> {
    let covered_ids: BTreeSet<NodeId> = originals.keys().cloned().collect();
    let mut detached = BTreeMap::new();
    for (id, orig) in originals {
        if matches!(orig.kind, NodeKind::Connector { .. }) {
            let mut copy = orig.clone();
            detach_external_connector_endpoints(
                &engine.sync.view_doc,
                &engine.sync.text,
                &mut copy,
                &covered_ids,
            );
            if copy.kind != orig.kind {
                detached.insert(id.clone(), copy);
            }
        }
    }
    detached
}

fn begin_drag(engine: &mut CanvasEngine, anchor_world: Vec2) {
    let originals = collect_selected_originals(engine, true);
    if originals.is_empty() {
        return;
    }
    let pre_detached_bases = build_pre_detached_bases(engine, &originals);
    engine.tool = ToolState::Dragging(DraggingState {
        anchor_world,
        current_delta: Vec2::ZERO,
        originals,
        pre_detached_bases,
        original_selection: engine.selection.clone(),
        alt_clones: None,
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
        last_preview: None,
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
        current_endpoint: None,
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
        if node.is_locked() {
            continue;
        }
        ids.insert(id.clone());
        let expand = matches!(node.kind, NodeKind::Group)
            || (include_section_children && matches!(node.kind, NodeKind::Section { .. }));
        if expand {
            for did in descendants_of(&engine.sync.view_doc, id) {
                if engine
                    .sync
                    .view_doc
                    .nodes
                    .get(&did)
                    .is_some_and(|n| !n.is_locked())
                {
                    ids.insert(did);
                }
            }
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

pub(crate) fn sync_snapshot_links(orig: &mut Node, nodes: &BTreeMap<NodeId, Node>) {
    let cur = nodes.get(&orig.id);
    orig.parent = cur
        .and_then(|node| node.parent.as_ref())
        .filter(|pid| nodes.contains_key(*pid))
        .cloned();
    let cur_endpoints = cur.and_then(|node| match &node.kind {
        NodeKind::Connector { start, end, .. } => Some((start, end)),
        _ => None,
    });
    let fallback_s = Vec2::new(orig.bounds.x, orig.bounds.y);
    let fallback_e = Vec2::new(
        orig.bounds.x + orig.bounds.width,
        orig.bounds.y + orig.bounds.height,
    );
    if let NodeKind::Connector { start, end, .. } = &mut orig.kind {
        sync_snapshot_endpoint(start, cur_endpoints.map(|(s, _)| s), nodes, fallback_s);
        sync_snapshot_endpoint(end, cur_endpoints.map(|(_, e)| e), nodes, fallback_e);
    }
}

fn sync_snapshot_endpoint(
    ep: &mut ConnectorEndpoint,
    cur_ep: Option<&ConnectorEndpoint>,
    nodes: &BTreeMap<NodeId, Node>,
    fallback_pos: Vec2,
) {
    let ConnectorEndpoint::Bound { node_id, .. } = ep else {
        return;
    };
    if nodes.contains_key(node_id) {
        return;
    }
    if let Some(cur) = cur_ep
        && cur
            .bound_node_id()
            .is_none_or(|tid| nodes.contains_key(tid))
    {
        *ep = cur.clone();
    } else {
        *ep = ConnectorEndpoint::Free { pos: fallback_pos };
    }
}

fn restore_originals(doc: &mut BoardDoc, originals: &BTreeMap<NodeId, Node>) {
    let mut restored_nodes = Vec::new();
    for (id, orig) in originals {
        if doc.nodes.contains_key(id) {
            let mut copy = orig.clone();
            sync_snapshot_links(&mut copy, &doc.nodes);
            restored_nodes.push((id.clone(), copy));
        }
    }
    for (id, node) in restored_nodes {
        doc.nodes.insert(id, node);
    }
}

fn apply_resize_card_sizing(
    text_and_layout: (&impl canvas_sync::TextCrdt, Option<LayoutHook<'_>>),
    next: &mut Node,
    width_dragged: bool,
    height_dragged: bool,
) {
    let (text, layout) = text_and_layout;
    let NodeKind::Card {
        text_key, style, ..
    } = &mut next.kind
    else {
        return;
    };
    if width_dragged && style.sizing == TextSizing::AutoWidth {
        style.sizing = TextSizing::AutoHeight;
    }
    if height_dragged && style.chrome == CardChrome::Loose && style.sizing != TextSizing::Fixed {
        let body = text.get_text(text_key);
        let laid = layout_card_cached(&body, next.bounds.width, style, layout);
        if next.bounds.height > laid.size_height + 1.0 {
            style.sizing = TextSizing::Fixed;
        }
    }
}

fn node_bounds_or_rotation_moved(next: &Node, orig: &Node) -> bool {
    (next.bounds.x - orig.bounds.x).abs() > 1e-4
        || (next.bounds.y - orig.bounds.y).abs() > 1e-4
        || (next.bounds.width - orig.bounds.width).abs() > 1e-4
        || (next.bounds.height - orig.bounds.height).abs() > 1e-4
        || (next.rotation_rad - orig.rotation_rad).abs() > 1e-5
}

fn commit_transform_from_originals(
    engine: &mut CanvasEngine,
    originals: &BTreeMap<NodeId, Node>,
    resize_handle: Option<ResizeHandle>,
    check_section_reparent: bool,
) {
    let mut updated_nodes = Vec::new();
    let mut transforms = Vec::new();
    let mut needs_full_update = false;
    let width_dragged = resize_handle.is_some_and(is_width_handle);
    let height_dragged = resize_handle.is_some_and(is_height_handle);
    let hook = Some(engine.layout_hook());

    for (id, orig) in originals {
        let Some(mut next) = engine.sync.view_doc.nodes.get(id).cloned() else {
            continue;
        };
        apply_resize_card_sizing(
            (&engine.sync.text, hook),
            &mut next,
            width_dragged,
            height_dragged,
        );
        let kind_changed = next.kind != orig.kind;
        if !(kind_changed || node_bounds_or_rotation_moved(&next, orig)) {
            continue;
        }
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
            needs_full_update = true;
        }
    }

    let changed = !updated_nodes.is_empty();
    if changed {
        append_ancestor_group_updates(engine, originals, &mut transforms, &mut updated_nodes);
    }

    restore_originals(&mut engine.sync.view_doc, originals);
    if !changed {
        return;
    }

    let drag_delta = check_section_reparent.then(|| {
        updated_nodes.first().and_then(|next| {
            originals
                .get(&next.id)
                .map(|orig| Vec2::new(next.bounds.x - orig.bounds.x, next.bounds.y - orig.bounds.y))
        })
    });
    let cmd = if needs_full_update {
        Command::UpdateNodes {
            nodes: updated_nodes,
            agent_turn: None,
        }
    } else {
        Command::TransformNodes {
            updates: transforms,
            agent_turn: None,
        }
    };
    if engine.dispatch(&cmd).is_ok()
        && let Some(Some(delta)) = drag_delta
    {
        record_smart_step(engine, delta);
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
                let next_bounds = effective_node_bounds_with_layout(
                    &engine.sync.view_doc,
                    &engine.sync.text,
                    parent,
                    Some(engine.layout_hook()),
                );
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
    let z_order = engine.alloc_foreground_z_order();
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
            label: None,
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

fn commit_connector_end(engine: &mut CanvasEngine, mut st: DraggingConnectorEndState) {
    let Some(mut cur) = engine.sync.view_doc.nodes.get(&st.node_id).cloned() else {
        return;
    };
    sync_snapshot_links(&mut st.original, &engine.sync.view_doc.nodes);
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
        && let Some(hit_id) = hit_test_node_with_layout(
            &engine.sync.view_doc,
            &engine.sync.text,
            start_world,
            (engine.camera.zoom, engine.entered_group.as_ref()),
            Some(engine.layout_hook()),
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

pub(crate) fn apply_drag_preview(
    doc: &mut BoardDoc,
    originals: &BTreeMap<NodeId, Node>,
    detached: &BTreeMap<NodeId, Node>,
    delta: Vec2,
) {
    let moved = delta.length_sq() > 1e-6;
    for (id, orig) in originals {
        let mut next = if moved {
            detached.get(id).unwrap_or(orig).clone()
        } else {
            orig.clone()
        };
        if moved {
            translate_node(&mut next, delta);
        }
        doc.nodes.insert(id.clone(), next);
    }
}

pub(crate) fn apply_resize_preview(
    doc: &mut BoardDoc,
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    res: &ResizingState,
    world: Vec2,
    flags: ResizeFlags,
) {
    let width_dragged = is_width_handle(res.handle);
    if res.originals.len() == 1
        && let Some((id, orig)) = res.originals.iter().next()
    {
        apply_single_resize(
            doc,
            text_and_layout,
            (id, orig),
            res,
            (world, flags, width_dragged),
        );
        return;
    }
    apply_multi_resize(doc, text_and_layout, res, (world, flags, width_dragged));
}

fn apply_single_resize(
    doc: &mut BoardDoc,
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    target: (&NodeId, &Node),
    res: &ResizingState,
    drag: (Vec2, ResizeFlags, bool),
) {
    let (text, layout) = text_and_layout;
    let (id, orig) = target;
    let (world, flags, width_dragged) = drag;
    let mut next = orig.clone();
    let opts = ResizeOpts {
        handle: res.handle,
        world_pt: world,
        flags,
        min_size: MIN_NODE_SIZE,
    };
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
                opts,
                (&body, *style, layout),
            );
            if is_height_handle(res.handle)
                && style.chrome == CardChrome::Loose
                && style.sizing != TextSizing::Fixed
            {
                let laid = layout_card_cached(&body, b.width, style, layout);
                if b.height > laid.size_height + 1.0 {
                    style.sizing = TextSizing::Fixed;
                }
            }
            b
        }
        NodeKind::Ink(stroke) => {
            let b = resize_single_rotated(orig.bounds, orig.rotation_rad, opts);
            scale_ink_in_bounds(stroke, orig.bounds, b);
            b
        }
        NodeKind::Section { .. } => resize_single_rotated(
            orig.bounds,
            0.0,
            ResizeOpts {
                min_size: MIN_SECTION_SIZE,
                ..opts
            },
        ),
        NodeKind::Media { .. }
        | NodeKind::Widget { .. }
        | NodeKind::Group
        | NodeKind::Connector { .. } => {
            resize_single_rotated(orig.bounds, effective_node_rotation(orig), opts)
        }
    };
    next.bounds = next_bounds;
    doc.nodes.insert(id.clone(), next);
}

fn apply_multi_resize(
    doc: &mut BoardDoc,
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    res: &ResizingState,
    drag: (Vec2, ResizeFlags, bool),
) {
    let (text, layout) = text_and_layout;
    let (world, flags, width_dragged) = drag;
    let next_group = resize_axis_aligned(res.initial_box, res.handle, world, flags);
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
        let orig_eff = effective_node_bounds_with_layout(&orig_doc, text, orig, layout);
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
                    b = clamp_card_rect_to_layout(b, &body, style, layout);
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

fn clamp_card_rect_to_layout(
    mut rect: Rect,
    text: &str,
    style: &CardStyle,
    layout: Option<LayoutHook<'_>>,
) -> Rect {
    let min_w = card_min_width(*style);
    let cand_w = rect.width.max(min_w);
    let mut laid = layout_card_cached(text, cand_w, style, layout);
    let actual_w = cand_w.max(laid.size_width);
    if actual_w > cand_w + 0.5 {
        laid = layout_card_cached(text, actual_w, style, layout);
    }
    rect.width = actual_w;
    rect.height = match style.chrome {
        CardChrome::Card => rect.height.max(laid.size_height).max(MIN_NODE_SIZE),
        CardChrome::Loose => laid.size_height,
    };
    rect
}

fn apply_aspect_lock(
    orig: Rect,
    handle: ResizeHandle,
    from_center: bool,
    min: (f64, f64),
    bounds: (&mut f64, &mut f64, &mut f64, &mut f64),
) {
    let (l, r, t, b) = bounds;
    if orig.width <= 1e-4 || orig.height <= 1e-4 || !is_corner_handle(handle) {
        return;
    }
    let ratio = orig.width / orig.height;
    let (min_w, min_h) = min;
    let sx = (*r - *l) / orig.width;
    let sy = (*b - *t) / orig.height;
    let scale = if (sx - 1.0).abs() >= (sy - 1.0).abs() {
        sx
    } else {
        sy
    };
    let eff_min_w = min_w.max(min_h * ratio);
    let mut target_w = (orig.width * scale).max(eff_min_w);
    let mut target_h = target_w / ratio;
    if target_h < min_h {
        target_h = min_h;
        target_w = (min_h * ratio).max(min_w);
    }
    if from_center {
        let cx = orig.width * 0.5;
        let cy = orig.height * 0.5;
        *l = cx - target_w * 0.5;
        *r = cx + target_w * 0.5;
        *t = cy - target_h * 0.5;
        *b = cy + target_h * 0.5;
        return;
    }
    match handle {
        ResizeHandle::Nw => {
            *l = *r - target_w;
            *t = *b - target_h;
        }
        ResizeHandle::Ne => {
            *r = *l + target_w;
            *t = *b - target_h;
        }
        ResizeHandle::Sw => {
            *l = *r - target_w;
            *b = *t + target_h;
        }
        ResizeHandle::Se => {
            *r = *l + target_w;
            *b = *t + target_h;
        }
        ResizeHandle::N | ResizeHandle::S | ResizeHandle::E | ResizeHandle::W => {}
    }
}

fn apply_card_aspect_lock(
    orig: Rect,
    opts: ResizeOpts,
    card: (&str, CardStyle, Option<LayoutHook<'_>>),
    bounds: (&mut f64, &mut f64, &mut f64, &mut f64),
    mins: &mut (f64, f64),
) {
    let (l, r, t, b) = bounds;
    let min_w = card_min_width(card.1);
    let prev_w = (*r - *l).max(min_w);
    apply_aspect_lock(
        orig,
        opts.handle,
        opts.flags.from_center,
        *mins,
        (l, r, t, b),
    );
    let locked_w = *r - *l;
    if (locked_w - prev_w).abs() > 0.5 {
        let laid = layout_card_cached(card.0, locked_w, &card.1, card.2);
        mins.0 = laid.size_width.max(min_w);
        mins.1 = match card.1.chrome {
            CardChrome::Card => laid.size_height.max(MIN_NODE_SIZE),
            CardChrome::Loose => laid.size_height,
        };
        if locked_w < mins.0 || (*b - *t) < mins.1 {
            apply_aspect_lock(
                orig,
                opts.handle,
                opts.flags.from_center,
                *mins,
                (l, r, t, b),
            );
        }
    }
}

fn adjust_horizontal_edges(
    handle: ResizeHandle,
    local_x: f64,
    orig_w: f64,
    min_w: f64,
    from_center: bool,
) -> (f64, f64) {
    let cx = orig_w * 0.5;
    match handle {
        ResizeHandle::Nw | ResizeHandle::Sw | ResizeHandle::W => {
            if from_center {
                let hw = (cx - local_x).max(min_w * 0.5);
                (cx - hw, cx + hw)
            } else {
                (local_x.min(orig_w - min_w), orig_w)
            }
        }
        ResizeHandle::Ne | ResizeHandle::Se | ResizeHandle::E => {
            if from_center {
                let hw = (local_x - cx).max(min_w * 0.5);
                (cx - hw, cx + hw)
            } else {
                (0.0, local_x.max(min_w))
            }
        }
        ResizeHandle::N | ResizeHandle::S => (0.0, orig_w),
    }
}

fn adjust_vertical_edges(
    handle: ResizeHandle,
    local_y: f64,
    orig_h: f64,
    min_h: f64,
    from_center: bool,
) -> (f64, f64) {
    let cy = orig_h * 0.5;
    match handle {
        ResizeHandle::Nw | ResizeHandle::N | ResizeHandle::Ne => {
            if from_center {
                let hh = (cy - local_y).max(min_h * 0.5);
                (cy - hh, cy + hh)
            } else {
                (local_y.min(orig_h - min_h), orig_h)
            }
        }
        ResizeHandle::Sw | ResizeHandle::S | ResizeHandle::Se => {
            if from_center {
                let hh = (local_y - cy).max(min_h * 0.5);
                (cy - hh, cy + hh)
            } else {
                (0.0, local_y.max(min_h))
            }
        }
        ResizeHandle::E | ResizeHandle::W => {
            if orig_h < min_h {
                if from_center {
                    (cy - min_h * 0.5, cy + min_h * 0.5)
                } else {
                    (0.0, min_h)
                }
            } else {
                (0.0, orig_h)
            }
        }
    }
}

fn finalize_rotated_rect(
    orig: Rect,
    rot: f64,
    edges: (f64, f64, f64, f64),
    min: (f64, f64),
) -> Rect {
    let (l, t, r, b) = edges;
    let next_w = (r - l).max(min.0);
    let next_h = (b - t).max(min.1);
    let local_center = Vec2::new((l + r) * 0.5, (t + b) * 0.5);
    let world_center = node_local_to_world(local_center, orig, rot);
    Rect::new(
        world_center.x - next_w * 0.5,
        world_center.y - next_h * 0.5,
        next_w,
        next_h,
    )
}

fn resize_card_single_rotated(
    box_pose: (Rect, f64),
    opts: ResizeOpts,
    card: (&str, CardStyle, Option<LayoutHook<'_>>),
) -> Rect {
    let (orig, rot) = box_pose;
    let (text, style, layout) = card;
    if style.sizing == TextSizing::Fixed {
        return resize_single_rotated(orig, rot, opts);
    }
    let min_w = card_min_width(style);
    let local = world_to_node_local(opts.world_pt, orig, rot);
    let (mut l, mut r) = adjust_horizontal_edges(
        opts.handle,
        local.x,
        orig.width,
        min_w,
        opts.flags.from_center,
    );

    let cand_w = (r - l).max(min_w);
    let mut laid = layout_card_cached(text, cand_w, &style, layout);
    let actual_min_w = laid.size_width.max(min_w);
    if r - l < actual_min_w {
        if opts.flags.from_center {
            let cx = orig.width * 0.5;
            l = cx - actual_min_w * 0.5;
            r = cx + actual_min_w * 0.5;
        } else if matches!(
            opts.handle,
            ResizeHandle::Nw | ResizeHandle::Sw | ResizeHandle::W
        ) {
            l = r - actual_min_w;
        } else {
            r = l + actual_min_w;
        }
        if actual_min_w > cand_w + 0.5 {
            laid = layout_card_cached(text, actual_min_w, &style, layout);
        }
    }

    let actual_min_h = match style.chrome {
        CardChrome::Card => laid.size_height.max(MIN_NODE_SIZE),
        CardChrome::Loose => laid.size_height,
    };
    let mut mins = (actual_min_w, actual_min_h);
    let (mut t, mut b) = if style.chrome == CardChrome::Loose
        && matches!(opts.handle, ResizeHandle::E | ResizeHandle::W)
    {
        if opts.flags.from_center {
            let cy = orig.height * 0.5;
            (cy - actual_min_h * 0.5, cy + actual_min_h * 0.5)
        } else {
            (0.0, actual_min_h)
        }
    } else {
        adjust_vertical_edges(
            opts.handle,
            local.y,
            orig.height,
            mins.1,
            opts.flags.from_center,
        )
    };
    if opts.flags.aspect_lock {
        apply_card_aspect_lock(
            orig,
            opts,
            (text, style, layout),
            (&mut l, &mut r, &mut t, &mut b),
            &mut mins,
        );
    }
    finalize_rotated_rect(orig, rot, (l, t, r, b), mins)
}

fn resize_single_rotated(orig: Rect, rot: f64, opts: ResizeOpts) -> Rect {
    let local = world_to_node_local(opts.world_pt, orig, rot);
    let (mut l, mut r) = adjust_horizontal_edges(
        opts.handle,
        local.x,
        orig.width,
        opts.min_size,
        opts.flags.from_center,
    );
    let (mut t, mut b) = adjust_vertical_edges(
        opts.handle,
        local.y,
        orig.height,
        opts.min_size,
        opts.flags.from_center,
    );
    if opts.flags.aspect_lock {
        apply_aspect_lock(
            orig,
            opts.handle,
            opts.flags.from_center,
            (opts.min_size, opts.min_size),
            (&mut l, &mut r, &mut t, &mut b),
        );
    }
    finalize_rotated_rect(orig, rot, (l, t, r, b), (opts.min_size, opts.min_size))
}

fn resize_axis_aligned(
    orig: Rect,
    handle: ResizeHandle,
    world_pt: Vec2,
    flags: ResizeFlags,
) -> Rect {
    resize_single_rotated(
        orig,
        0.0,
        ResizeOpts {
            handle,
            world_pt,
            flags,
            min_size: MIN_NODE_SIZE,
        },
    )
}

const fn is_corner_handle(h: ResizeHandle) -> bool {
    matches!(
        h,
        ResizeHandle::Nw | ResizeHandle::Ne | ResizeHandle::Se | ResizeHandle::Sw
    )
}

pub(crate) fn apply_rotate_preview(
    doc: &mut BoardDoc,
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    originals: &BTreeMap<NodeId, Node>,
    pivot: Vec2,
    delta_rad: f64,
) {
    let orig_doc = doc.clone();
    for (id, orig) in originals {
        let mut next = orig.clone();
        rotate_node_around_with_layout(
            &orig_doc,
            &mut next,
            orig,
            text_and_layout,
            (pivot, delta_rad),
        );
        doc.nodes.insert(id.clone(), next);
    }
}

fn compute_snap(
    engine: &CanvasEngine,
    originals: &BTreeMap<NodeId, Node>,
    raw_delta: Vec2,
    axis_lock: Option<AxisLock>,
) -> (Vec2, Vec<SnapGuide>) {
    let hook = Some(engine.layout_hook());
    let Some(base_aabb) = union_node_aabbs_with_layout(
        &engine.sync.view_doc,
        originals.values(),
        &engine.sync.text,
        hook,
    ) else {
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
        .map(|n| node_world_aabb_with_layout(&engine.sync.view_doc, n, &engine.sync.text, hook))
        .collect();

    let (dx, x_guide) = if axis_lock == Some(AxisLock::Vertical) {
        (0.0, None)
    } else {
        snap_axis_x(moving, &others, threshold)
    };
    let (dy, y_guide) = if axis_lock == Some(AxisLock::Horizontal) {
        (0.0, None)
    } else {
        snap_axis_y(moving, &others, threshold)
    };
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

/// Shared selection chrome projection consumed by both `project_selection_overlay` and `pack_viewport.rs`.
#[derive(Debug, Clone)]
pub(crate) struct FrameSelectionChrome {
    pub selection_world: Option<(Rect, f64)>,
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
}

#[derive(Debug)]
pub(crate) struct SelectionChromeInput<'a, T: TextCrdt> {
    pub scene: &'a EffectiveScene<'a>,
    pub text: &'a T,
    pub tool: &'a ToolState,
    pub tool_mode: ToolMode,
    pub input_modality: InputModality,
    pub camera: Camera,
    pub selection: &'a BTreeSet<NodeId>,
    pub hovered_node: Option<&'a NodeId>,
    pub hover_screen: Option<Vec2>,
}

fn project_hover_box_with<T: TextCrdt>(
    input: &SelectionChromeInput<'_, T>,
    z: f64,
) -> Option<ScreenBox> {
    if matches!(
        input.tool,
        ToolState::EditingText { .. } | ToolState::InteractingWidget { .. }
    ) {
        return None;
    }
    input
        .hovered_node
        .filter(|id| !input.selection.contains(*id))
        .and_then(|id| input.scene.doc.nodes.get(id))
        .filter(|n| !matches!(n.kind, NodeKind::Connector { .. }))
        .map(|node| {
            let eff = input.scene.effective_node_bounds(input.text, node);
            let tl = input.camera.world_to_screen(Vec2::new(eff.x, eff.y));
            ScreenBox {
                x: tl.x,
                y: tl.y,
                width: eff.width * z,
                height: eff.height * z,
                rotation_rad: input.scene.node_rotation(node),
            }
        })
}

fn project_tool_previews(tool: &ToolState, cam: Camera, z: f64) -> ToolOverlayPreviews {
    let marquee = match tool {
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
    let lasso_polygon = match tool {
        ToolState::Lasso { polygon_world, .. } => polygon_world
            .iter()
            .map(|&p| cam.world_to_screen(p))
            .collect(),
        _ => Vec::new(),
    };
    let creating_text = match tool {
        ToolState::CreatingText {
            start_world,
            current_world,
        } => {
            let r = rect_from_points(*start_world, *current_world);
            (r.width * z >= 12.0).then(|| world_rect_to_screen(cam, r))
        }
        _ => None,
    };
    let creating_card = match tool {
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
    let creating_section = match tool {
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

#[must_use]
pub(crate) fn project_frame_selection_chrome<T: TextCrdt>(
    input: &SelectionChromeInput<'_, T>,
) -> FrameSelectionChrome {
    let cam = input.camera;
    let z = Camera::clamped_zoom(cam.zoom);
    let connector_handles = single_selected_connector_handles_with(input).map(|(_, h)| h);
    let selection_world = if connector_handles.is_none() {
        selection_world_box_with(input)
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
        let rh = (input.input_modality == InputModality::Coarse
            && can_rotate_selection_in_doc(input.scene.doc, input.selection))
        .then(|| compute_rotate_handle(cam, box_world, rot));
        (Some(sbox), hs, rh)
    } else {
        (None, Vec::new(), None)
    };

    let previews = project_tool_previews(input.tool, cam, z);
    FrameSelectionChrome {
        selection_world,
        selection_box,
        handles,
        rotate_handle,
        hover_box: project_hover_box_with(input, z),
        marquee: previews.marquee,
        lasso_polygon: previews.lasso_polygon,
        creating_text: previews.creating_text,
        creating_card: previews.creating_card,
        creating_section: previews.creating_section,
        connector_handles,
        connector_snap_point: project_connector_snap_point_with(input),
        snap_guides: project_snap_guides_with(input.tool, cam),
    }
}

/// Project complete selection/hover/marquee/lasso/section/connector/snap overlay state in screen coordinates.
#[must_use]
pub fn project_selection_overlay(engine: &CanvasEngine) -> SelectionOverlayView {
    let selected_ids: Vec<String> = engine.selection.iter().map(|id| id.0.clone()).collect();
    let scene = engine.effective_scene();
    let chrome = project_frame_selection_chrome(&SelectionChromeInput {
        scene: &scene,
        text: &engine.sync.text,
        tool: &engine.tool,
        tool_mode: engine.tool_mode,
        input_modality: engine.input_modality,
        camera: engine.camera,
        selection: &engine.selection,
        hovered_node: engine.hovered_node.as_ref(),
        hover_screen: engine.hover_screen,
    });
    let hover_cursor = resolve_hover_cursor(engine, chrome.selection_world);

    SelectionOverlayView {
        selected_ids,
        selection_box: chrome.selection_box,
        handles: chrome.handles,
        rotate_handle: chrome.rotate_handle,
        hover_box: chrome.hover_box,
        marquee: chrome.marquee,
        lasso_polygon: chrome.lasso_polygon,
        creating_text: chrome.creating_text,
        creating_card: chrome.creating_card,
        creating_section: chrome.creating_section,
        connector_handles: chrome.connector_handles,
        connector_snap_point: chrome.connector_snap_point,
        snap_guides: chrome.snap_guides,
        active_text_style: selected_text_style(engine),
        active_ink_style: selected_ink_style(engine),
        active_section_style: selected_section_style(engine),
        active_connector_style: selected_connector_style(engine),
        active_media_lock: selected_media_lock(engine),
        active_aspect_lock: selected_aspect_lock(engine),
        can_group: can_group_selection(engine),
        can_ungroup: can_ungroup_selection(engine),
        context_actions: selection_context_actions(engine, false),
        hover_cursor,
    }
}

fn project_connector_snap_point_with<T: TextCrdt>(
    input: &SelectionChromeInput<'_, T>,
) -> Option<Vec2> {
    let cam = input.camera;
    match input.tool {
        ToolState::CreatingConnector(cc) => cc
            .hover_target
            .as_ref()
            .map(|(_, wp)| cam.world_to_screen(*wp)),
        ToolState::DraggingConnectorEnd(st) => st
            .hover_target
            .as_ref()
            .map(|(_, wp)| cam.world_to_screen(*wp)),
        ToolState::Idle if input.tool_mode == ToolMode::Connector => {
            let screen = input.hover_screen?;
            let world = cam.screen_to_world(screen);
            if !crate::is_bounded_world(world) {
                return None;
            }
            let empty = BTreeSet::new();
            nearest_anchor_at(input.scene.doc, input.text, world, cam.zoom, &empty)
                .map(|(_, wp)| cam.world_to_screen(wp))
        }
        _ => None,
    }
}

fn single_selected_connector_handles_with<T: TextCrdt>(
    input: &SelectionChromeInput<'_, T>,
) -> Option<(NodeId, ConnectorHandlesView)> {
    if input.selection.len() != 1
        || matches!(
            input.tool,
            ToolState::EditingText { .. } | ToolState::InteractingWidget { .. }
        )
    {
        return None;
    }
    let id = input.selection.iter().next()?;
    let node = input.scene.doc.nodes.get(id)?;
    let (start, end) = input.scene.connector_endpoints(node)?;
    let route = route_connector_in_scene(input.scene, input.text, node)?;
    Some((
        id.clone(),
        ConnectorHandlesView {
            start: input.camera.world_to_screen(route.start_pos),
            end: input.camera.world_to_screen(route.end_pos),
            start_bound: start.bound_node_id().is_some(),
            end_bound: end.bound_node_id().is_some(),
        },
    ))
}

fn single_selected_connector_handles(
    engine: &CanvasEngine,
) -> Option<(NodeId, ConnectorHandlesView)> {
    let scene = engine.effective_scene();
    single_selected_connector_handles_with(&SelectionChromeInput {
        scene: &scene,
        text: &engine.sync.text,
        tool: &engine.tool,
        tool_mode: engine.tool_mode,
        input_modality: engine.input_modality,
        camera: engine.camera,
        selection: &engine.selection,
        hovered_node: engine.hovered_node.as_ref(),
        hover_screen: engine.hover_screen,
    })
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

fn can_rotate_selection_in_doc(doc: &BoardDoc, selection: &BTreeSet<NodeId>) -> bool {
    !(selection.len() == 1
        && selection.iter().next().is_some_and(|id| {
            doc.nodes
                .get(id)
                .is_some_and(|n| matches!(n.kind, NodeKind::Section { .. }))
        }))
}

fn can_rotate_selection(engine: &CanvasEngine) -> bool {
    can_rotate_selection_in_doc(&engine.sync.view_doc, &engine.selection)
}

fn show_touch_rotate_handle(engine: &CanvasEngine) -> bool {
    engine.input_modality == InputModality::Coarse && can_rotate_selection(engine)
}

fn project_snap_guides_with(tool: &ToolState, cam: Camera) -> Vec<ScreenSnapGuide> {
    let ToolState::Dragging(drag) = tool else {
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
) -> &'static str {
    if let Some(active) = active_tool_cursor(engine) {
        return active;
    }
    if let Some(pos) = engine.hover_screen
        && engine.tool_mode == ToolMode::Select
        && (engine.hover_mods & MOD_PRIMARY) == 0
    {
        return resolve_select_hover_cursor(engine, pos, selection_world);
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
) -> &'static str {
    let rot = selection_world.map_or(0.0, |(_, r)| r);
    match hit_test_selection_handle(engine, pos) {
        Some(
            SelectionHandleHit::ConnectorStart
            | SelectionHandleHit::ConnectorEnd
            | SelectionHandleHit::RotateHandle,
        ) => "grab",
        Some(SelectionHandleHit::Resize { handle }) => cursor_for_handle(handle, rot),
        Some(SelectionHandleHit::CornerRotate { corner }) => {
            rotate_cursor_for_angle(rotate_corner_base_rad(corner) + rot)
        }
        None => "default",
    }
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
    if !angle_rad.is_finite() {
        return "rotate-0";
    }
    let deg = angle_rad.to_degrees().rem_euclid(360.0);
    #[expect(clippy::cast_possible_truncation, reason = "deg in 0..360")]
    #[expect(clippy::cast_sign_loss, reason = "rem_euclid >= 0")]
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
            (ActionId::EditConnectorLabel, false),
            (ActionId::GroupSelection, false),
            (ActionId::UngroupSelection, false),
            (ActionId::CycleConnectorCaps, false),
            (ActionId::ToggleLock, false),
            (ActionId::ToggleAspectLock, false),
            (ActionId::DuplicateSelection, false),
            (ActionId::BringForward, false),
            (ActionId::SendBackward, false),
            (ActionId::DeleteSelection, true),
        ]
    };
    for &(id, destructive) in specs {
        if let Some(mut action) = context_action_for(engine, id, is_apple, destructive) {
            if id == ActionId::ToggleLock {
                let (copy_id, title) = match selected_media_lock(engine) {
                    Some(PropertyState::Same(true)) => ("action.unlock_selection", "Unlock"),
                    _ => ("action.lock_selection", "Lock"),
                };
                copy_id.clone_into(&mut action.copy_id);
                title.clone_into(&mut action.fallback_title);
            } else if id == ActionId::ToggleAspectLock {
                let (copy_id, title) = match selected_aspect_lock(engine) {
                    Some(PropertyState::Same(true)) => {
                        ("action.unlock_aspect_ratio", "Unlock aspect ratio")
                    }
                    _ => ("action.lock_aspect_ratio", "Lock aspect ratio"),
                };
                copy_id.clone_into(&mut action.copy_id);
                title.clone_into(&mut action.fallback_title);
            }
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
        if matches!(engine.tool, ToolState::InteractingWidget { .. }) {
            engine.end_widget_interaction();
        }
        let world = engine.camera.screen_to_world(screen);
        if crate::is_bounded_world(world) {
            if let Some(target_id) = hit_test_context_menu_node_with_layout(
                &engine.sync.view_doc,
                &engine.sync.text,
                world,
                (engine.camera.zoom, engine.entered_group.as_ref()),
                Some(engine.layout_hook()),
            ) {
                if !engine.selection.contains(&target_id) {
                    engine.selection.clear();
                    engine.selection.insert(target_id);
                }
            } else {
                let in_selection_box = selection_world_box(engine).is_some_and(|(b, rot)| {
                    let local = world_to_node_local(world, b, rot);
                    local.x >= 0.0 && local.x <= b.width && local.y >= 0.0 && local.y <= b.height
                });
                if !in_selection_box {
                    engine.selection.clear();
                }
            }
        }
    }
    selection_context_actions(engine, is_apple)
}

fn selection_world_box_with<T: TextCrdt>(
    input: &SelectionChromeInput<'_, T>,
) -> Option<(Rect, f64)> {
    if input.selection.is_empty()
        || matches!(
            input.tool,
            ToolState::EditingText { .. } | ToolState::InteractingWidget { .. }
        )
    {
        return None;
    }
    if input.selection.len() == 1
        && let Some(id) = input.selection.iter().next()
        && let Some(node) = input.scene.doc.nodes.get(id)
        && !node.is_locked()
    {
        return Some((
            input.scene.effective_node_bounds(input.text, node),
            input.scene.node_rotation(node),
        ));
    }
    let nodes: Vec<&Node> = input
        .selection
        .iter()
        .filter_map(|id| input.scene.doc.nodes.get(id))
        .filter(|n| !n.is_locked())
        .collect();
    input
        .scene
        .union_node_aabbs(nodes.into_iter(), input.text)
        .map(|r| (r, 0.0))
}

fn selection_world_box(engine: &CanvasEngine) -> Option<(Rect, f64)> {
    let scene = engine.effective_scene();
    selection_world_box_with(&SelectionChromeInput {
        scene: &scene,
        text: &engine.sync.text,
        tool: &engine.tool,
        tool_mode: engine.tool_mode,
        input_modality: engine.input_modality,
        camera: engine.camera,
        selection: &engine.selection,
        hovered_node: engine.hovered_node.as_ref(),
        hover_screen: engine.hover_screen,
    })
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
    let world = cam.screen_to_world(screen);
    if !crate::is_bounded_world(world) {
        return None;
    }
    let (b, rot) = box_pose;
    let z = Camera::clamped_zoom(cam.zoom);
    let w = b.width * z;
    let h = b.height * z;
    let local = world_to_node_local(world, b, rot).scale(z);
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
    let world = cam.screen_to_world(screen);
    if !crate::is_bounded_world(world) {
        return None;
    }
    let z = Camera::clamped_zoom(cam.zoom);
    let w = b.width * z;
    let h = b.height * z;
    let local = world_to_node_local(world, b, rot).scale(z);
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

/// Delete all selected unlocked nodes atomically and clear selection.
pub fn delete_selection(engine: &mut CanvasEngine) {
    let ids: Vec<NodeId> = engine
        .selection
        .iter()
        .filter(|id| {
            engine
                .sync
                .view_doc
                .nodes
                .get(*id)
                .is_some_and(|n| !n.is_locked())
        })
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
    if engine
        .entered_group
        .as_ref()
        .is_some_and(|gid| !engine.sync.view_doc.nodes.contains_key(gid))
    {
        engine.entered_group = None;
    }
}

/// Nudge selected unlocked nodes by `(dx, dy)` in world pixels.
pub fn nudge_selection(engine: &mut CanvasEngine, dx: f64, dy: f64) {
    let ids: Vec<NodeId> = engine
        .selection
        .iter()
        .filter(|id| {
            engine
                .sync
                .view_doc
                .nodes
                .get(*id)
                .is_some_and(|n| !n.is_locked())
        })
        .cloned()
        .collect();
    if ids.is_empty() {
        return;
    }
    if engine
        .dispatch(&Command::TranslateNodes {
            ids,
            delta: Vec2::new(dx, dy),
            agent_turn: None,
        })
        .is_ok()
    {
        record_smart_step(engine, Vec2::new(dx, dy));
    }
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
        if existing.is_locked() {
            continue;
        }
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
