//! Canonical single-source-of-truth geometry, hierarchy, hit-testing, lasso intersection,
//! and rigid/affine transforms for every `NodeKind`.
//!
//! All subsystems (`resolve.rs`, `select.rs`, `editing.rs`, `connector.rs`, `lib.rs`) delegate
//! here so Card, Loose Text, Ink, Group, Section, and Connector never diverge.

use crate::connector::{connector_bounds, connector_near_point, route_connector};
use crate::layout_cache::LayoutRuntime;
use canvas_layout::CardLayout;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{
    CardChrome, CardStyle, ConnectorEndpoint, InkStroke, Node, NodeId, NodeKind, TextSizing,
};
use canvas_sync::{BoardDoc, TextCrdt};
use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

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
    let title_len = match &node.kind {
        NodeKind::Section { title, .. } => title.chars().count().clamp(6, 36),
        _ => 7,
    };
    #[expect(clippy::cast_precision_loss, reason = "title char count to f64 width")]
    let est_w = (title_len as f64 * 8.2 + 24.0).min(node.bounds.width.max(120.0));
    Rect::new(
        node.bounds.x,
        node.bounds.y - SECTION_HEADER_HEIGHT - SECTION_HEADER_GAP,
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
pub fn effective_node_bounds(doc: &BoardDoc, text: &impl TextCrdt, node: &Node) -> Rect {
    effective_node_bounds_with_layout(doc, text, node, None)
}

#[must_use]
pub(crate) fn effective_node_bounds_with_layout(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    node: &Node,
    layout: Option<LayoutHook<'_>>,
) -> Rect {
    effective_node_bounds_depth(doc, text, node, 0, layout)
}

fn effective_node_bounds_depth(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    node: &Node,
    depth: usize,
    layout: Option<LayoutHook<'_>>,
) -> Rect {
    if depth >= MAX_HIERARCHY_DEPTH {
        return node.bounds;
    }
    match &node.kind {
        NodeKind::Card {
            text_key, style, ..
        } => {
            if style.sizing == TextSizing::Fixed {
                return node.bounds;
            }
            let body = text.get_text(text_key);
            let laid = layout_card_cached(&body, node.bounds.width, style, layout);
            let (w, h) = effective_card_size(node.bounds, *style, &laid);
            Rect::new(node.bounds.x, node.bounds.y, w, h)
        }
        NodeKind::Group => {
            let children: Vec<&Node> = doc
                .nodes
                .values()
                .filter(|n| n.parent.as_ref() == Some(&node.id))
                .collect();
            if children.is_empty() {
                return node.bounds;
            }
            let mut min_x = f64::INFINITY;
            let mut min_y = f64::INFINITY;
            let mut max_x = f64::NEG_INFINITY;
            let mut max_y = f64::NEG_INFINITY;
            for child in children {
                let b = effective_node_bounds_depth(doc, text, child, depth + 1, layout);
                let r = rotated_rect_aabb(b, effective_node_rotation(child));
                min_x = min_x.min(r.x);
                min_y = min_y.min(r.y);
                max_x = max_x.max(r.x + r.width);
                max_y = max_y.max(r.y + r.height);
            }
            Rect::new(
                min_x,
                min_y,
                (max_x - min_x).max(1.0),
                (max_y - min_y).max(1.0),
            )
        }
        NodeKind::Connector { .. } => connector_bounds(doc, text, node),
        NodeKind::Ink(_)
        | NodeKind::Section { .. }
        | NodeKind::Media { .. }
        | NodeKind::Widget { .. } => node.bounds,
    }
}

/// Effective visual rotation of `node` (Ink, Group, Section, and Connector boxes stay axis-aligned).
#[must_use]
pub const fn effective_node_rotation(node: &Node) -> f64 {
    match node.kind {
        NodeKind::Ink(_)
        | NodeKind::Group
        | NodeKind::Section { .. }
        | NodeKind::Connector { .. } => 0.0,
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
pub fn node_world_aabb(doc: &BoardDoc, node: &Node, text: &impl TextCrdt) -> Rect {
    node_world_aabb_with_layout(doc, node, text, None)
}

#[must_use]
pub(crate) fn node_world_aabb_with_layout(
    doc: &BoardDoc,
    node: &Node,
    text: &impl TextCrdt,
    layout: Option<LayoutHook<'_>>,
) -> Rect {
    rotated_rect_aabb(
        effective_node_bounds_with_layout(doc, text, node, layout),
        effective_node_rotation(node),
    )
}

#[must_use]
pub fn union_node_aabbs<'a>(
    doc: &BoardDoc,
    nodes: impl Iterator<Item = &'a Node>,
    text: &impl TextCrdt,
) -> Option<Rect> {
    union_node_aabbs_with_layout(doc, nodes, text, None)
}

#[must_use]
pub(crate) fn union_node_aabbs_with_layout<'a>(
    doc: &BoardDoc,
    nodes: impl Iterator<Item = &'a Node>,
    text: &impl TextCrdt,
    layout: Option<LayoutHook<'_>>,
) -> Option<Rect> {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut any = false;
    for node in nodes {
        let r = node_world_aabb_with_layout(doc, node, text, layout);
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

/// True if `section_id` currently owns at least one child node.
#[must_use]
pub fn section_has_children(doc: &BoardDoc, section_id: &NodeId) -> bool {
    doc.nodes
        .values()
        .any(|n| n.parent.as_ref() == Some(section_id))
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

fn sorted_nodes_asc(doc: &BoardDoc) -> Vec<&Node> {
    let mut nodes: Vec<&Node> = doc.nodes.values().collect();
    nodes.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));
    nodes
}

fn hit_section_header(nodes: &[&Node], world: Vec2) -> Option<NodeId> {
    nodes.iter().rev().find_map(|n| {
        (matches!(n.kind, NodeKind::Section { .. }) && section_header_rect(n).contains_point(world))
            .then(|| n.id.clone())
    })
}

fn hit_unlocked_content(
    doc: &BoardDoc,
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    nodes: &[&Node],
    world: Vec2,
    tol: f64,
) -> Option<NodeId> {
    nodes
        .iter()
        .rev()
        .find(|n| {
            !n.is_locked()
                && !matches!(n.kind, NodeKind::Group | NodeKind::Section { .. })
                && node_contains_world(doc, n, text_and_layout, world, tol)
        })
        .map(|n| n.id.clone())
}

fn hit_locked_media(
    doc: &BoardDoc,
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    nodes: &[&Node],
    world: Vec2,
    tol: f64,
) -> Option<NodeId> {
    nodes
        .iter()
        .rev()
        .find(|n| {
            n.is_locked()
                && matches!(n.kind, NodeKind::Media { .. })
                && node_contains_world(doc, n, text_and_layout, world, tol)
        })
        .map(|n| n.id.clone())
}

/// Hit-test the top-most directly selectable target under `world` bypassing all `NodeKind::Group` wrappers:
/// 1) Section title pills, 2) Content nodes (Cards, Ink, Connectors, Media, Widgets),
/// 3) Section border edges, or Section interior only when the Section is empty (Figma rule so
///    dragging empty space inside a populated Section starts a marquee selection).
#[must_use]
pub(crate) fn hit_test_deep_node_with_layout(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    world: Vec2,
    zoom: f64,
    layout: Option<LayoutHook<'_>>,
) -> Option<NodeId> {
    let tol = 7.0 / Camera::clamped_zoom(zoom);
    let nodes = sorted_nodes_asc(doc);

    // 1. Section & widget header pills take priority so users can always grab/drag cleanly.
    if let Some(id) = hit_section_header(&nodes, world)
        .or_else(|| crate::widget_header::hit_widget_header_drag_nodes(&nodes, world, zoom))
    {
        return Some(id);
    }

    // 2. Non-Section, non-Group content nodes (Cards, Ink, Connectors, Media, Widgets).
    if let Some(id) = hit_unlocked_content(doc, (text, layout), &nodes, world, tol) {
        return Some(id);
    }

    // 3. Section border edges always hit; empty Section interior hits so empty sections are easy to select.
    let border_band = (8.0 / Camera::clamped_zoom(zoom)).max(tol);
    for node in nodes.iter().rev() {
        if matches!(node.kind, NodeKind::Section { .. })
            && (point_near_rect_border(node.bounds, world, border_band)
                || (!section_has_children(doc, &node.id) && node.bounds.contains_point(world)))
        {
            return Some(node.id.clone());
        }
    }
    None
}

/// Hit-test top-most selectable node under `world`:
/// 1) Section title pills, 2) Content nodes (resolved to outer `Group` unless drilled in),
/// 3) Section border edges, or Section interior only when the Section is empty (Figma rule so
///    dragging empty space inside a populated Section starts a marquee selection).
#[must_use]
pub(crate) fn hit_test_node_with_layout(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    world: Vec2,
    view: (f64, Option<&NodeId>),
    layout: Option<LayoutHook<'_>>,
) -> Option<NodeId> {
    let (zoom, entered_group) = view;
    hit_test_deep_node_with_layout(doc, text, world, zoom, layout)
        .map(|id| selectable_unit_for(doc, &id, entered_group))
}

/// Hit-test the exact leaf node under `world` ignoring group aggregation (used for double-click drill-in / card edit).
#[must_use]
pub fn hit_test_leaf_node(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    world: Vec2,
    zoom: f64,
) -> Option<NodeId> {
    hit_test_leaf_node_with_layout(doc, text, world, zoom, None)
}

#[must_use]
pub(crate) fn hit_test_leaf_node_with_layout(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    world: Vec2,
    zoom: f64,
    layout: Option<LayoutHook<'_>>,
) -> Option<NodeId> {
    let tol = 7.0 / Camera::clamped_zoom(zoom);
    let mut nodes: Vec<&Node> = doc.nodes.values().collect();
    nodes.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));

    for node in nodes.iter().rev() {
        if matches!(node.kind, NodeKind::Section { .. })
            && section_header_rect(node).contains_point(world)
        {
            return Some(node.id.clone());
        }
    }
    for node in nodes.iter().rev() {
        if node.is_locked() || matches!(node.kind, NodeKind::Group | NodeKind::Section { .. }) {
            continue;
        }
        if node_contains_world(doc, node, (text, layout), world, tol) {
            return Some(node.id.clone());
        }
    }
    for node in nodes.iter().rev() {
        if matches!(node.kind, NodeKind::Section { .. }) && node.bounds.contains_point(world) {
            return Some(node.id.clone());
        }
    }
    None
}

/// Single-precedence hit-test for context menus:
/// 1) Section title pills (via `selectable_unit_for`),
/// 2) Unlocked non-Section content nodes (via `selectable_unit_for`),
/// 3) Section border edges (via `selectable_unit_for`), or inside empty Section interior:
///    locked `Media` first, else empty Section (via `selectable_unit_for`),
/// 4) Locked `Media` directly (outside Sections, since `frame.rs` always renders non-Sections above Sections).
#[must_use]
pub(crate) fn hit_test_context_menu_node_with_layout(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    world: Vec2,
    view: (f64, Option<&NodeId>),
    layout: Option<LayoutHook<'_>>,
) -> Option<NodeId> {
    let (zoom, entered_group) = view;
    let tol = 7.0 / Camera::clamped_zoom(zoom);
    let nodes = sorted_nodes_asc(doc);

    if let Some(id) = hit_section_header(&nodes, world)
        .or_else(|| crate::widget_header::hit_widget_header_drag_nodes(&nodes, world, zoom))
    {
        return Some(selectable_unit_for(doc, &id, entered_group));
    }
    if let Some(id) = hit_unlocked_content(doc, (text, layout), &nodes, world, tol) {
        return Some(selectable_unit_for(doc, &id, entered_group));
    }

    let border_band = (8.0 / Camera::clamped_zoom(zoom)).max(tol);
    for node in nodes.iter().rev() {
        if !matches!(node.kind, NodeKind::Section { .. }) {
            continue;
        }
        if point_near_rect_border(node.bounds, world, border_band) {
            return Some(selectable_unit_for(doc, &node.id, entered_group));
        }
        if !section_has_children(doc, &node.id) && node.bounds.contains_point(world) {
            return Some(
                hit_locked_media(doc, (text, layout), &nodes, world, tol)
                    .unwrap_or_else(|| selectable_unit_for(doc, &node.id, entered_group)),
            );
        }
    }

    hit_locked_media(doc, (text, layout), &nodes, world, tol)
}

/// Find top-most `NodeKind::Section` containing `world` (excluding any IDs in `exclude`).
#[must_use]
pub fn section_at_point(doc: &BoardDoc, world: Vec2, exclude: &BTreeSet<NodeId>) -> Option<NodeId> {
    let mut sections: Vec<&Node> = doc
        .nodes
        .values()
        .filter(|n| matches!(n.kind, NodeKind::Section { .. }) && !exclude.contains(&n.id))
        .collect();
    sections.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));
    sections
        .into_iter()
        .rev()
        .find(|s| s.bounds.contains_point(world))
        .map(|s| s.id.clone())
}

fn node_contains_world(
    doc: &BoardDoc,
    node: &Node,
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    world: Vec2,
    tol: f64,
) -> bool {
    let (text, layout) = text_and_layout;
    match &node.kind {
        NodeKind::Ink(stroke) => ink_near_point(stroke, world, tol),
        NodeKind::Connector { .. } => connector_near_point(doc, text, node, world, tol),
        NodeKind::Group => false,
        NodeKind::Card { .. }
        | NodeKind::Section { .. }
        | NodeKind::Media { .. }
        | NodeKind::Widget { .. } => {
            let bounds = effective_node_bounds_with_layout(doc, text, node, layout);
            let local = world_to_node_local(world, bounds, effective_node_rotation(node));
            let pad = tol.min(6.0);
            local.x >= -pad
                && local.x <= bounds.width + pad
                && local.y >= -pad
                && local.y <= bounds.height + pad
        }
    }
}

/// Freehand Lasso intersection test against any node kind (sampled ink vertices, routed connector segments,
/// card boxes, and section headers/borders — skipping pure interior-only lasso inside a Section).
#[must_use]
pub(crate) fn polygon_intersects_node_with_layout(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    node: &Node,
    poly: &[Vec2],
    layout: Option<LayoutHook<'_>>,
) -> bool {
    if poly.len() < 3 {
        return false;
    }
    match &node.kind {
        NodeKind::Group => false,
        NodeKind::Ink(stroke) => polygon_hits_ink(stroke, poly),
        NodeKind::Connector { .. } => route_connector(doc, text, node)
            .is_some_and(|route| polygon_hits_polyline(&route.points, poly)),
        NodeKind::Section { .. } => {
            polygon_hits_rect(section_header_rect(node), 0.0, poly)
                || polygon_crosses_rect_border(node.bounds, poly)
        }
        NodeKind::Card { .. } | NodeKind::Media { .. } | NodeKind::Widget { .. } => {
            let b = effective_node_bounds_with_layout(doc, text, node, layout);
            polygon_hits_rect(b, effective_node_rotation(node), poly)
        }
    }
}

fn polygon_hits_ink(stroke: &InkStroke, poly: &[Vec2]) -> bool {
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

fn polygon_hits_polyline(points: &[Vec2], poly: &[Vec2]) -> bool {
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

fn polygon_hits_rect(b: Rect, rot: f64, poly: &[Vec2]) -> bool {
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

fn polygon_crosses_rect_border(b: Rect, poly: &[Vec2]) -> bool {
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

fn segments_intersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2) -> bool {
    let o1 = orient(a, b, c);
    let o2 = orient(a, b, d);
    let o3 = orient(c, d, a);
    let o4 = orient(c, d, b);
    (o1 * o2 < 0.0) && (o3 * o4 < 0.0)
}

fn orient(a: Vec2, b: Vec2, c: Vec2) -> f64 {
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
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

#[must_use]
pub fn seg_dist_sq(p: Vec2, a: Vec2, b: Vec2) -> f64 {
    let ab = b - a;
    let len_sq = ab.length_sq();
    if len_sq < 1e-9 {
        return (p - a).length_sq();
    }
    let t = ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / len_sq;
    let proj = a + ab.scale(t.clamp(0.0, 1.0));
    (p - proj).length_sq()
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

/// Rotate any node rigidly around `pivot` by `delta_rad` (updating ink/connector free points directly).
pub(crate) fn rotate_node_around_with_layout(
    doc: &BoardDoc,
    node: &mut Node,
    orig: &Node,
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    rot: (Vec2, f64),
) {
    let (text, layout) = text_and_layout;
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
        NodeKind::Group | NodeKind::Section { .. } => {
            let eff = effective_node_bounds_with_layout(doc, text, orig, layout);
            let center = rect_center(eff);
            let next_center = pivot + rotate_vec(center - pivot, delta_rad);
            node.bounds = Rect::new(
                next_center.x - eff.width * 0.5,
                next_center.y - eff.height * 0.5,
                eff.width,
                eff.height,
            );
            node.rotation_rad = 0.0;
        }
        NodeKind::Card { .. } | NodeKind::Media { .. } | NodeKind::Widget { .. } => {
            let eff = effective_node_bounds_with_layout(doc, text, orig, layout);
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
}
