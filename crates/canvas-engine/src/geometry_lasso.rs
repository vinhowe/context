//! Polygon & freehand lasso intersection primitives used by `geometry.rs`.

use super::{node_local_to_world, rect_center, world_to_node_local};
use canvas_math::{Rect, Vec2};
use canvas_schema::InkStroke;

pub(super) fn polygon_hits_ink(stroke: &InkStroke, poly: &[Vec2]) -> bool {
    let mut prev = stroke.origin;
    if point_in_polygon(prev, poly) {
        return true;
    }
    for pt in &stroke.points {
        let next = Vec2::new(prev.x + f64::from(pt.dx), prev.y + f64::from(pt.dy));
        if point_in_polygon(next, poly) || segment_intersects_polygon(prev, next, poly) {
            return true;
        }
        prev = next;
    }
    false
}

pub(super) fn polygon_hits_polyline(points: &[Vec2], poly: &[Vec2]) -> bool {
    for &pt in points {
        if point_in_polygon(pt, poly) {
            return true;
        }
    }
    for win in points.windows(2) {
        if let [a, b] = *win
            && segment_intersects_polygon(a, b, poly)
        {
            return true;
        }
    }
    false
}

pub(super) fn polygon_hits_rect(b: Rect, rot: f64, poly: &[Vec2]) -> bool {
    let corners = [
        node_local_to_world(Vec2::new(0.0, 0.0), b, rot),
        node_local_to_world(Vec2::new(b.width, 0.0), b, rot),
        node_local_to_world(Vec2::new(b.width, b.height), b, rot),
        node_local_to_world(Vec2::new(0.0, b.height), b, rot),
    ];
    if point_in_polygon(rect_center(b), poly) || corners.iter().any(|&c| point_in_polygon(c, poly))
    {
        return true;
    }
    for &p in poly {
        let local = world_to_node_local(p, b, rot);
        if local.x >= 0.0 && local.x <= b.width && local.y >= 0.0 && local.y <= b.height {
            return true;
        }
    }
    let [c0, c1, c2, c3] = corners;
    let edges = [(c0, c1), (c1, c2), (c2, c3), (c3, c0)];
    edges
        .into_iter()
        .any(|(a, c)| segment_intersects_polygon(a, c, poly))
}

pub(super) fn polygon_crosses_rect_border(b: Rect, poly: &[Vec2]) -> bool {
    let corners = [
        Vec2::new(b.x, b.y),
        Vec2::new(b.x + b.width, b.y),
        Vec2::new(b.x + b.width, b.y + b.height),
        Vec2::new(b.x, b.y + b.height),
    ];
    if corners.iter().any(|&c| point_in_polygon(c, poly)) {
        return true;
    }
    let [c0, c1, c2, c3] = corners;
    let edges = [(c0, c1), (c1, c2), (c2, c3), (c3, c0)];
    edges
        .into_iter()
        .any(|(a, c)| segment_intersects_polygon(a, c, poly))
}

/// Ray-casting point-in-polygon check (handles concave freehand loops cleanly).
#[must_use]
pub fn point_in_polygon(p: Vec2, poly: &[Vec2]) -> bool {
    let Some(&last_init) = poly.last() else {
        return false;
    };
    let mut inside = false;
    let mut j_pt = last_init;
    for &i_pt in poly {
        let crosses_y = (i_pt.y > p.y) != (j_pt.y > p.y);
        if crosses_y {
            let denom = j_pt.y - i_pt.y;
            if denom.abs() > 1e-9 {
                let x_hit = (j_pt.x - i_pt.x) * (p.y - i_pt.y) / denom + i_pt.x;
                if p.x < x_hit {
                    inside = !inside;
                }
            }
        }
        j_pt = i_pt;
    }
    inside
}

fn segment_intersects_polygon(a: Vec2, b: Vec2, poly: &[Vec2]) -> bool {
    let Some(&last_init) = poly.last() else {
        return false;
    };
    let mut prev = last_init;
    for &cur in poly {
        if segments_intersect(a, b, prev, cur) {
            return true;
        }
        prev = cur;
    }
    false
}

pub(crate) fn segments_intersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2) -> bool {
    let o1 = orient(a, b, c);
    let o2 = orient(a, b, d);
    let o3 = orient(c, d, a);
    let o4 = orient(c, d, b);
    (o1 * o2 < 0.0) && (o3 * o4 < 0.0)
}

fn orient(a: Vec2, b: Vec2, c: Vec2) -> f64 {
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}
