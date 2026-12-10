use super::overlay::{
    can_rotate_selection, is_single_connector_selected, selection_world_box,
    show_touch_rotate_handle, single_selected_connector_handles,
};
use super::resize::can_resize_selection;
use super::{ConnectorHandlesView, ScreenHandle};
use crate::CanvasEngine;
use crate::geometry::{node_local_to_world, rotate_vec, world_to_node_local};
use crate::keymap::MOD_PRIMARY;
use crate::state::{
    InputModality, ResizeHandle, RotateCorner, SelectionHandleHit, ToolMode, ToolState,
};
use crate::widget_header::{WidgetHeaderPart, hit_visible_widget_header_part};
use canvas_math::{Camera, Rect, Vec2};

const CONNECTOR_HANDLE_HIT_FINE_PX: f64 = 15.0;
const CONNECTOR_HANDLE_HIT_COARSE_PX: f64 = 22.0;

const CORNER_HIT_FINE_PX: f64 = 10.0;

const CORNER_HIT_COARSE_PX: f64 = 14.0;

const CORNER_INNER_HIT_PX: f64 = 12.0;

const CORNER_ROTATE_OUTER_PX: f64 = 26.0;

const CORNER_ROTATE_OVERLAP_PX: f64 = 8.0;

const EDGE_OUTER_HIT_PX: f64 = 10.0;

const EDGE_INNER_HIT_PX: f64 = 6.0;

const ROTATE_HIT_PX: f64 = 22.0;

const ROTATE_OFFSET_PX: f64 = 32.0;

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
    if let Some((_, handles)) = single_selected_connector_handles(engine)
        && let Some(hit) = hit_test_connector_handles(handles, screen, engine.input_modality)
    {
        return Some(hit);
    }
    let (box_world, rot) = selection_world_box(engine)?;
    if is_single_connector_selected(engine) {
        return None;
    }
    if show_touch_rotate_handle(engine) && hit_rotate_handle(engine.camera, box_world, rot, screen)
    {
        return Some(SelectionHandleHit::RotateHandle);
    }
    if can_resize_selection(engine)
        && let Some(handle) = hit_resize_handle(
            engine.camera,
            (box_world, rot),
            screen,
            engine.input_modality,
        )
    {
        return Some(SelectionHandleHit::Resize { handle });
    }
    if can_rotate_selection(engine)
        && let Some(corner) = hit_corner_rotate(engine.camera, box_world, rot, screen)
    {
        return Some(SelectionHandleHit::CornerRotate { corner });
    }
    None
}

pub(super) fn resolve_hover_cursor(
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
    let world = engine.camera.screen_to_world(pos);
    if let Some((_, part)) = hit_visible_widget_header_part(engine, world) {
        return match part {
            WidgetHeaderPart::Pause => "pointer",
            WidgetHeaderPart::Drag => "grab",
        };
    }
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
        None => {
            if engine.hit_test_link_at(pos).is_some() {
                "pointer"
            } else {
                "default"
            }
        }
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

pub(super) const fn rotate_corner_base_rad(corner: RotateCorner) -> f64 {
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

pub(super) fn compute_screen_handles(cam: Camera, b: Rect, rot: f64) -> Vec<ScreenHandle> {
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

pub(super) fn compute_rotate_handle(cam: Camera, b: Rect, rot: f64) -> Vec2 {
    let bottom_mid = node_local_to_world(Vec2::new(b.width * 0.5, b.height), b, rot);
    let down_world = rotate_vec(Vec2::new(0.0, 1.0), rot);
    let offset_world = ROTATE_OFFSET_PX / Camera::clamped_zoom(cam.zoom);
    cam.world_to_screen(bottom_mid + down_world.scale(offset_world))
}

pub(super) fn hit_test_connector_handles(
    handles: ConnectorHandlesView,
    screen: Vec2,
    modality: InputModality,
) -> Option<SelectionHandleHit> {
    let hit_r = match modality {
        InputModality::Fine => CONNECTOR_HANDLE_HIT_FINE_PX,
        InputModality::Coarse => CONNECTOR_HANDLE_HIT_COARSE_PX,
    };
    let r2 = hit_r * hit_r;
    let d_start = (screen - handles.start).length_sq();
    let d_end = (screen - handles.end).length_sq();
    match (d_start <= r2, d_end <= r2) {
        (true, true) => Some(if d_end <= d_start {
            SelectionHandleHit::ConnectorEnd
        } else {
            SelectionHandleHit::ConnectorStart
        }),
        (true, false) => Some(SelectionHandleHit::ConnectorStart),
        (false, true) => Some(SelectionHandleHit::ConnectorEnd),
        (false, false) => None,
    }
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
