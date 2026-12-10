use super::context_menu::selection_context_actions;
use super::create::CARD_DRAG_THRESHOLD_PX;
use super::handles::{
    compute_rotate_handle, compute_screen_handles, hit_test_connector_handles, resolve_hover_cursor,
};
use super::resize::can_resize_selection_in_doc;
use super::{
    ConnectorHandlesView, ScreenBox, ScreenHandle, ScreenSnapGuide, SelectionOverlayView,
    rect_from_points, world_rect_to_screen,
};
use crate::CanvasEngine;
use crate::connector::{nearest_anchor_at, node_cardinal_ports, route_connector_in_scene};
use crate::hierarchy::{can_group_selection, can_ungroup_selection};
use crate::scene::EffectiveScene;
use crate::selection_style::{
    selected_aspect_lock, selected_connector_style, selected_ink_style, selected_media_lock,
    selected_section_style, selected_text_style,
};
use crate::state::{InputModality, SelectionHandleHit, ToolMode, ToolState};
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{Node, NodeId, NodeKind};
use canvas_sync::{BoardDoc, TextCrdt};
use std::collections::BTreeSet;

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
    pub hovered_connector_handle: Option<SelectionHandleHit>,
    pub connector_snap_point: Option<Vec2>,
    pub connector_target_box: Option<ScreenBox>,
    pub connector_target_ports: Vec<Vec2>,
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
        let hs = if can_resize_selection_in_doc(input.scene.doc, input.selection) {
            compute_screen_handles(cam, box_world, rot)
        } else {
            Vec::new()
        };
        let rh = (input.input_modality == InputModality::Coarse
            && can_rotate_selection_in_doc(input.scene.doc, input.selection))
        .then(|| compute_rotate_handle(cam, box_world, rot));
        (Some(sbox), hs, rh)
    } else {
        (None, Vec::new(), None)
    };

    let previews = project_tool_previews(input.tool, cam, z);
    let (connector_snap_point, connector_target_box, connector_target_ports) =
        project_connector_target_chrome_with(input, z);
    let hovered_connector_handle = if matches!(input.tool, ToolState::Idle)
        && input.tool_mode == ToolMode::Select
        && let (Some(ch), Some(hover)) = (connector_handles, input.hover_screen)
    {
        hit_test_connector_handles(ch, hover, input.input_modality)
    } else {
        None
    };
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
        hovered_connector_handle,
        connector_snap_point,
        connector_target_box,
        connector_target_ports,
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
        active_card_style: crate::selected_card_style(engine),
        active_ink_style: selected_ink_style(engine),
        active_section_style: selected_section_style(engine),
        active_connector_style: selected_connector_style(engine),
        active_media_style: crate::selection_style::selected_media_style(engine),
        active_link_unfurl_style: crate::link_unfurl::selected_link_unfurl_style(engine),
        active_media_lock: selected_media_lock(engine),
        active_aspect_lock: selected_aspect_lock(engine),
        can_group: can_group_selection(engine),
        can_ungroup: can_ungroup_selection(engine),
        context_actions: selection_context_actions(engine, false),
        hover_cursor,
    }
}

fn project_connector_target_chrome_with<T: TextCrdt>(
    input: &SelectionChromeInput<'_, T>,
    z: f64,
) -> (Option<Vec2>, Option<ScreenBox>, Vec<Vec2>) {
    let cam = input.camera;
    let target = match input.tool {
        ToolState::CreatingConnector(cc) => cc.hover_target.clone(),
        ToolState::DraggingConnectorEnd(st) => st.hover_target.clone(),
        ToolState::Idle if input.tool_mode == ToolMode::Connector => {
            input.hover_screen.and_then(|screen| {
                let world = cam.screen_to_world(screen);
                crate::is_bounded_world(world).then(|| {
                    let empty = BTreeSet::new();
                    nearest_anchor_at(input.scene, input.text, world, cam.zoom, &empty)
                })?
            })
        }
        _ => None,
    };
    let Some((ep, wp)) = target else {
        return (None, None, Vec::new());
    };
    let snap_screen = Some(cam.world_to_screen(wp));
    let Some(node) = ep
        .bound_node_id()
        .and_then(|nid| input.scene.doc.nodes.get(nid))
    else {
        return (snap_screen, None, Vec::new());
    };
    let eff = input.scene.effective_node_bounds(input.text, node);
    let rot = input.scene.node_rotation(node);
    let tl = cam.world_to_screen(Vec2::new(eff.x, eff.y));
    let target_box = Some(ScreenBox {
        x: tl.x,
        y: tl.y,
        width: eff.width * z,
        height: eff.height * z,
        rotation_rad: rot,
    });
    let ports = node_cardinal_ports(eff, rot)
        .into_iter()
        .map(|p| cam.world_to_screen(p))
        .collect();
    (snap_screen, target_box, ports)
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

pub(super) fn single_selected_connector_handles(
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

pub(super) fn is_single_connector_selected(engine: &CanvasEngine) -> bool {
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

pub(super) fn can_rotate_selection(engine: &CanvasEngine) -> bool {
    can_rotate_selection_in_doc(&engine.sync.view_doc, &engine.selection)
}

pub(super) fn show_touch_rotate_handle(engine: &CanvasEngine) -> bool {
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

pub(super) fn selection_world_box(engine: &CanvasEngine) -> Option<(Rect, f64)> {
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
