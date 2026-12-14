//! Canonical z-ordered hit-testing and polygon/lasso intersection against `BoardDoc` nodes.

use crate::connector::{connector_near_point, route_connector_in_scene};
use crate::geometry::{
    LayoutHook, card_may_contain_world, effective_node_rotation, node_local_to_world,
    point_near_rect_border, rect_center, rotated_rect_aabb, section_has_children,
    section_header_rect, selectable_unit_for, world_to_node_local,
};
use crate::scene::EffectiveScene;
use crate::selection_style::section_nested::SectionHierarchyCache;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{InkStroke, Node, NodeId, NodeKind};
use canvas_sync::{BoardDoc, TextCrdt};
use std::collections::BTreeSet;

fn sorted_nodes_asc(doc: &BoardDoc) -> Vec<&Node> {
    let mut nodes: Vec<&Node> = doc.nodes.values().collect();
    nodes.sort_by(|a, b| a.z_order.cmp(&b.z_order).then_with(|| a.id.0.cmp(&b.id.0)));
    nodes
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
                && !matches!(
                    n.kind,
                    NodeKind::Group | NodeKind::Section { .. } | NodeKind::Comment(_)
                )
                && node_contains_world(doc, n, text_and_layout, world, tol)
                && !crate::selection_style::section_nested::is_node_masked(doc, n)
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
                && !crate::selection_style::section_nested::is_node_masked(doc, n)
        })
        .map(|n| n.id.clone())
}

#[derive(Clone, Copy)]
enum SectionHitRule {
    BorderOrEmpty,
    AnyInterior,
}

#[derive(Clone, Copy)]
enum GroupResolution<'a> {
    Deep,
    Selectable(Option<&'a NodeId>),
}

#[derive(Clone, Copy)]
struct HitTestOpts<'a> {
    section_rule: SectionHitRule,
    include_locked_media: bool,
    resolve_group: GroupResolution<'a>,
    hierarchy: Option<&'a SectionHierarchyCache>,
}

fn hit_test_in_candidates(
    doc: &BoardDoc,
    nodes: &[&Node],
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    world_and_zoom: (Vec2, f64),
    opts: HitTestOpts<'_>,
) -> Option<NodeId> {
    let (world, zoom) = world_and_zoom;
    let tol = 7.0 / Camera::clamped_zoom(zoom);
    let wrap = |id: NodeId| match opts.resolve_group {
        GroupResolution::Selectable(entered_group) => selectable_unit_for(doc, &id, entered_group),
        GroupResolution::Deep => id,
    };

    if let Some(id) = crate::selection_style::section_nested::hit_section_header(doc, nodes, world)
    {
        return Some(wrap(id));
    }
    if let Some(id) = hit_unlocked_content(doc, text_and_layout, nodes, world, tol) {
        return Some(wrap(id));
    }

    let border_band = (8.0 / Camera::clamped_zoom(zoom)).max(tol);
    let ordered_sections = crate::selection_style::section_nested::visible_sections_ordered(
        doc,
        nodes.iter().copied(),
    );
    for node in ordered_sections.into_iter().rev() {
        let is_hidden = matches!(
            node.kind,
            NodeKind::Section {
                is_hidden: true,
                ..
            }
        );
        if is_hidden && node.bounds.contains_point(world) {
            return Some(wrap(node.id.clone()));
        }
        match opts.section_rule {
            SectionHitRule::AnyInterior => {
                if node.bounds.contains_point(world) {
                    return Some(wrap(node.id.clone()));
                }
            }
            SectionHitRule::BorderOrEmpty => {
                if point_near_rect_border(node.bounds, world, border_band) {
                    return Some(wrap(node.id.clone()));
                }
                if node.bounds.contains_point(world)
                    && !opts.hierarchy.map_or_else(
                        || section_has_children(doc, &node.id),
                        |h| h.has_children(&node.id),
                    )
                {
                    if opts.include_locked_media
                        && let Some(id) = hit_locked_media(doc, text_and_layout, nodes, world, tol)
                    {
                        return Some(id);
                    }
                    return Some(wrap(node.id.clone()));
                }
            }
        }
    }

    opts.include_locked_media
        .then(|| hit_locked_media(doc, text_and_layout, nodes, world, tol))
        .flatten()
}

fn hit_test_with_opts(
    doc: &BoardDoc,
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    world: Vec2,
    zoom: f64,
    opts: HitTestOpts<'_>,
) -> Option<NodeId> {
    let nodes = sorted_nodes_asc(doc);
    hit_test_in_candidates(doc, &nodes, text_and_layout, (world, zoom), opts)
}

/// Spatial-indexed hit-test over pre-sorted candidate nodes (same precedence as `hit_test_node_with_layout`).
#[must_use]
pub(crate) fn hit_test_candidates_with_layout(
    doc: &BoardDoc,
    candidates: &[&Node],
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    view: (Vec2, f64, Option<&NodeId>, bool),
    hierarchy: Option<&SectionHierarchyCache>,
) -> Option<NodeId> {
    let (world, zoom, entered_group, deep) = view;
    let resolve_group = if deep {
        GroupResolution::Deep
    } else {
        GroupResolution::Selectable(entered_group)
    };
    let opts = HitTestOpts {
        section_rule: SectionHitRule::BorderOrEmpty,
        include_locked_media: false,
        resolve_group,
        hierarchy,
    };
    hit_test_in_candidates(doc, candidates, text_and_layout, (world, zoom), opts)
}

/// Hit-test the top-most directly selectable target under `world` bypassing all `NodeKind::Group` wrappers.
#[must_use]
pub(crate) fn hit_test_deep_node_with_layout(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    world: Vec2,
    zoom: f64,
    layout: Option<LayoutHook<'_>>,
) -> Option<NodeId> {
    let opts = HitTestOpts {
        section_rule: SectionHitRule::BorderOrEmpty,
        include_locked_media: false,
        resolve_group: GroupResolution::Deep,
        hierarchy: None,
    };
    hit_test_with_opts(doc, (text, layout), world, zoom, opts)
}

/// Hit-test top-most selectable node under `world` (resolved to outer `Group` unless drilled in).
#[must_use]
pub(crate) fn hit_test_node_with_layout(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    world: Vec2,
    view: (f64, Option<&NodeId>),
    layout: Option<LayoutHook<'_>>,
) -> Option<NodeId> {
    let opts = HitTestOpts {
        section_rule: SectionHitRule::BorderOrEmpty,
        include_locked_media: false,
        resolve_group: GroupResolution::Selectable(view.1),
        hierarchy: None,
    };
    hit_test_with_opts(doc, (text, layout), world, view.0, opts)
}

/// Hit-test the exact leaf node under `world` ignoring group aggregation (used for double-click drill-in / card edit).
#[must_use]
pub(crate) fn hit_test_leaf_node_with_layout(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    world: Vec2,
    zoom: f64,
    layout: Option<LayoutHook<'_>>,
) -> Option<NodeId> {
    let opts = HitTestOpts {
        section_rule: SectionHitRule::AnyInterior,
        include_locked_media: false,
        resolve_group: GroupResolution::Deep,
        hierarchy: None,
    };
    hit_test_with_opts(doc, (text, layout), world, zoom, opts)
}

/// Single-precedence hit-test for context menus.
#[must_use]
pub(crate) fn hit_test_context_menu_node_with_layout(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    world: Vec2,
    view: (f64, Option<&NodeId>),
    layout: Option<LayoutHook<'_>>,
) -> Option<NodeId> {
    let opts = HitTestOpts {
        section_rule: SectionHitRule::BorderOrEmpty,
        include_locked_media: true,
        resolve_group: GroupResolution::Selectable(view.1),
        hierarchy: None,
    };
    hit_test_with_opts(doc, (text, layout), world, view.0, opts)
}

/// Find deepest visible `NodeKind::Section` containing `world` (excluding any IDs in `exclude`).
#[must_use]
pub fn section_at_point(doc: &BoardDoc, world: Vec2, exclude: &BTreeSet<NodeId>) -> Option<NodeId> {
    crate::selection_style::section_nested::find_innermost_section_at(doc, world, exclude)
}

fn node_contains_world(
    doc: &BoardDoc,
    node: &Node,
    text_and_layout: (&impl TextCrdt, Option<LayoutHook<'_>>),
    world: Vec2,
    tol: f64,
) -> bool {
    let (text, layout) = text_and_layout;
    let scene = EffectiveScene::durable_with_layout(doc, layout);
    match &node.kind {
        NodeKind::Ink(stroke) => {
            let pad = (f64::from(stroke.base_width) * 0.5 + tol).max(tol);
            point_in_expanded_rect(node.bounds, world, pad) && ink_near_point(stroke, world, tol)
        }
        NodeKind::Connector { .. } => connector_near_point(&scene, text, node, world, tol),
        NodeKind::Group | NodeKind::Comment(_) => false,
        NodeKind::Card { .. }
        | NodeKind::Section { .. }
        | NodeKind::Media { .. }
        | NodeKind::Widget { .. }
        | NodeKind::LinkUnfurl { .. } => {
            let pad = tol.min(6.0);
            if !card_may_contain_world(node, world, pad) {
                return false;
            }
            let bounds = scene.effective_node_bounds(text, node);
            let local = world_to_node_local(world, bounds, effective_node_rotation(node));
            crate::node_local_contains(&node.kind, bounds, local, pad)
        }
    }
}

fn point_in_expanded_rect(r: Rect, p: Vec2, pad: f64) -> bool {
    p.x >= r.x - pad
        && p.x <= r.x + r.width + pad
        && p.y >= r.y - pad
        && p.y <= r.y + r.height + pad
}

/// Compute tight axis-aligned bounding box of a polygon.
#[must_use]
pub(crate) fn polygon_aabb(poly: &[Vec2]) -> Option<Rect> {
    let first = poly.first()?;
    let (mut min_x, mut max_x, mut min_y, mut max_y) = (first.x, first.x, first.y, first.y);
    for p in poly.iter().skip(1) {
        min_x = min_x.min(p.x);
        max_x = max_x.max(p.x);
        min_y = min_y.min(p.y);
        max_y = max_y.max(p.y);
    }
    Some(Rect::new(min_x, min_y, max_x - min_x, max_y - min_y))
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
    let Some(paabb) = polygon_aabb(poly) else {
        return false;
    };
    let scene = EffectiveScene::durable_with_layout(doc, layout);
    match &node.kind {
        NodeKind::Group | NodeKind::Comment(_) => false,
        NodeKind::Ink(stroke) => node.bounds.intersects(paabb) && polygon_hits_ink(stroke, poly),
        NodeKind::Connector { .. } => route_connector_in_scene(&scene, text, node)
            .is_some_and(|route| polygon_hits_polyline(&route.points, poly)),
        NodeKind::Section { .. } => {
            let hdr = section_header_rect(node);
            (hdr.intersects(paabb) && polygon_hits_rect(hdr, 0.0, poly))
                || (node.bounds.intersects(paabb) && polygon_crosses_rect_border(node.bounds, poly))
        }
        NodeKind::Card { .. }
        | NodeKind::Media { .. }
        | NodeKind::Widget { .. }
        | NodeKind::LinkUnfurl { .. } => {
            let b = scene.effective_node_bounds(text, node);
            let rot = effective_node_rotation(node);
            rotated_rect_aabb(b, rot).intersects(paabb) && polygon_hits_rect(b, rot, poly)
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
