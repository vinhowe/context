//! Pure, deterministic `FigJam` elbow connector routing, magnetic anchor snapping,
//! arrowhead geometry, and hit-testing (evaluated on demand — zero re-entrant mutations).

use crate::geometry::{
    effective_node_bounds, effective_node_rotation, node_local_to_world, rotate_vec,
    rotated_rect_aabb, seg_dist_sq,
};
use crate::scene::EffectiveScene;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{ConnectorCap, ConnectorEndpoint, Node, NodeId, NodeKind};
use canvas_sync::{BoardDoc, TextCrdt};
use std::collections::BTreeSet;

const DEFAULT_STUB_LEN: f64 = 24.0;
const SNAP_MARGIN_PX: f64 = 18.0;
const CARDINAL_ANCHORS: [Vec2; 4] = [
    Vec2::new(0.5, 0.0), // N
    Vec2::new(1.0, 0.5), // E
    Vec2::new(0.5, 1.0), // S
    Vec2::new(0.0, 0.5), // W
];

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

/// Resolve a `ConnectorEndpoint` into world coordinates through `EffectiveScene`
/// (incorporating smoothed remote peer poses when live).
#[must_use]
pub fn resolve_endpoint_in_scene(
    scene: &EffectiveScene<'_>,
    text: &impl TextCrdt,
    ep: &ConnectorEndpoint,
    fallback: Vec2,
) -> ResolvedEndpoint {
    match ep {
        ConnectorEndpoint::Free { pos } => ResolvedEndpoint {
            pos: *pos,
            normal: None,
            target_rect: None,
        },
        ConnectorEndpoint::Bound { node_id, anchor } => {
            let Some(target) = scene.doc.nodes.get(node_id) else {
                return ResolvedEndpoint {
                    pos: fallback,
                    normal: None,
                    target_rect: None,
                };
            };
            let bounds = scene.effective_node_bounds(text, target);
            let rot = scene.node_rotation(target);
            let ax = anchor.x.clamp(0.0, 1.0);
            let ay = anchor.y.clamp(0.0, 1.0);
            let local = Vec2::new(ax * bounds.width, ay * bounds.height);
            let pos = node_local_to_world(local, bounds, rot);
            let local_n = anchor_outward_normal(Vec2::new(ax, ay));
            let world_n = snap_cardinal(rotate_vec(local_n, rot));
            ResolvedEndpoint {
                pos,
                normal: Some(world_n),
                target_rect: Some(rotated_rect_aabb(bounds, rot)),
            }
        }
    }
}

/// Resolve a `ConnectorEndpoint` into world coordinates using effective bounds & rotation.
#[must_use]
pub fn resolve_endpoint(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    ep: &ConnectorEndpoint,
    fallback: Vec2,
) -> ResolvedEndpoint {
    resolve_endpoint_in_scene(&EffectiveScene::durable(doc), text, ep, fallback)
}

/// Resolve a bound endpoint using only stored `Node.bounds` (used by `resolve.rs` without `TextCrdt`).
#[must_use]
pub fn resolve_endpoint_static(doc: &BoardDoc, ep: &ConnectorEndpoint, fallback: Vec2) -> Vec2 {
    match ep {
        ConnectorEndpoint::Free { pos } => *pos,
        ConnectorEndpoint::Bound { node_id, anchor } => {
            let Some(target) = doc.nodes.get(node_id) else {
                return fallback;
            };
            let ax = anchor.x.clamp(0.0, 1.0);
            let ay = anchor.y.clamp(0.0, 1.0);
            let local = Vec2::new(ax * target.bounds.width, ay * target.bounds.height);
            node_local_to_world(local, target.bounds, effective_node_rotation(target))
        }
    }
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
    let raw = scene.node_bounds_raw(node);
    let fb_s = Vec2::new(raw.x, raw.y);
    let fb_e = Vec2::new(raw.x + raw.width, raw.y + raw.height);
    let r_start = resolve_endpoint_in_scene(scene, text, &start, fb_s);
    let r_end = resolve_endpoint_in_scene(scene, text, &end, fb_e);
    Some(route_between(r_start, r_end))
}

/// Deterministically route a `NodeKind::Connector` into orthogonal `FigJam` elbow segments.
#[must_use]
pub fn route_connector(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    node: &Node,
) -> Option<ConnectorRoute> {
    route_connector_in_scene(&EffectiveScene::durable(doc), text, node)
}

/// Pure deterministic elbow router between two resolved endpoints (shared by committed & live preview connectors).
#[must_use]
pub fn route_between(start: ResolvedEndpoint, end: ResolvedEndpoint) -> ConnectorRoute {
    let delta = end.pos - start.pos;
    let dist = delta.length_sq().sqrt();
    if dist < 1e-3 {
        return ConnectorRoute {
            points: vec![start.pos, end.pos],
            start_pos: start.pos,
            end_pos: end.pos,
            start_dir: Vec2::new(1.0, 0.0),
            end_dir: Vec2::new(1.0, 0.0),
        };
    }

    let n0 = start.normal.unwrap_or_else(|| dominant_cardinal(delta));
    let n1 = end
        .normal
        .unwrap_or_else(|| dominant_cardinal(start.pos - end.pos));
    let stub = (dist * 0.35).clamp(8.0, DEFAULT_STUB_LEN);
    let s1 = start.pos + n0.scale(stub);
    let e1 = end.pos + n1.scale(stub);

    let raw = build_elbow_waypoints(start, end, (n0, n1), (s1, e1));
    let points = simplify_polyline(&raw);
    let start_dir = segment_unit(points.first().copied(), points.get(1).copied(), n0);
    let end_dir = segment_unit(
        points
            .len()
            .checked_sub(2)
            .and_then(|i| points.get(i).copied()),
        points.last().copied(),
        Vec2::new(-n1.x, -n1.y),
    );
    ConnectorRoute {
        points,
        start_pos: start.pos,
        end_pos: end.pos,
        start_dir,
        end_dir,
    }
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

/// Tight world AABB of a routed connector padded by its stroke width.
#[must_use]
pub fn connector_bounds(doc: &BoardDoc, text: &impl TextCrdt, node: &Node) -> Rect {
    connector_bounds_in_scene(&EffectiveScene::durable(doc), text, node)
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
    doc: &BoardDoc,
    text: &impl TextCrdt,
    node: &Node,
    world: Vec2,
    tol: f64,
) -> bool {
    let NodeKind::Connector { width, label, .. } = &node.kind else {
        return false;
    };
    let Some(route) = route_connector(doc, text, node) else {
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

/// Magnetic anchor snapping: returns the closest cardinal anchor on any bindable node near `world`.
#[must_use]
pub fn nearest_anchor_at(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    world: Vec2,
    zoom: f64,
    exclude: &BTreeSet<NodeId>,
) -> Option<(ConnectorEndpoint, Vec2)> {
    let margin = SNAP_MARGIN_PX / Camera::clamped_zoom(zoom);
    let mut best: Option<(f64, ConnectorEndpoint, Vec2)> = None;

    for node in doc.nodes.values() {
        if exclude.contains(&node.id)
            || matches!(node.kind, NodeKind::Connector { .. } | NodeKind::Group)
        {
            continue;
        }
        let bounds = effective_node_bounds(doc, text, node);
        let rot = effective_node_rotation(node);
        let aabb = rotated_rect_aabb(bounds, rot);
        let expanded = Rect::new(
            aabb.x - margin,
            aabb.y - margin,
            aabb.width + margin * 2.0,
            aabb.height + margin * 2.0,
        );
        if !expanded.contains_point(world) {
            continue;
        }
        let inside = aabb.contains_point(world);
        for anchor in CARDINAL_ANCHORS {
            let local = Vec2::new(anchor.x * bounds.width, anchor.y * bounds.height);
            let wp = node_local_to_world(local, bounds, rot);
            let d2 = (world - wp).length_sq();
            let snap_ok = inside || d2 <= (margin * 1.6) * (margin * 1.6);
            if snap_ok && best.as_ref().is_none_or(|(bd, _, _)| d2 < *bd) {
                best = Some((
                    d2,
                    ConnectorEndpoint::Bound {
                        node_id: node.id.clone(),
                        anchor,
                    },
                    wp,
                ));
            }
        }
    }

    best.map(|(_, ep, wp)| (ep, wp))
}

/// Two chevron wing segments `(tip, wing_a)` and `(tip, wing_b)` for an arrowhead cap.
#[must_use]
pub fn arrowhead_segments(tip: Vec2, dir: Vec2, width: f32) -> [(Vec2, Vec2); 2] {
    let len = (f64::from(width) * 4.2).clamp(9.0, 20.0);
    let back = Vec2::new(-dir.x, -dir.y);
    let perp = Vec2::new(-dir.y, dir.x);
    let wing_a = tip + back.scale(len * 0.866) + perp.scale(len * 0.5);
    let wing_b = tip + back.scale(len * 0.866) - perp.scale(len * 0.5);
    [(tip, wing_a), (tip, wing_b)]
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

fn build_elbow_waypoints(
    start: ResolvedEndpoint,
    end: ResolvedEndpoint,
    normals: (Vec2, Vec2),
    stubs: (Vec2, Vec2),
) -> Vec<Vec2> {
    let (n0, n1) = normals;
    let (s1, e1) = stubs;
    let dot = n0.x * n1.x + n0.y * n1.y;
    let horiz0 = n0.x.abs() > 0.5;

    if dot < -0.5 {
        // Opposing exits (e.g. E -> W or S -> N)
        let forward = (e1.x - s1.x) * n0.x + (e1.y - s1.y) * n0.y;
        if forward >= -1.0 {
            return if horiz0 {
                let mid_x = (s1.x + e1.x) * 0.5;
                vec![
                    start.pos,
                    Vec2::new(mid_x, start.pos.y),
                    Vec2::new(mid_x, end.pos.y),
                    end.pos,
                ]
            } else {
                let mid_y = (s1.y + e1.y) * 0.5;
                vec![
                    start.pos,
                    Vec2::new(start.pos.x, mid_y),
                    Vec2::new(end.pos.x, mid_y),
                    end.pos,
                ]
            };
        }
        return route_wrap_around(start, end, horiz0, s1, e1);
    }

    if dot > 0.5 {
        // Same-side exits (U-bend)
        return if horiz0 {
            let ext_x = if n0.x > 0.0 {
                s1.x.max(e1.x)
            } else {
                s1.x.min(e1.x)
            };
            vec![
                start.pos,
                Vec2::new(ext_x, start.pos.y),
                Vec2::new(ext_x, end.pos.y),
                end.pos,
            ]
        } else {
            let ext_y = if n0.y > 0.0 {
                s1.y.max(e1.y)
            } else {
                s1.y.min(e1.y)
            };
            vec![
                start.pos,
                Vec2::new(start.pos.x, ext_y),
                Vec2::new(end.pos.x, ext_y),
                end.pos,
            ]
        };
    }

    // Perpendicular exits (L-bend when clear, else 2-bend dogleg)
    let corner = if horiz0 {
        Vec2::new(end.pos.x, start.pos.y)
    } else {
        Vec2::new(start.pos.x, end.pos.y)
    };
    let s_ok = (corner.x - start.pos.x) * n0.x + (corner.y - start.pos.y) * n0.y >= 4.0;
    let e_ok = (corner.x - end.pos.x) * n1.x + (corner.y - end.pos.y) * n1.y >= 4.0;
    if s_ok && e_ok {
        return vec![start.pos, corner, end.pos];
    }
    if horiz0 {
        vec![start.pos, s1, Vec2::new(s1.x, e1.y), e1, end.pos]
    } else {
        vec![start.pos, s1, Vec2::new(e1.x, s1.y), e1, end.pos]
    }
}

fn route_wrap_around(
    start: ResolvedEndpoint,
    end: ResolvedEndpoint,
    horiz0: bool,
    s1: Vec2,
    e1: Vec2,
) -> Vec<Vec2> {
    if horiz0 {
        let mid_y = (start.pos.y + end.pos.y) * 0.5;
        let bypass_y = start
            .target_rect
            .filter(|r| mid_y >= r.y - 8.0 && mid_y <= r.y + r.height + 8.0)
            .map_or(mid_y, |r| {
                if end.pos.y >= start.pos.y {
                    r.y + r.height + 20.0
                } else {
                    r.y - 20.0
                }
            });
        vec![
            start.pos,
            s1,
            Vec2::new(s1.x, bypass_y),
            Vec2::new(e1.x, bypass_y),
            e1,
            end.pos,
        ]
    } else {
        let mid_x = (start.pos.x + end.pos.x) * 0.5;
        let bypass_x = start
            .target_rect
            .filter(|r| mid_x >= r.x - 8.0 && mid_x <= r.x + r.width + 8.0)
            .map_or(mid_x, |r| {
                if end.pos.x >= start.pos.x {
                    r.x + r.width + 20.0
                } else {
                    r.x - 20.0
                }
            });
        vec![
            start.pos,
            s1,
            Vec2::new(bypass_x, s1.y),
            Vec2::new(bypass_x, e1.y),
            e1,
            end.pos,
        ]
    }
}

fn simplify_polyline(raw: &[Vec2]) -> Vec<Vec2> {
    let mut out: Vec<Vec2> = Vec::with_capacity(raw.len());
    for &pt in raw {
        if out
            .last()
            .is_some_and(|prev| (*prev - pt).length_sq() < 0.25)
        {
            continue;
        }
        if out.len() >= 2
            && let (Some(&a), Some(&b)) = (out.get(out.len() - 2), out.last())
            && is_collinear(a, b, pt)
        {
            out.pop();
        }
        out.push(pt);
    }
    if out.len() < 2
        && let (Some(&first), Some(&last)) = (raw.first(), raw.last())
    {
        return vec![first, last];
    }
    out
}

fn is_collinear(a: Vec2, b: Vec2, c: Vec2) -> bool {
    let ab = b - a;
    let bc = c - b;
    let cross = (ab.x * bc.y - ab.y * bc.x).abs();
    let dot = ab.x * bc.x + ab.y * bc.y;
    cross < 1e-3 && dot >= 0.0
}

fn anchor_outward_normal(anchor: Vec2) -> Vec2 {
    let d_left = anchor.x;
    let d_right = 1.0 - anchor.x;
    let d_top = anchor.y;
    let d_bottom = 1.0 - anchor.y;
    let min_d = d_left.min(d_right).min(d_top).min(d_bottom);
    if (min_d - d_left).abs() < 1e-6 {
        Vec2::new(-1.0, 0.0)
    } else if (min_d - d_right).abs() < 1e-6 {
        Vec2::new(1.0, 0.0)
    } else if (min_d - d_top).abs() < 1e-6 {
        Vec2::new(0.0, -1.0)
    } else {
        Vec2::new(0.0, 1.0)
    }
}

fn dominant_cardinal(v: Vec2) -> Vec2 {
    if v.x.abs() >= v.y.abs() {
        Vec2::new(if v.x >= 0.0 { 1.0 } else { -1.0 }, 0.0)
    } else {
        Vec2::new(0.0, if v.y >= 0.0 { 1.0 } else { -1.0 })
    }
}

fn snap_cardinal(v: Vec2) -> Vec2 {
    dominant_cardinal(v)
}

fn segment_unit(a: Option<Vec2>, b: Option<Vec2>, fallback: Vec2) -> Vec2 {
    if let (Some(p0), Some(p1)) = (a, b) {
        let d = p1 - p0;
        let len = d.length_sq().sqrt();
        if len > 1e-4 {
            return d.scale(1.0 / len);
        }
    }
    fallback
}
