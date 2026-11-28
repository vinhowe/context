//! Canonical single-source-of-truth geometry, hit-testing, and rigid/affine transforms for every `NodeKind`.
//!
//! All subsystems (`resolve.rs`, `select.rs`, `editing.rs`, `lib.rs`) delegate to this module so
//! node kinds (Card, Loose Text, Ink, and future Frames/Connectors) never diverge on bounds,
//! hit-testing, translation, scaling, or rigid rotation.

use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{InkStroke, Node, NodeId, NodeKind, TextSizing};
use canvas_sync::{BoardDoc, TextCrdt};

#[must_use]
pub fn rect_center(r: Rect) -> Vec2 {
    Vec2::new(r.x + r.width * 0.5, r.y + r.height * 0.5)
}

#[must_use]
pub fn rotate_vec(v: Vec2, rad: f64) -> Vec2 {
    if rad.abs() < 1e-9 {
        return v;
    }
    let (s, c) = rad.sin_cos();
    Vec2::new(v.x * c - v.y * s, v.x * s + v.y * c)
}

/// Compute rotated local-space coordinates of `world` relative to `bounds` center.
#[must_use]
pub fn world_to_node_local(world: Vec2, bounds: Rect, rotation_rad: f64) -> Vec2 {
    let center = rect_center(bounds);
    let rel = world - center;
    let rotated = rotate_vec(rel, -rotation_rad);
    Vec2::new(
        rotated.x + bounds.width * 0.5,
        rotated.y + bounds.height * 0.5,
    )
}

/// Transform a point from a node's local box `(0..w, 0..h)` into world space.
#[must_use]
pub fn node_local_to_world(local: Vec2, bounds: Rect, rotation_rad: f64) -> Vec2 {
    let center = rect_center(bounds);
    let rel = Vec2::new(local.x - bounds.width * 0.5, local.y - bounds.height * 0.5);
    center + rotate_vec(rel, rotation_rad)
}

/// Effective visual world bounds of `node`, matching rendered `AutoHeight` / `AutoWidth` cards.
#[must_use]
pub fn effective_node_bounds(text: &impl TextCrdt, node: &Node) -> Rect {
    let NodeKind::Card {
        text_key, style, ..
    } = &node.kind
    else {
        return node.bounds;
    };
    if style.sizing == TextSizing::Fixed {
        return node.bounds;
    }
    let body = text.get_text(text_key);
    let layout = canvas_layout::layout_card_styled(&body, node.bounds.width, style);
    Rect::new(
        node.bounds.x,
        node.bounds.y,
        node.bounds.width.max(layout.size_width),
        node.bounds.height.max(layout.size_height),
    )
}

/// Effective visual rotation of `node` (ink bakes rotation rigidly into vertices, so its box rotation is 0).
#[must_use]
pub const fn effective_node_rotation(node: &Node) -> f64 {
    match node.kind {
        NodeKind::Ink(_) => 0.0,
        NodeKind::Card { .. } | NodeKind::Media { .. } | NodeKind::Widget { .. } => {
            node.rotation_rad
        }
    }
}

/// Axis-aligned bounding box of a rotated rectangle in world space.
#[must_use]
pub fn rotated_rect_aabb(b: Rect, rotation_rad: f64) -> Rect {
    if rotation_rad.abs() < 1e-6 {
        return b;
    }
    let corners = [
        node_local_to_world(Vec2::new(0.0, 0.0), b, rotation_rad),
        node_local_to_world(Vec2::new(b.width, 0.0), b, rotation_rad),
        node_local_to_world(Vec2::new(b.width, b.height), b, rotation_rad),
        node_local_to_world(Vec2::new(0.0, b.height), b, rotation_rad),
    ];
    let min_x = corners.iter().map(|c| c.x).fold(f64::INFINITY, f64::min);
    let min_y = corners.iter().map(|c| c.y).fold(f64::INFINITY, f64::min);
    let max_x = corners
        .iter()
        .map(|c| c.x)
        .fold(f64::NEG_INFINITY, f64::max);
    let max_y = corners
        .iter()
        .map(|c| c.y)
        .fold(f64::NEG_INFINITY, f64::max);
    Rect::new(
        min_x,
        min_y,
        (max_x - min_x).max(1.0),
        (max_y - min_y).max(1.0),
    )
}

#[must_use]
pub fn node_world_aabb(node: &Node, text: &impl TextCrdt) -> Rect {
    rotated_rect_aabb(
        effective_node_bounds(text, node),
        effective_node_rotation(node),
    )
}

#[must_use]
pub fn union_node_aabbs<'a>(
    nodes: impl Iterator<Item = &'a Node>,
    text: &impl TextCrdt,
) -> Option<Rect> {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut any = false;
    for node in nodes {
        let r = node_world_aabb(node, text);
        min_x = min_x.min(r.x);
        min_y = min_y.min(r.y);
        max_x = max_x.max(r.x + r.width);
        max_y = max_y.max(r.y + r.height);
        any = true;
    }
    any.then(|| {
        Rect::new(
            min_x,
            min_y,
            (max_x - min_x).max(1.0),
            (max_y - min_y).max(1.0),
        )
    })
}

/// Hit-test top-most node under `world` (rotated box for cards/media; polyline distance for ink).
#[must_use]
pub fn hit_test_node(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    world: Vec2,
    zoom: f64,
) -> Option<NodeId> {
    let tol = 7.0 / Camera::clamped_zoom(zoom);
    let mut nodes: Vec<&Node> = doc.nodes.values().collect();
    nodes.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));
    for node in nodes.into_iter().rev() {
        if node_contains_world(node, text, world, tol) {
            return Some(node.id.clone());
        }
    }
    None
}

fn node_contains_world(node: &Node, text: &impl TextCrdt, world: Vec2, tol: f64) -> bool {
    match &node.kind {
        NodeKind::Ink(stroke) => ink_near_point(stroke, world, tol),
        NodeKind::Card { .. } | NodeKind::Media { .. } | NodeKind::Widget { .. } => {
            let bounds = effective_node_bounds(text, node);
            let local = world_to_node_local(world, bounds, node.rotation_rad);
            let pad = tol.min(6.0);
            local.x >= -pad
                && local.x <= bounds.width + pad
                && local.y >= -pad
                && local.y <= bounds.height + pad
        }
    }
}

fn ink_near_point(stroke: &InkStroke, target: Vec2, tol: f64) -> bool {
    let r = (f64::from(stroke.base_width) * 0.5 + tol).max(tol);
    let r2 = r * r;
    let mut prev = stroke.origin;
    if (target - prev).length_sq() <= r2 {
        return true;
    }
    for pt in &stroke.points {
        let next = Vec2::new(prev.x + f64::from(pt.dx), prev.y + f64::from(pt.dy));
        if seg_dist_sq(target, prev, next) <= r2 {
            return true;
        }
        prev = next;
    }
    false
}

fn seg_dist_sq(p: Vec2, a: Vec2, b: Vec2) -> f64 {
    let ab = b - a;
    let len_sq = ab.length_sq();
    if len_sq < 1e-9 {
        return (p - a).length_sq();
    }
    let t = ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / len_sq;
    let proj = a + ab.scale(t.clamp(0.0, 1.0));
    (p - proj).length_sq()
}

/// Translate any node cleanly (bounds + ink origin together).
pub fn translate_node(node: &mut Node, delta: Vec2) {
    node.bounds = Rect::new(
        node.bounds.x + delta.x,
        node.bounds.y + delta.y,
        node.bounds.width,
        node.bounds.height,
    );
    if let NodeKind::Ink(stroke) = &mut node.kind {
        stroke.origin = Vec2::new(stroke.origin.x + delta.x, stroke.origin.y + delta.y);
    }
}

/// Scale an ink stroke proportionally from `old` bounds into `new` bounds.
#[allow(clippy::cast_possible_truncation)]
pub fn scale_ink_in_bounds(stroke: &mut InkStroke, old: Rect, new: Rect) {
    let sx = if old.width > 1e-4 {
        new.width / old.width
    } else {
        1.0
    };
    let sy = if old.height > 1e-4 {
        new.height / old.height
    } else {
        1.0
    };
    stroke.origin = Vec2::new(
        new.x + (stroke.origin.x - old.x) * sx,
        new.y + (stroke.origin.y - old.y) * sy,
    );
    let (horiz_scale, vert_scale) = (sx as f32, sy as f32);
    for pt in &mut stroke.points {
        pt.dx *= horiz_scale;
        pt.dy *= vert_scale;
    }
}

/// Rigidly rotate every world vertex of an ink stroke around `pivot` by `delta_rad`.
#[allow(clippy::cast_possible_truncation)]
pub fn rotate_ink_around_pivot(stroke: &mut InkStroke, pivot: Vec2, delta_rad: f64) {
    let new_origin = pivot + rotate_vec(stroke.origin - pivot, delta_rad);
    let mut orig_cur = stroke.origin;
    let mut prev_rot = new_origin;
    stroke.origin = new_origin;
    for pt in &mut stroke.points {
        orig_cur = Vec2::new(orig_cur.x + f64::from(pt.dx), orig_cur.y + f64::from(pt.dy));
        let rot_cur = pivot + rotate_vec(orig_cur - pivot, delta_rad);
        let step = rot_cur - prev_rot;
        pt.dx = step.x as f32;
        pt.dy = step.y as f32;
        prev_rot = Vec2::new(prev_rot.x + f64::from(pt.dx), prev_rot.y + f64::from(pt.dy));
    }
}

/// Rotate any node rigidly around `pivot` by `delta_rad` (updating ink vertices directly).
pub fn rotate_node_around(
    node: &mut Node,
    orig: &Node,
    text: &impl TextCrdt,
    pivot: Vec2,
    delta_rad: f64,
) {
    if let NodeKind::Ink(stroke) = &mut node.kind {
        rotate_ink_around_pivot(stroke, pivot, delta_rad);
        node.bounds = crate::ink::stroke_bounds(stroke);
        node.rotation_rad = 0.0;
    } else {
        let eff = effective_node_bounds(text, orig);
        let center = rect_center(eff);
        let next_center = pivot + rotate_vec(center - pivot, delta_rad);
        node.bounds = Rect::new(
            next_center.x - eff.width * 0.5,
            next_center.y - eff.height * 0.5,
            eff.width,
            eff.height,
        );
        node.rotation_rad = orig.rotation_rad + delta_rad;
    }
}
