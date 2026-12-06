use super::drag::sync_snapshot_links;
use super::rect_from_points;
use crate::CanvasEngine;
use crate::connector::{
    AnchorQuery, endpoint_reference_in_scene, nearest_anchor_with_query, point_inside_node_bounds,
    polyline_bounds, resolve_endpoint_pair_in_scene, route_between, route_connector_in_scene,
};
use crate::geometry::hit_test_node_with_layout;
use crate::scene::EffectiveScene;
use crate::state::{CreatingConnectorState, DraggingConnectorEndState, ToolMode, ToolState};
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{
    CardChrome, CardStyle, Command, ConnectorCap, ConnectorEndpoint, Node, NodeId, NodeKind,
    TextSizing,
};
use std::collections::{BTreeMap, BTreeSet};

const DEFAULT_CARD_W: f64 = 300.0;
const DEFAULT_CARD_H: f64 = 150.0;
const MIN_DRAG_CARD_W: f64 = 160.0;
const MIN_DRAG_CARD_H: f64 = 130.0;
pub(super) const CARD_DRAG_THRESHOLD_PX: f64 = 6.0;

pub(super) fn pointer_move_creating_connector(engine: &mut CanvasEngine, world: Vec2) {
    let start = match &engine.tool {
        ToolState::CreatingConnector(cc) => cc.start.clone(),
        _ => return,
    };
    let scene =
        EffectiveScene::durable_with_layout(&engine.sync.view_doc, Some(engine.layout_hook()));
    let mut exclude = BTreeSet::new();
    let start_nid = start.bound_node_id();
    if let Some(sid) = start_nid
        && point_inside_node_bounds(&scene, &engine.sync.text, sid, world)
    {
        exclude.insert(sid.clone());
    }
    let other_ref = Some(endpoint_reference_in_scene(
        &scene,
        &engine.sync.text,
        &start,
        world,
    ));
    let snapped = nearest_anchor_with_query(
        &scene,
        &engine.sync.text,
        &AnchorQuery {
            world,
            zoom: engine.camera.zoom,
            exclude: &exclude,
            other_ref,
            forbid_auto_node: start_nid,
        },
    );
    if let ToolState::CreatingConnector(cc) = &mut engine.tool {
        cc.current_world = world;
        cc.hover_target = snapped;
    }
}

pub(super) fn pointer_move_connector_end(engine: &mut CanvasEngine, world: Vec2) {
    let (node_id, is_start) = match &engine.tool {
        ToolState::DraggingConnectorEnd(st) => (st.node_id.clone(), st.is_start),
        _ => return,
    };
    let other_ep = engine
        .sync
        .view_doc
        .nodes
        .get(&node_id)
        .and_then(|node| match &node.kind {
            NodeKind::Connector { start, end, .. } => {
                Some(if is_start { end.clone() } else { start.clone() })
            }
            _ => None,
        });
    let snapped = {
        let scene =
            EffectiveScene::durable_with_layout(&engine.sync.view_doc, Some(engine.layout_hook()));
        let other_ref = other_ep
            .as_ref()
            .map(|ep| endpoint_reference_in_scene(&scene, &engine.sync.text, ep, world));
        let mut exclude = BTreeSet::new();
        exclude.insert(node_id.clone());
        nearest_anchor_with_query(
            &scene,
            &engine.sync.text,
            &AnchorQuery {
                world,
                zoom: engine.camera.zoom,
                exclude: &exclude,
                other_ref,
                forbid_auto_node: other_ep.as_ref().and_then(ConnectorEndpoint::bound_node_id),
            },
        )
    };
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

pub(super) fn begin_drag_connector_end(
    engine: &mut CanvasEngine,
    node_id: &NodeId,
    is_start: bool,
) {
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

pub(super) fn finish_create_connector(
    engine: &mut CanvasEngine,
    cc: CreatingConnectorState,
    end_world: Vec2,
) {
    let scene =
        EffectiveScene::durable_with_layout(&engine.sync.view_doc, Some(engine.layout_hook()));
    let empty = BTreeSet::new();
    let other_ref = Some(endpoint_reference_in_scene(
        &scene,
        &engine.sync.text,
        &cc.start,
        end_world,
    ));
    let end_snap = cc.hover_target.or_else(|| {
        nearest_anchor_with_query(
            &scene,
            &engine.sync.text,
            &AnchorQuery {
                world: end_world,
                zoom: engine.camera.zoom,
                exclude: &empty,
                other_ref,
                forbid_auto_node: cc.start.bound_node_id(),
            },
        )
    });
    let end = end_snap.map_or(ConnectorEndpoint::Free { pos: end_world }, |(ep, _)| ep);
    let (r_s, r_e) = resolve_endpoint_pair_in_scene(
        &scene,
        &engine.sync.text,
        (&cc.start, &end),
        (end_world, end_world),
    );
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
            routing: canvas_schema::ConnectorRouting::Elbow,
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

pub(super) fn commit_connector_end(engine: &mut CanvasEngine, mut st: DraggingConnectorEndState) {
    let Some(mut cur) = engine.sync.view_doc.nodes.get(&st.node_id).cloned() else {
        return;
    };
    sync_snapshot_links(&mut st.original, &engine.sync.view_doc.nodes);
    let scene =
        EffectiveScene::durable_with_layout(&engine.sync.view_doc, Some(engine.layout_hook()));
    if let Some(route) = route_connector_in_scene(&scene, &engine.sync.text, &cur) {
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

pub(super) fn finish_create_loose_text(
    engine: &mut CanvasEngine,
    start_world: Vec2,
    end_world: Vec2,
) {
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

pub(super) fn finish_create_card(engine: &mut CanvasEngine, start_world: Vec2, end_world: Vec2) {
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
    if let Ok(id) = engine.create_styled_card(bounds, "", CardStyle::card()) {
        engine.selection.clear();
        engine.selection.insert(id.clone());
        let _ = engine.begin_editing_node(&id);
    }
}
