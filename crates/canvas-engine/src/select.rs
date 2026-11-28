use crate::CanvasEngine;
use crate::actions::{ActionId, context_action_for};
pub(crate) use crate::geometry::{
    effective_node_bounds, effective_node_rotation, hit_test_node, node_local_to_world,
    node_world_aabb, rect_center, rotate_node_around, rotate_vec, rotated_rect_aabb,
    scale_ink_in_bounds, translate_node, union_node_aabbs, world_to_node_local,
};
use crate::state::{
    DraggingState, ResizeHandle, ResizingState, RotatingState, SnapGuide, ToolMode, ToolState,
};
use canvas_math::{Camera, Oklch, Rect, Vec2};
use canvas_schema::{
    CardChrome, CardStyle, Command, Node, NodeId, NodeKind, NodeTransform, TextAlign, TextFont,
    TextSizing,
};
use canvas_sync::{BoardDoc, TextCrdt};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

const HANDLE_HIT_PX: f64 = 16.0;
const ROTATE_HIT_PX: f64 = 22.0;
const ROTATE_OFFSET_PX: f64 = 36.0;
const SNAP_THRESHOLD_PX: f64 = 6.0;
const MIN_NODE_SIZE: f64 = 24.0;
const MIN_CARD_WIDTH: f64 = 120.0;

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

/// Representative ink style projected when the selection includes one or more ink strokes.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct InkStyleView {
    pub color: Oklch,
    pub base_width: f32,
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
    pub creating_text: Option<Rect>,
    pub snap_guides: Vec<ScreenSnapGuide>,
    pub active_text_style: Option<CardStyle>,
    pub active_ink_style: Option<InkStyleView>,
    pub context_actions: Vec<ContextAction>,
    pub hover_cursor: &'static str,
}

/// Update hovered node & cursor hint when moving pointer in `Select` or `Text` mode.
pub fn update_hover(engine: &mut CanvasEngine, screen: Vec2) {
    if !screen.is_finite() || !matches!(engine.tool, ToolState::Idle) {
        return;
    }
    if engine.tool_mode == ToolMode::Select {
        let world = engine.camera.screen_to_world(screen);
        engine.hovered_node = hit_test_node(
            &engine.sync.view_doc,
            &engine.sync.text,
            world,
            engine.camera.zoom,
        );
        engine.hover_screen = Some(screen);
    } else {
        engine.hovered_node = None;
        engine.hover_screen = Some(screen);
    }
}

/// Handle pointer down in `Select` (`V`) or `Text` (`T`) tool mode.
pub fn pointer_down(engine: &mut CanvasEngine, screen: Vec2, shift: bool) {
    if !screen.is_finite() {
        return;
    }
    if matches!(engine.tool, ToolState::EditingText { .. }) {
        engine.end_editing();
    }
    let world = engine.camera.screen_to_world(screen);

    if engine.tool_mode == ToolMode::Text {
        engine.selection.clear();
        engine.tool = ToolState::CreatingText {
            start_world: world,
            current_world: world,
        };
        return;
    }
    if engine.tool_mode != ToolMode::Select {
        return;
    }

    // 1. Check active selection handles (rotate + 8 resize handles) before node hit-testing.
    if let Some((box_world, rot)) = selection_world_box(engine) {
        if hit_rotate_handle(engine.camera, box_world, rot, screen) {
            begin_rotate(engine, box_world, world);
            return;
        }
        if let Some(handle) = hit_resize_handle(engine.camera, box_world, rot, screen) {
            begin_resize(engine, handle, box_world, rot, world);
            return;
        }
    }

    // 2. Hit-test top-most node.
    if let Some(hit_id) = hit_test_node(
        &engine.sync.view_doc,
        &engine.sync.text,
        world,
        engine.camera.zoom,
    ) {
        if shift {
            if !engine.selection.remove(&hit_id) {
                engine.selection.insert(hit_id);
            }
            return;
        }
        if !engine.selection.contains(&hit_id) {
            engine.selection.clear();
            engine.selection.insert(hit_id);
        }
        begin_drag(engine, world);
        return;
    }

    // 3. Empty canvas click/drag -> start marquee box selection.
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
        initial_selection,
    };
}

/// Handle pointer move in `Select` or `Text` tool mode (marquee, drag+snap, resize, rotate, text-box drag).
pub fn pointer_move(engine: &mut CanvasEngine, screen: Vec2, shift: bool) {
    if !screen.is_finite() {
        return;
    }
    let world = engine.camera.screen_to_world(screen);
    match &engine.tool {
        ToolState::Marquee {
            start_world,
            additive,
            initial_selection,
            ..
        } => {
            let start = *start_world;
            let add = *additive;
            let init = initial_selection.clone();
            let rect = rect_from_points(start, world);
            let mut next_sel = if add { init.clone() } else { BTreeSet::new() };
            for node in engine.sync.view_doc.nodes.values() {
                if node_world_aabb(node, &engine.sync.text).intersects(rect) {
                    next_sel.insert(node.id.clone());
                }
            }
            engine.selection = next_sel;
            engine.tool = ToolState::Marquee {
                start_world: start,
                current_world: world,
                additive: add,
                initial_selection: init,
            };
        }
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
        ToolState::Rotating(rot) => {
            let angle = (world.y - rot.pivot_world.y).atan2(world.x - rot.pivot_world.x);
            let mut delta = angle - rot.start_angle;
            if shift {
                let step = core::f64::consts::FRAC_PI_6 * 0.5; // 15 degrees
                delta = (delta / step).round() * step;
            }
            let pivot = rot.pivot_world;
            let originals = rot.originals.clone();
            apply_rotate_preview(
                &mut engine.sync.view_doc,
                &engine.sync.text,
                &originals,
                pivot,
                delta,
            );
            if let ToolState::Rotating(r) = &mut engine.tool {
                r.delta_rad = delta;
            }
        }
        ToolState::CreatingText { start_world, .. } => {
            let start = *start_world;
            engine.tool = ToolState::CreatingText {
                start_world: start,
                current_world: world,
            };
        }
        _ => update_hover(engine, screen),
    }
}

/// Commit any in-flight selection manipulation atomically on `PointerUp`.
pub fn pointer_up(engine: &mut CanvasEngine, screen: Vec2) {
    let prev = core::mem::take(&mut engine.tool);
    match prev {
        ToolState::Marquee { .. } => {}
        ToolState::Dragging(drag) => {
            commit_transform_from_originals(engine, &drag.originals, false);
        }
        ToolState::Resizing(res) => {
            let width_dragged = matches!(
                res.handle,
                ResizeHandle::E
                    | ResizeHandle::W
                    | ResizeHandle::Ne
                    | ResizeHandle::Nw
                    | ResizeHandle::Se
                    | ResizeHandle::Sw
            );
            commit_transform_from_originals(engine, &res.originals, width_dragged);
        }
        ToolState::Rotating(rot) => {
            commit_transform_from_originals(engine, &rot.originals, false);
        }
        ToolState::CreatingText {
            start_world,
            current_world,
        } => {
            let end_world = if screen.is_finite() {
                engine.camera.screen_to_world(screen)
            } else {
                current_world
            };
            finish_create_loose_text(engine, start_world, end_world);
        }
        other => {
            engine.tool = other;
        }
    }
}

/// Cancel an in-flight drag/resize/rotate cleanly and restore original node positions.
pub fn cancel_select_gesture(engine: &mut CanvasEngine, prev: ToolState) {
    match prev {
        ToolState::Dragging(d) => restore_originals(&mut engine.sync.view_doc, &d.originals),
        ToolState::Resizing(r) => restore_originals(&mut engine.sync.view_doc, &r.originals),
        ToolState::Rotating(r) => restore_originals(&mut engine.sync.view_doc, &r.originals),
        ToolState::Marquee {
            initial_selection, ..
        } => {
            engine.selection = initial_selection;
        }
        _ => {}
    }
}

fn begin_drag(engine: &mut CanvasEngine, anchor_world: Vec2) {
    let originals = collect_selected_originals(engine);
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
    let originals = collect_selected_originals(engine);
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

fn begin_rotate(engine: &mut CanvasEngine, box_world: Rect, start_world: Vec2) {
    let originals = collect_selected_originals(engine);
    if originals.is_empty() {
        return;
    }
    let pivot = rect_center(box_world);
    let start_angle = (start_world.y - pivot.y).atan2(start_world.x - pivot.x);
    engine.tool = ToolState::Rotating(RotatingState {
        pivot_world: pivot,
        start_angle,
        delta_rad: 0.0,
        originals,
    });
}

fn collect_selected_originals(engine: &CanvasEngine) -> BTreeMap<NodeId, Node> {
    let mut map = BTreeMap::new();
    for id in &engine.selection {
        if let Some(node) = engine.sync.view_doc.nodes.get(id) {
            map.insert(id.clone(), node.clone());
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
    convert_auto_width: bool,
) {
    let mut updated_nodes = Vec::new();
    let mut transforms = Vec::new();
    let mut changed = false;
    let mut any_kind_changed = false;

    for (id, orig) in originals {
        let Some(cur) = engine.sync.view_doc.nodes.get(id).cloned() else {
            continue;
        };
        let mut next = cur.clone();
        if convert_auto_width
            && let NodeKind::Card { style, .. } = &mut next.kind
            && style.sizing == TextSizing::AutoWidth
        {
            style.sizing = TextSizing::AutoHeight;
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
        any_kind_changed |= kind_changed;
        transforms.push(NodeTransform {
            id: id.clone(),
            bounds: next.bounds,
            rotation_rad: next.rotation_rad,
        });
        updated_nodes.push(next);
    }

    restore_originals(&mut engine.sync.view_doc, originals);
    if !changed {
        return;
    }

    if any_kind_changed {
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

fn finish_create_loose_text(engine: &mut CanvasEngine, start_world: Vec2, end_world: Vec2) {
    let z = Camera::clamped_zoom(engine.camera.zoom);
    let drag_px = (end_world.x - start_world.x).abs() * z;
    let (bounds, style) = if drag_px >= 20.0 {
        let r = rect_from_points(start_world, end_world);
        (
            Rect::new(r.x, r.y, r.width.max(80.0), r.height.max(32.0)),
            CardStyle::loose(TextSizing::AutoHeight),
        )
    } else {
        (
            Rect::new(start_world.x, start_world.y - 12.0, 32.0, 30.0),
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
        let mut next = orig.clone();
        let next_bounds = match &mut next.kind {
            NodeKind::Card {
                text_key, style, ..
            } => {
                if width_dragged && style.sizing == TextSizing::AutoWidth {
                    style.sizing = TextSizing::AutoHeight;
                }
                let body = text.get_text(text_key);
                resize_card_single_rotated(
                    (res.initial_box, orig.rotation_rad),
                    (res.handle, world, aspect_lock),
                    (&body, *style),
                )
            }
            NodeKind::Ink(stroke) => {
                let b = resize_single_rotated(
                    orig.bounds,
                    orig.rotation_rad,
                    res.handle,
                    world,
                    aspect_lock,
                );
                scale_ink_in_bounds(stroke, orig.bounds, b);
                b
            }
            NodeKind::Media { .. } | NodeKind::Widget { .. } => resize_single_rotated(
                orig.bounds,
                orig.rotation_rad,
                res.handle,
                world,
                aspect_lock,
            ),
        };
        next.bounds = next_bounds;
        doc.nodes.insert(id.clone(), next);
        return;
    }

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
    for (id, orig) in &res.originals {
        let orig_eff = effective_node_bounds(text, orig);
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
            NodeKind::Media { .. } | NodeKind::Widget { .. } => {}
        }
        next.bounds = b;
        doc.nodes.insert(id.clone(), next);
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
    rect.height = rect.height.max(laid.size_height).max(MIN_NODE_SIZE);
    rect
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
        return resize_single_rotated(orig, rot, handle, world_pt, aspect_lock);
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

    let actual_min_h = laid.size_height.max(MIN_NODE_SIZE);
    match handle {
        ResizeHandle::Nw | ResizeHandle::N | ResizeHandle::Ne => {
            t = local.y.min(b - actual_min_h);
        }
        ResizeHandle::Sw | ResizeHandle::S | ResizeHandle::Se => {
            b = local.y.max(t + actual_min_h);
        }
        ResizeHandle::E | ResizeHandle::W => {
            if b - t < actual_min_h {
                b = t + actual_min_h;
            }
        }
    }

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

fn resize_single_rotated(
    orig: Rect,
    rot: f64,
    handle: ResizeHandle,
    world_pt: Vec2,
    aspect_lock: bool,
) -> Rect {
    let local = world_to_node_local(world_pt, orig, rot);
    let (mut l, mut t, mut r, mut b) = (0.0_f64, 0.0_f64, orig.width, orig.height);
    match handle {
        ResizeHandle::Nw => {
            l = local.x.min(r - MIN_NODE_SIZE);
            t = local.y.min(b - MIN_NODE_SIZE);
        }
        ResizeHandle::N => t = local.y.min(b - MIN_NODE_SIZE),
        ResizeHandle::Ne => {
            r = local.x.max(l + MIN_NODE_SIZE);
            t = local.y.min(b - MIN_NODE_SIZE);
        }
        ResizeHandle::E => r = local.x.max(l + MIN_NODE_SIZE),
        ResizeHandle::Se => {
            r = local.x.max(l + MIN_NODE_SIZE);
            b = local.y.max(t + MIN_NODE_SIZE);
        }
        ResizeHandle::S => b = local.y.max(t + MIN_NODE_SIZE),
        ResizeHandle::Sw => {
            l = local.x.min(r - MIN_NODE_SIZE);
            b = local.y.max(t + MIN_NODE_SIZE);
        }
        ResizeHandle::W => l = local.x.min(r - MIN_NODE_SIZE),
    }

    if aspect_lock && orig.height > 1e-4 && is_corner_handle(handle) {
        let ratio = orig.width / orig.height;
        let next_w = (r - l).max(MIN_NODE_SIZE);
        let target_h = (next_w / ratio).max(MIN_NODE_SIZE);
        if matches!(handle, ResizeHandle::Nw | ResizeHandle::Ne) {
            t = b - target_h;
        } else {
            b = t + target_h;
        }
    }

    let next_w = (r - l).max(MIN_NODE_SIZE);
    let next_h = (b - t).max(MIN_NODE_SIZE);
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
    resize_single_rotated(orig, 0.0, handle, world_pt, aspect_lock)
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
    for (id, orig) in originals {
        let mut next = orig.clone();
        rotate_node_around(&mut next, orig, text, pivot, delta_rad);
        doc.nodes.insert(id.clone(), next);
    }
}

fn compute_snap(
    engine: &CanvasEngine,
    originals: &BTreeMap<NodeId, Node>,
    raw_delta: Vec2,
) -> (Vec2, Vec<SnapGuide>) {
    let Some(base_aabb) = union_node_aabbs(originals.values(), &engine.sync.text) else {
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
        .filter(|n| !originals.contains_key(&n.id))
        .map(|n| node_world_aabb(n, &engine.sync.text))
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

/// Project complete selection/hover/marquee/snap overlay state in screen coordinates.
#[must_use]
pub fn project_selection_overlay(engine: &CanvasEngine) -> SelectionOverlayView {
    let cam = engine.camera;
    let z = Camera::clamped_zoom(cam.zoom);
    let selected_ids: Vec<String> = engine.selection.iter().map(|id| id.0.clone()).collect();

    let (selection_box, handles, rotate_handle) =
        if let Some((box_world, rot)) = selection_world_box(engine) {
            let tl = cam.world_to_screen(Vec2::new(box_world.x, box_world.y));
            let sbox = ScreenBox {
                x: tl.x,
                y: tl.y,
                width: box_world.width * z,
                height: box_world.height * z,
                rotation_rad: rot,
            };
            let hs = compute_screen_handles(cam, box_world, rot);
            let rh = compute_rotate_handle(cam, box_world, rot);
            (Some(sbox), hs, Some(rh))
        } else {
            (None, Vec::new(), None)
        };

    let hover_box = engine
        .hovered_node
        .as_ref()
        .filter(|id| !engine.selection.contains(*id))
        .and_then(|id| engine.sync.view_doc.nodes.get(id))
        .map(|node| {
            let eff = effective_node_bounds(&engine.sync.text, node);
            let tl = cam.world_to_screen(Vec2::new(eff.x, eff.y));
            ScreenBox {
                x: tl.x,
                y: tl.y,
                width: eff.width * z,
                height: eff.height * z,
                rotation_rad: effective_node_rotation(node),
            }
        });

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

    let snap_guides = project_snap_guides(engine, cam);
    let active_text_style = selected_card_style(engine);
    let active_ink_style = selected_ink_style(engine);
    let context_actions = selection_context_actions(engine, false);
    let hover_cursor = resolve_hover_cursor(engine, &handles, rotate_handle);

    SelectionOverlayView {
        selected_ids,
        selection_box,
        handles,
        rotate_handle,
        hover_box,
        marquee,
        creating_text,
        snap_guides,
        active_text_style,
        active_ink_style,
        context_actions,
        hover_cursor,
    }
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
    handles: &[ScreenHandle],
    rotate_handle: Option<Vec2>,
) -> &'static str {
    if matches!(engine.tool, ToolState::Panning { .. }) {
        return "grabbing";
    }
    if engine.space_pan_active || engine.tool_mode == ToolMode::Hand {
        return "grab";
    }
    if engine.tool_mode == ToolMode::Text {
        return "text";
    }
    if matches!(engine.tool, ToolState::Rotating(_)) {
        return "grabbing";
    }
    if matches!(engine.tool, ToolState::Dragging(_)) {
        return "move";
    }
    if let Some(pos) = engine.hover_screen
        && engine.tool_mode == ToolMode::Select
    {
        if rotate_handle.is_some_and(|rh| (pos - rh).length_sq() <= ROTATE_HIT_PX * ROTATE_HIT_PX) {
            return "grab";
        }
        for h in handles {
            if (pos - Vec2::new(h.x, h.y)).length_sq() <= HANDLE_HIT_PX * HANDLE_HIT_PX {
                return cursor_for_handle(h.kind);
            }
        }
    }
    "default"
}

const fn cursor_for_handle(h: ResizeHandle) -> &'static str {
    match h {
        ResizeHandle::Nw | ResizeHandle::Se => "nwse-resize",
        ResizeHandle::Ne | ResizeHandle::Sw => "nesw-resize",
        ResizeHandle::N | ResizeHandle::S => "ns-resize",
        ResizeHandle::E | ResizeHandle::W => "ew-resize",
    }
}

fn selected_card_style(engine: &CanvasEngine) -> Option<CardStyle> {
    if engine.selection.is_empty() || matches!(engine.tool, ToolState::EditingText { .. }) {
        return None;
    }
    for id in &engine.selection {
        if let Some(Node {
            kind: NodeKind::Card { style, .. },
            ..
        }) = engine.sync.view_doc.nodes.get(id)
        {
            return Some(*style);
        }
    }
    None
}

fn selected_ink_style(engine: &CanvasEngine) -> Option<InkStyleView> {
    if engine.selection.is_empty() || matches!(engine.tool, ToolState::EditingText { .. }) {
        return None;
    }
    for id in &engine.selection {
        if let Some(Node {
            kind: NodeKind::Ink(stroke),
            ..
        }) = engine.sync.view_doc.nodes.get(id)
        {
            return Some(InkStyleView {
                color: stroke.color,
                base_width: stroke.base_width,
            });
        }
    }
    None
}

/// Project contextual actions from `ActionRegistry` for the current selection (or empty canvas).
#[must_use]
pub fn selection_context_actions(engine: &CanvasEngine, is_apple: bool) -> Vec<ContextAction> {
    let mut out = Vec::new();
    let specs: &[(ActionId, bool)] = if engine.selection.is_empty() {
        &[
            (ActionId::CreateCard, false),
            (ActionId::SelectAll, false),
            (ActionId::Undo, false),
            (ActionId::Redo, false),
            (ActionId::ZoomReset, false),
        ]
    } else {
        &[
            (ActionId::EditSelectedCard, false),
            (ActionId::ToggleCardChrome, false),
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
    if engine.selection.len() == 1
        && let Some(id) = engine.selection.iter().next()
        && let Some(node) = engine.sync.view_doc.nodes.get(id)
    {
        return Some((
            effective_node_bounds(&engine.sync.text, node),
            effective_node_rotation(node),
        ));
    }
    let nodes: Vec<&Node> = engine
        .selection
        .iter()
        .filter_map(|id| engine.sync.view_doc.nodes.get(id))
        .collect();
    union_node_aabbs(nodes.into_iter(), &engine.sync.text).map(|r| (r, 0.0))
}

fn compute_screen_handles(cam: Camera, b: Rect, rot: f64) -> Vec<ScreenHandle> {
    let specs = [
        (ResizeHandle::Nw, Vec2::new(0.0, 0.0)),
        (ResizeHandle::N, Vec2::new(b.width * 0.5, 0.0)),
        (ResizeHandle::Ne, Vec2::new(b.width, 0.0)),
        (ResizeHandle::E, Vec2::new(b.width, b.height * 0.5)),
        (ResizeHandle::Se, Vec2::new(b.width, b.height)),
        (ResizeHandle::S, Vec2::new(b.width * 0.5, b.height)),
        (ResizeHandle::Sw, Vec2::new(0.0, b.height)),
        (ResizeHandle::W, Vec2::new(0.0, b.height * 0.5)),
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
    let top_mid = node_local_to_world(Vec2::new(b.width * 0.5, 0.0), b, rot);
    let up_world = rotate_vec(Vec2::new(0.0, -1.0), rot);
    let offset_world = ROTATE_OFFSET_PX / Camera::clamped_zoom(cam.zoom);
    cam.world_to_screen(top_mid + up_world.scale(offset_world))
}

fn hit_resize_handle(cam: Camera, b: Rect, rot: f64, screen: Vec2) -> Option<ResizeHandle> {
    let r2 = HANDLE_HIT_PX * HANDLE_HIT_PX;
    for h in compute_screen_handles(cam, b, rot) {
        if (screen - Vec2::new(h.x, h.y)).length_sq() <= r2 {
            return Some(h.kind);
        }
    }
    None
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

/// Apply a style mutation across all currently selected Card/Loose-Text nodes atomically.
pub fn mutate_selected_card_style(engine: &mut CanvasEngine, mut f: impl FnMut(&mut CardStyle)) {
    let mut updated = Vec::new();
    for id in &engine.selection {
        let Some(existing) = engine.sync.view_doc.nodes.get(id) else {
            continue;
        };
        if let NodeKind::Card { .. } = &existing.kind {
            let mut next = existing.clone();
            if let NodeKind::Card {
                text_key, style, ..
            } = &mut next.kind
            {
                f(style);
                let text = engine.sync.text.get_text(text_key);
                let laid = canvas_layout::layout_card_styled(&text, next.bounds.width, style);
                match style.sizing {
                    TextSizing::AutoWidth => {
                        next.bounds.width = laid.size_width;
                        next.bounds.height = laid.size_height;
                    }
                    TextSizing::AutoHeight => {
                        next.bounds.width = next.bounds.width.max(laid.size_width);
                        next.bounds.height = laid.size_height;
                    }
                    TextSizing::Fixed => {}
                }
            }
            updated.push(next);
        }
    }
    if !updated.is_empty() {
        let _ = engine.dispatch(&Command::UpdateNodes {
            nodes: updated,
            agent_turn: None,
        });
    }
}

/// Toggle Card <-> Loose Text chrome across selected text nodes.
pub fn toggle_selected_chrome(engine: &mut CanvasEngine) {
    mutate_selected_card_style(engine, |style| {
        style.chrome = match style.chrome {
            CardChrome::Card => CardChrome::Loose,
            CardChrome::Loose => CardChrome::Card,
        };
    });
}

/// Update font family across selected text nodes.
pub fn set_selected_font(engine: &mut CanvasEngine, font: TextFont) {
    mutate_selected_card_style(engine, |style| style.font = font);
}

/// Update horizontal alignment across selected text nodes.
pub fn set_selected_align(engine: &mut CanvasEngine, align: TextAlign) {
    mutate_selected_card_style(engine, |style| style.align = align);
}

/// Adjust base font size across selected text nodes (`delta_px` clamped to `10..=128`).
pub fn adjust_selected_font_size(engine: &mut CanvasEngine, delta_px: f64) {
    mutate_selected_card_style(engine, |style| {
        style.base_font_size = (style.base_font_size + delta_px).clamp(10.0, 128.0);
    });
}

fn mutate_selected_ink(
    engine: &mut CanvasEngine,
    mut f: impl FnMut(&mut canvas_schema::InkStroke),
) {
    let mut updated = Vec::new();
    for id in &engine.selection {
        let Some(existing) = engine.sync.view_doc.nodes.get(id) else {
            continue;
        };
        if matches!(existing.kind, NodeKind::Ink(_)) {
            let mut next = existing.clone();
            if let NodeKind::Ink(stroke) = &mut next.kind {
                f(stroke);
                next.bounds = crate::ink::stroke_bounds(stroke);
            }
            updated.push(next);
        }
    }
    if !updated.is_empty() {
        let _ = engine.dispatch(&Command::UpdateNodes {
            nodes: updated,
            agent_turn: None,
        });
    }
}

/// Recolor all currently selected ink strokes atomically.
pub fn set_selected_ink_color(engine: &mut CanvasEngine, color: Oklch) {
    mutate_selected_ink(engine, |stroke| stroke.color = color);
}

/// Adjust stroke base width across all currently selected ink strokes (`delta` clamped to `1..=24`).
pub fn adjust_selected_ink_width(engine: &mut CanvasEngine, delta: f32) {
    mutate_selected_ink(engine, |stroke| {
        stroke.base_width = (stroke.base_width + delta).clamp(1.0, 24.0);
    });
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
}

/// Duplicate all selected nodes with a crisp `(24, 24)` world offset (including Loro card text!).
pub fn duplicate_selection(engine: &mut CanvasEngine) {
    let origs: Vec<Node> = engine
        .selection
        .iter()
        .filter_map(|id| engine.sync.view_doc.nodes.get(id).cloned())
        .collect();
    if origs.is_empty() {
        return;
    }
    let mut new_nodes = Vec::with_capacity(origs.len());
    let mut new_selection = BTreeSet::new();
    let mut text_copies: Vec<(String, String)> = Vec::new();

    for orig in origs {
        let prefix = match orig.kind {
            NodeKind::Ink(_) => "ink",
            NodeKind::Card { .. } => "card",
            NodeKind::Media { .. } => "media",
            NodeKind::Widget { .. } => "widget",
        };
        let new_id = engine.alloc_node_id(prefix);
        let z_order = format!("a{:06}", engine.next_id_seq);
        let mut copy = orig.clone();
        copy.id = new_id.clone();
        copy.z_order = z_order;
        copy.bounds.x += 24.0;
        copy.bounds.y += 24.0;
        match &mut copy.kind {
            NodeKind::Ink(stroke) => {
                stroke.origin.x += 24.0;
                stroke.origin.y += 24.0;
            }
            NodeKind::Card { text_key, .. } => {
                let text = engine.sync.text.get_text(text_key);
                text_key.clone_from(&new_id.0);
                text_copies.push((new_id.0.clone(), text));
            }
            _ => {}
        }
        new_selection.insert(new_id);
        new_nodes.push(copy);
    }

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
