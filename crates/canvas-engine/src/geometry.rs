//! Canonical single-source-of-truth geometry, hierarchy, hit-testing, lasso intersection,
//! and rigid/affine transforms for every `NodeKind`.
//!
//! All subsystems (`resolve.rs`, `select.rs`, `editing.rs`, `connector.rs`, `lib.rs`) delegate
//! here so Card, Loose Text, Ink, Group, Section, and Connector never diverge.

use crate::layout_cache::LayoutRuntime;
use crate::scene::EffectiveScene;
use canvas_layout::CardLayout;
use canvas_math::{Rect, Vec2};
use canvas_schema::{
    CardChrome, CardStyle, ConnectorEndpoint, InkStroke, Node, NodeId, NodeKind, TextSizing,
};
use canvas_sync::{BoardDoc, TextCrdt};
use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

pub(crate) use crate::hit_test::{
    hit_test_candidates_with_layout, hit_test_context_menu_node_with_layout,
    hit_test_deep_node_with_layout, hit_test_leaf_node_with_layout, hit_test_node_with_layout,
    polygon_aabb, polygon_intersects_node_with_layout, segments_intersect,
};
pub use crate::hit_test::{section_at_point, seg_dist_sq};

pub(crate) type LayoutHook<'a> = (&'a Mutex<LayoutRuntime>, u64);

#[must_use]
pub(crate) fn layout_card_cached(
    text: &str,
    width: f64,
    style: &CardStyle,
    layout: Option<LayoutHook<'_>>,
) -> Arc<CardLayout> {
    if let Some((rt, font_gen)) = layout
        && let Ok(mut guard) = rt.lock()
    {
        return guard.layout_card(text, width, style, font_gen);
    }
    Arc::new(canvas_layout::layout_card_styled(text, width, style))
}

const MAX_HIERARCHY_DEPTH: usize = 32;
pub const SECTION_HEADER_HEIGHT: f64 = 28.0;
pub const SECTION_HEADER_GAP: f64 = 6.0;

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

/// World-space bounding rect of a `FigJam` Section's title pill sitting directly above its top-left edge.
#[must_use]
pub fn section_header_rect(node: &Node) -> Rect {
    section_header_rect_for_bounds(node, node.bounds)
}

#[must_use]
pub(crate) fn section_header_rect_for_bounds(node: &Node, bounds: Rect) -> Rect {
    let title_len = match &node.kind {
        NodeKind::Section { title, .. } => title.chars().count().clamp(6, 36),
        _ => 7,
    };
    #[expect(clippy::cast_precision_loss, reason = "title char count to f64 width")]
    let est_w = (title_len as f64 * 8.2 + 24.0).min(bounds.width.max(120.0));
    Rect::new(
        bounds.x,
        bounds.y - SECTION_HEADER_HEIGHT - SECTION_HEADER_GAP,
        est_w,
        SECTION_HEADER_HEIGHT,
    )
}

/// Collect all transitive descendant node IDs of `root_id` (cycle-safe).
#[must_use]
pub fn descendants_of(doc: &BoardDoc, root_id: &NodeId) -> BTreeSet<NodeId> {
    let mut found = BTreeSet::new();
    let mut frontier = vec![root_id.clone()];
    for _ in 0..MAX_HIERARCHY_DEPTH {
        if frontier.is_empty() {
            break;
        }
        let current_level: BTreeSet<NodeId> = frontier.drain(..).collect();
        for node in doc.nodes.values() {
            if let Some(parent) = &node.parent
                && current_level.contains(parent)
                && found.insert(node.id.clone())
            {
                frontier.push(node.id.clone());
            }
        }
    }
    found
}

/// Return `true` if `candidate` is a descendant of `ancestor` (or equals `ancestor`).
#[must_use]
pub fn is_descendant_or_self(doc: &BoardDoc, candidate: &NodeId, ancestor: &NodeId) -> bool {
    let mut cur = Some(candidate);
    for _ in 0..MAX_HIERARCHY_DEPTH {
        let Some(id) = cur else {
            return false;
        };
        if id == ancestor {
            return true;
        }
        cur = doc.nodes.get(id).and_then(|n| n.parent.as_ref());
    }
    false
}

/// Return the direct parent `NodeId` if `id` is directly owned by a `NodeKind::Group`.
#[must_use]
pub fn direct_group_parent(doc: &BoardDoc, id: &NodeId) -> Option<NodeId> {
    let parent_id = doc.nodes.get(id)?.parent.as_ref()?;
    doc.nodes
        .get(parent_id)
        .is_some_and(|p| matches!(p.kind, NodeKind::Group))
        .then(|| parent_id.clone())
}

/// Walk up `NodeKind::Group` parents until hitting `entered_group` or a non-Group parent (e.g. Section / root).
#[must_use]
pub fn selectable_unit_for(doc: &BoardDoc, id: &NodeId, entered_group: Option<&NodeId>) -> NodeId {
    let mut current = id.clone();
    for _ in 0..MAX_HIERARCHY_DEPTH {
        let Some(parent_id) = doc.nodes.get(&current).and_then(|n| n.parent.as_ref()) else {
            break;
        };
        if entered_group == Some(parent_id) {
            break;
        }
        let is_group = doc
            .nodes
            .get(parent_id)
            .is_some_and(|p| matches!(p.kind, NodeKind::Group));
        if !is_group {
            break;
        }
        current = parent_id.clone();
    }
    current
}

/// Canonical effective `(width, height)` for a Card or Loose Text node given its stored `bounds`
/// and Rust-computed `layout`. Loose text hugs its layout tightly; framed cards preserve manual
/// height/width while expanding to fit content.
#[must_use]
pub fn effective_card_size(bounds: Rect, style: CardStyle, layout: &CardLayout) -> (f64, f64) {
    match style.sizing {
        TextSizing::Fixed => (bounds.width, bounds.height),
        TextSizing::AutoWidth => {
            let h = match style.chrome {
                CardChrome::Loose => layout.size_height,
                CardChrome::Card => bounds.height.max(layout.size_height),
            };
            (layout.size_width, h)
        }
        TextSizing::AutoHeight => {
            let w = bounds.width.max(layout.size_width);
            let h = match style.chrome {
                CardChrome::Loose => layout.size_height,
                CardChrome::Card => bounds.height.max(layout.size_height),
            };
            (w, h)
        }
    }
}

/// Effective visual world bounds of `node` (Card auto-layout, Group dynamic descendant union, Connector route AABB).
#[must_use]
pub(crate) fn effective_node_bounds_with_layout(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    node: &Node,
    layout: Option<LayoutHook<'_>>,
) -> Rect {
    EffectiveScene::durable_with_layout(doc, layout).effective_node_bounds(text, node)
}

/// Effective visual rotation of `node` (Ink, Group, Section, and Connector boxes stay axis-aligned).
#[must_use]
pub const fn effective_node_rotation(node: &Node) -> f64 {
    match node.kind {
        NodeKind::Ink(_)
        | NodeKind::Group
        | NodeKind::Section { .. }
        | NodeKind::Connector { .. }
        | NodeKind::Comment(_) => 0.0,
        NodeKind::Card { .. }
        | NodeKind::Media { .. }
        | NodeKind::Widget { .. }
        | NodeKind::LinkUnfurl { .. } => node.rotation_rad,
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
pub fn node_world_aabb(doc: &BoardDoc, node: &Node, text: &impl TextCrdt) -> Rect {
    EffectiveScene::durable(doc).node_world_aabb(text, node)
}

#[must_use]
pub(crate) fn node_world_aabb_with_layout(
    doc: &BoardDoc,
    node: &Node,
    text: &impl TextCrdt,
    layout: Option<LayoutHook<'_>>,
) -> Rect {
    EffectiveScene::durable_with_layout(doc, layout).node_world_aabb(text, node)
}

#[must_use]
pub(crate) fn union_node_aabbs_with_layout<'a>(
    doc: &BoardDoc,
    nodes: impl Iterator<Item = &'a Node>,
    text: &impl TextCrdt,
    layout: Option<LayoutHook<'_>>,
) -> Option<Rect> {
    EffectiveScene::durable_with_layout(doc, layout).union_node_aabbs(nodes, text)
}

/// True if `section_id` currently owns at least one child node.
#[must_use]
pub fn section_has_children(doc: &BoardDoc, section_id: &NodeId) -> bool {
    doc.nodes
        .values()
        .any(|n| n.parent.as_ref() == Some(section_id))
}

/// Fast O(1) axis-aligned rejection for card hit-testing before reading CRDT text or layout cache.
/// Cards never expand left of `x` or above `y`, while `AutoHeight`/`AutoWidth` may grow rightward
/// (unbreakable lines/math) or downward.
#[must_use]
pub(crate) fn card_may_contain_world(node: &Node, world: Vec2, pad: f64) -> bool {
    let NodeKind::Card { style, .. } = &node.kind else {
        return true;
    };
    if effective_node_rotation(node).abs() >= 1e-6 {
        return true;
    }
    let b = node.bounds;
    if world.x < b.x - pad || world.y < b.y - pad {
        return false;
    }
    match style.sizing {
        canvas_schema::TextSizing::Fixed => {
            world.x <= b.x + b.width + pad && world.y <= b.y + b.height + pad
        }
        canvas_schema::TextSizing::AutoHeight | canvas_schema::TextSizing::AutoWidth => true,
    }
}

/// True if `world` lies within `band` of the 4 border edges of `bounds`.
#[must_use]
pub fn point_near_rect_border(bounds: Rect, world: Vec2, band: f64) -> bool {
    let in_outer = world.x >= bounds.x - band
        && world.x <= bounds.x + bounds.width + band
        && world.y >= bounds.y - band
        && world.y <= bounds.y + bounds.height + band;
    if !in_outer {
        return false;
    }
    let in_strict_inner = world.x > bounds.x + band
        && world.x < bounds.x + bounds.width - band
        && world.y > bounds.y + band
        && world.y < bounds.y + bounds.height - band;
    !in_strict_inner
}

/// Translate any node cleanly (bounds + ink origin + free connector endpoints together).
pub fn translate_node(node: &mut Node, delta: Vec2) {
    node.bounds = Rect::new(
        node.bounds.x + delta.x,
        node.bounds.y + delta.y,
        node.bounds.width,
        node.bounds.height,
    );
    match &mut node.kind {
        NodeKind::Ink(stroke) => {
            stroke.origin = Vec2::new(stroke.origin.x + delta.x, stroke.origin.y + delta.y);
        }
        NodeKind::Connector { start, end, .. } => {
            if let ConnectorEndpoint::Free { pos } = start {
                *pos = *pos + delta;
            }
            if let ConnectorEndpoint::Free { pos } = end {
                *pos = *pos + delta;
            }
        }
        _ => {}
    }
}

/// Scale an ink stroke proportionally from `old` bounds into `new` bounds.
#[expect(clippy::cast_possible_truncation, reason = "ink deltas are f32")]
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
#[expect(clippy::cast_possible_truncation, reason = "ink deltas are f32")]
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

/// Rotate any node rigidly around `pivot` by `delta_rad` using precomputed original effective bounds.
pub(crate) fn rotate_node_with_eff(node: &mut Node, orig: &Node, eff: Rect, rot: (Vec2, f64)) {
    let (pivot, delta_rad) = rot;
    match &mut node.kind {
        NodeKind::Ink(stroke) => {
            rotate_ink_around_pivot(stroke, pivot, delta_rad);
            node.bounds = crate::ink::stroke_bounds(stroke);
            node.rotation_rad = 0.0;
        }
        NodeKind::Connector { start, end, .. } => {
            if let ConnectorEndpoint::Free { pos } = start {
                *pos = pivot + rotate_vec(*pos - pivot, delta_rad);
            }
            if let ConnectorEndpoint::Free { pos } = end {
                *pos = pivot + rotate_vec(*pos - pivot, delta_rad);
            }
            node.rotation_rad = 0.0;
        }
        NodeKind::Group
        | NodeKind::Section { .. }
        | NodeKind::Card { .. }
        | NodeKind::Media { .. }
        | NodeKind::Widget { .. }
        | NodeKind::LinkUnfurl { .. }
        | NodeKind::Comment(_) => {
            let center = rect_center(eff);
            let next_center = pivot + rotate_vec(center - pivot, delta_rad);
            node.bounds = Rect::new(
                next_center.x - eff.width * 0.5,
                next_center.y - eff.height * 0.5,
                eff.width,
                eff.height,
            );
            node.rotation_rad = if matches!(node.kind, NodeKind::Group | NodeKind::Section { .. }) {
                0.0
            } else {
                orig.rotation_rad + delta_rad
            };
        }
    }
}
