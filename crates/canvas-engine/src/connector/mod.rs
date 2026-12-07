//! Pure, deterministic `FigJam` elbow connector routing, magnetic & auto-side anchor snapping,
//! rounded elbows, arrowhead geometry, and hit-testing (evaluated on demand — zero re-entrant mutations).

mod binding;
mod polyline;
mod route;
#[cfg(test)]
mod tests;

pub use binding::{
    AnchorQuery, endpoint_reference_in_scene, nearest_anchor_at, nearest_anchor_with_query,
    node_cardinal_ports, point_inside_node_bounds, resolve_endpoint_pair_in_scene,
    resolve_endpoint_pair_static,
};
pub use route::route_between;

use crate::geometry::seg_dist_sq;
use crate::scene::EffectiveScene;
use canvas_math::{Rect, Vec2};
use canvas_schema::{ConnectorCap, ConnectorEndpoint, ConnectorRouting, Node, NodeKind};
#[cfg(test)]
use canvas_sync::BoardDoc;
use canvas_sync::TextCrdt;
use polyline::{trim_polyline_end, trim_polyline_start};

/// Resolved world-space endpoint with optional outward cardinal exit normal and source box.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ResolvedEndpoint {
    pub pos: Vec2,
    pub normal: Option<Vec2>,
    pub target_rect: Option<Rect>,
}

/// Pure routed geometry for one elbow connector.
#[derive(Debug, Clone, PartialEq)]
pub struct ConnectorRoute {
    pub points: Vec<Vec2>,
    pub start_pos: Vec2,
    pub end_pos: Vec2,
    pub start_dir: Vec2,
    pub end_dir: Vec2,
}

/// Pure deterministic direct-segment straight connector router with exact tangent directions.
#[must_use]
pub fn route_straight(start: ResolvedEndpoint, end: ResolvedEndpoint) -> ConnectorRoute {
    let delta = end.pos - start.pos;
    let dist = delta.length_sq().sqrt();
    let dir = if dist > 1e-6 {
        Vec2::new(delta.x / dist, delta.y / dist)
    } else {
        Vec2::new(1.0, 0.0)
    };
    ConnectorRoute {
        points: vec![start.pos, end.pos],
        start_pos: start.pos,
        end_pos: end.pos,
        start_dir: dir,
        end_dir: dir,
    }
}

/// Resolve & route an arbitrary pair of `ConnectorEndpoint`s through `EffectiveScene`.
#[must_use]
pub fn route_endpoints_in_scene(
    scene: &EffectiveScene<'_>,
    text: &impl TextCrdt,
    endpoints: (&ConnectorEndpoint, &ConnectorEndpoint),
    fallbacks: (Vec2, Vec2),
) -> ConnectorRoute {
    let (r_start, r_end) = resolve_endpoint_pair_in_scene(scene, text, endpoints, fallbacks);
    route_between(r_start, r_end)
}

/// Deterministically route a `NodeKind::Connector` through `EffectiveScene` so attached
/// connectors automatically re-route live as remote peers move connected nodes or endpoints.
#[must_use]
pub fn route_connector_in_scene(
    scene: &EffectiveScene<'_>,
    text: &impl TextCrdt,
    node: &Node,
) -> Option<ConnectorRoute> {
    let (start, end) = scene.connector_endpoints(node)?;
    let routing = match node.kind {
        NodeKind::Connector { routing, .. } => routing,
        _ => ConnectorRouting::Elbow,
    };
    let raw = scene.node_bounds_raw(node);
    let fb_s = Vec2::new(raw.x, raw.y);
    let fb_e = Vec2::new(raw.x + raw.width, raw.y + raw.height);
    let (r_start, r_end) =
        resolve_endpoint_pair_in_scene(scene, text, (&start, &end), (fb_s, fb_e));
    Some(match routing {
        ConnectorRouting::Elbow => route_between(r_start, r_end),
        ConnectorRouting::Straight => route_straight(r_start, r_end),
    })
}

/// Deterministically route a `NodeKind::Connector` into rounded orthogonal `FigJam` elbow segments.
#[cfg(test)]
#[must_use]
pub fn route_connector(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    node: &Node,
) -> Option<ConnectorRoute> {
    route_connector_in_scene(&EffectiveScene::durable(doc), text, node)
}

/// Tight world AABB of a routed connector evaluated through `EffectiveScene`.
#[must_use]
pub fn connector_bounds_in_scene(
    scene: &EffectiveScene<'_>,
    text: &impl TextCrdt,
    node: &Node,
) -> Rect {
    let pad = match &node.kind {
        NodeKind::Connector { width, .. } => f64::from(width.max(4.0)) * 2.5,
        _ => 6.0,
    };
    let Some(route) = route_connector_in_scene(scene, text, node) else {
        return scene.node_bounds_raw(node);
    };
    polyline_bounds(&route.points, pad)
}

/// Compute tight AABB around a polyline padded by `pad`.
#[must_use]
pub fn polyline_bounds(points: &[Vec2], pad: f64) -> Rect {
    let Some(&first) = points.first() else {
        return Rect::new(0.0, 0.0, 1.0, 1.0);
    };
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (first.x, first.y, first.x, first.y);
    for pt in points.iter().skip(1) {
        min_x = min_x.min(pt.x);
        min_y = min_y.min(pt.y);
        max_x = max_x.max(pt.x);
        max_y = max_y.max(pt.y);
    }
    Rect::new(
        min_x - pad,
        min_y - pad,
        ((max_x - min_x) + pad * 2.0).max(1.0),
        ((max_y - min_y) + pad * 2.0).max(1.0),
    )
}

/// World-space midpoint at 50% arc-length along a routed connector polyline.
#[must_use]
pub fn connector_midpoint(route: &ConnectorRoute) -> Vec2 {
    let mut total = 0.0_f64;
    for win in route.points.windows(2) {
        if let [a, b] = *win {
            total += (b - a).length_sq().sqrt();
        }
    }
    if total <= 1e-6 {
        return Vec2::new(
            (route.start_pos.x + route.end_pos.x) * 0.5,
            (route.start_pos.y + route.end_pos.y) * 0.5,
        );
    }
    let half = total * 0.5;
    let mut acc = 0.0_f64;
    for win in route.points.windows(2) {
        if let [a, b] = *win {
            let seg = (b - a).length_sq().sqrt();
            if acc + seg >= half && seg > 1e-9 {
                let t = ((half - acc) / seg).clamp(0.0, 1.0);
                return a + (b - a).scale(t);
            }
            acc += seg;
        }
    }
    route.end_pos
}

/// Check if `world` hits a connector polyline (or its mid-line label pill) within `tol`.
#[must_use]
pub fn connector_near_point(
    scene: &EffectiveScene<'_>,
    text: &impl TextCrdt,
    node: &Node,
    world: Vec2,
    tol: f64,
) -> bool {
    let NodeKind::Connector { width, label, .. } = &node.kind else {
        return false;
    };
    let Some(route) = route_connector_in_scene(scene, text, node) else {
        return false;
    };
    let r = (f64::from(*width) * 0.5 + tol).max(tol);
    let r2 = r * r;
    for win in route.points.windows(2) {
        if let [a, b] = *win
            && seg_dist_sq(world, a, b) <= r2
        {
            return true;
        }
    }
    if let Some(lbl) = label.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let mid = connector_midpoint(&route);
        let scale = tol / 7.0;
        #[expect(clippy::cast_precision_loss, reason = "label char count to f64 width")]
        let half_w = (lbl.chars().count() as f64 * 4.0 + 14.0).max(28.0) * scale;
        let half_h = 14.0 * scale;
        if (world.x - mid.x).abs() <= half_w && (world.y - mid.y).abs() <= half_h {
            return true;
        }
    }
    false
}

/// Pullback distance along the arrow direction so a round-capped chevron tip kisses `tip` cleanly.
#[must_use]
pub fn arrow_tip_pullback(width: f32) -> f64 {
    f64::from((width * 0.5).max(0.75))
}

/// Two chevron wing segments `(apex, wing_a)` and `(apex, wing_b)` for an arrowhead cap,
/// pulled back by `arrow_tip_pullback(width)` so the round stroke cap never protrudes past `tip`.
#[must_use]
pub fn arrowhead_segments(tip: Vec2, dir: Vec2, width: f32) -> [(Vec2, Vec2); 2] {
    let apex = tip - dir.scale(arrow_tip_pullback(width));
    let len = (f64::from(width) * 4.2).clamp(10.0, 22.0);
    let back = Vec2::new(-dir.x, -dir.y);
    let perp = Vec2::new(-dir.y, dir.x);
    let wing_a = apex + back.scale(len * 0.85) + perp.scale(len * 0.52);
    let wing_b = apex + back.scale(len * 0.85) - perp.scale(len * 0.52);
    [(apex, wing_a), (apex, wing_b)]
}

/// Helper for rendering caps on both ends of a routed connector.
#[must_use]
pub fn connector_cap_segments(
    route: &ConnectorRoute,
    start_cap: ConnectorCap,
    end_cap: ConnectorCap,
    width: f32,
) -> Vec<(Vec2, Vec2)> {
    let mut out = Vec::new();
    if start_cap == ConnectorCap::Arrow {
        let rev = Vec2::new(-route.start_dir.x, -route.start_dir.y);
        out.extend_from_slice(&arrowhead_segments(route.start_pos, rev, width));
    }
    if end_cap == ConnectorCap::Arrow {
        out.extend_from_slice(&arrowhead_segments(route.end_pos, route.end_dir, width));
    }
    out
}

/// Return polyline points trimmed at arrowed ends so the round shaft cap meets the chevron apex
/// cleanly without poking past the arrowhead tip.
#[must_use]
pub fn trim_route_for_caps(
    route: &ConnectorRoute,
    start_cap: ConnectorCap,
    end_cap: ConnectorCap,
    width: f32,
) -> Vec<Vec2> {
    let mut pts = route.points.clone();
    let pullback = arrow_tip_pullback(width);
    if start_cap == ConnectorCap::Arrow {
        trim_polyline_start(&mut pts, pullback);
    }
    if end_cap == ConnectorCap::Arrow {
        trim_polyline_end(&mut pts, pullback);
    }
    pts
}
