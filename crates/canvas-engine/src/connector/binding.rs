//! Endpoint resolution, dynamic auto-side binding, and magnetic anchor snapping.

use super::ResolvedEndpoint;
use super::route::dominant_cardinal;
use crate::geometry::{
    effective_node_bounds, effective_node_rotation, node_local_to_world, rotate_vec,
    rotated_rect_aabb, world_to_node_local,
};
use crate::scene::EffectiveScene;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{ConnectorEndpoint, Node, NodeId, NodeKind};
use canvas_sync::{BoardDoc, TextCrdt};
use std::collections::BTreeSet;

const SNAP_MARGIN_PX: f64 = 18.0;
const CARDINAL_OUTER_PX: f64 = 20.0;
const CARDINAL_INNER_PX: f64 = 16.0;
const EDGE_BAND_PX: f64 = 14.0;
const EDGE_RATIO_MIN: f64 = 0.12;
const EDGE_RATIO_MAX: f64 = 0.88;

/// Normalized center anchor signifying FigJam/tldraw automatic best-side binding.
pub const AUTO_ANCHOR: Vec2 = Vec2::new(0.5, 0.5);

/// Four cardinal edge midpoint anchors (`N`, `E`, `S`, `W`) in normalized `0..1` space.
pub const CARDINAL_ANCHORS: [Vec2; 4] = [
    Vec2::new(0.5, 0.0), // N
    Vec2::new(1.0, 0.5), // E
    Vec2::new(0.5, 1.0), // S
    Vec2::new(0.0, 0.5), // W
];

/// Query parameters for magnetic connector anchor snapping.
pub struct AnchorQuery<'a> {
    pub world: Vec2,
    pub zoom: f64,
    pub exclude: &'a BTreeSet<NodeId>,
    pub other_ref: Option<Vec2>,
    pub forbid_auto_node: Option<&'a NodeId>,
}

/// Returns `true` when `anchor` is the normalized center `(0.5, 0.5)` auto-binding sentinel.
#[must_use]
pub fn is_auto_anchor(anchor: Vec2) -> bool {
    (anchor.x - 0.5).abs() < 0.05 && (anchor.y - 0.5).abs() < 0.05
}

/// Four world-space cardinal edge midpoints (`N`, `E`, `S`, `W`) for a node's bounds & rotation.
#[must_use]
pub fn node_cardinal_ports(bounds: Rect, rot: f64) -> [Vec2; 4] {
    CARDINAL_ANCHORS.map(|a| {
        let local = Vec2::new(a.x * bounds.width, a.y * bounds.height);
        node_local_to_world(local, bounds, rot)
    })
}

enum EndpointPose {
    Free(Vec2),
    Bound {
        bounds: Rect,
        rot: f64,
        anchor: Vec2,
    },
}

impl EndpointPose {
    fn from_scene(
        scene: &EffectiveScene<'_>,
        text: &impl TextCrdt,
        ep: &ConnectorEndpoint,
        fallback: Vec2,
    ) -> Self {
        match ep {
            ConnectorEndpoint::Free { pos } => Self::Free(*pos),
            ConnectorEndpoint::Bound { node_id, anchor } => {
                let Some(target) = scene.doc.nodes.get(node_id) else {
                    return Self::Free(fallback);
                };
                Self::Bound {
                    bounds: scene.effective_node_bounds(text, target),
                    rot: scene.node_rotation(target),
                    anchor: *anchor,
                }
            }
        }
    }

    fn reference_world(&self) -> Vec2 {
        match *self {
            Self::Free(pos) => pos,
            Self::Bound {
                bounds,
                rot,
                anchor,
            } => {
                let local = Vec2::new(
                    anchor.x.clamp(0.0, 1.0) * bounds.width,
                    anchor.y.clamp(0.0, 1.0) * bounds.height,
                );
                node_local_to_world(local, bounds, rot)
            }
        }
    }

    fn resolve(&self, other_ref: Option<Vec2>) -> ResolvedEndpoint {
        match *self {
            Self::Free(pos) => ResolvedEndpoint {
                pos,
                normal: None,
                target_rect: None,
            },
            Self::Bound {
                bounds,
                rot,
                anchor,
            } => {
                let eff = if is_auto_anchor(anchor)
                    && let Some(other) = other_ref
                {
                    auto_cardinal_anchor(bounds, rot, other)
                } else {
                    Vec2::new(anchor.x.clamp(0.0, 1.0), anchor.y.clamp(0.0, 1.0))
                };
                let local = Vec2::new(eff.x * bounds.width, eff.y * bounds.height);
                let pos = node_local_to_world(local, bounds, rot);
                let world_n = dominant_cardinal(rotate_vec(anchor_outward_normal(eff), rot));
                ResolvedEndpoint {
                    pos,
                    normal: Some(world_n),
                    target_rect: Some(rotated_rect_aabb(bounds, rot)),
                }
            }
        }
    }
}

/// Resolve a pair of connector endpoints together through `EffectiveScene` so any auto-bound
/// `(0.5, 0.5)` endpoint dynamically chooses the cleanest cardinal edge facing the other end,
/// evaluating each bound node's layout at most once.
#[must_use]
pub fn resolve_endpoint_pair_in_scene(
    scene: &EffectiveScene<'_>,
    text: &impl TextCrdt,
    endpoints: (&ConnectorEndpoint, &ConnectorEndpoint),
    fallbacks: (Vec2, Vec2),
) -> (ResolvedEndpoint, ResolvedEndpoint) {
    let pose_s = EndpointPose::from_scene(scene, text, endpoints.0, fallbacks.0);
    let pose_e = EndpointPose::from_scene(scene, text, endpoints.1, fallbacks.1);
    let ref_e =
        matches!(endpoints.0, ConnectorEndpoint::Bound { anchor, .. } if is_auto_anchor(*anchor))
            .then(|| pose_e.reference_world());
    let ref_s =
        matches!(endpoints.1, ConnectorEndpoint::Bound { anchor, .. } if is_auto_anchor(*anchor))
            .then(|| pose_s.reference_world());
    (pose_s.resolve(ref_e), pose_e.resolve(ref_s))
}

/// Resolve a pair of connector endpoints against a durable `BoardDoc`.
#[must_use]
pub fn resolve_endpoint_pair(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    endpoints: (&ConnectorEndpoint, &ConnectorEndpoint),
    fallbacks: (Vec2, Vec2),
) -> (ResolvedEndpoint, ResolvedEndpoint) {
    resolve_endpoint_pair_in_scene(&EffectiveScene::durable(doc), text, endpoints, fallbacks)
}

/// World-space reference position for an endpoint (exact anchor for explicit/free, center for auto).
#[must_use]
pub fn endpoint_reference_in_doc(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    ep: &ConnectorEndpoint,
    fallback: Vec2,
) -> Vec2 {
    EndpointPose::from_scene(&EffectiveScene::durable(doc), text, ep, fallback).reference_world()
}

/// Resolve a pair of endpoints using only stored `Node.bounds` (used by `resolve.rs` without `TextCrdt`).
#[must_use]
pub fn resolve_endpoint_pair_static(
    doc: &BoardDoc,
    endpoints: (&ConnectorEndpoint, &ConnectorEndpoint),
    fallbacks: (Vec2, Vec2),
) -> (Vec2, Vec2) {
    let ref_s = resolve_endpoint_static_raw(doc, endpoints.0, fallbacks.0);
    let ref_e = resolve_endpoint_static_raw(doc, endpoints.1, fallbacks.1);
    let pos_s = resolve_endpoint_static_with_ref(doc, endpoints.0, fallbacks.0, Some(ref_e));
    let pos_e = resolve_endpoint_static_with_ref(doc, endpoints.1, fallbacks.1, Some(ref_s));
    (pos_s, pos_e)
}

/// Magnetic anchor snapping supporting cardinal edge ports, edge-pinned anchors, and interior
/// auto-center binding `(0.5, 0.5)`.
#[must_use]
pub fn nearest_anchor_with_query(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    query: &AnchorQuery<'_>,
) -> Option<(ConnectorEndpoint, Vec2)> {
    let mut best: Option<AnchorCandidate<'_>> = None;

    for node in doc.nodes.values() {
        if query.exclude.contains(&node.id)
            || matches!(node.kind, NodeKind::Connector { .. } | NodeKind::Group)
        {
            continue;
        }
        let bounds = effective_node_bounds(doc, text, node);
        let rot = effective_node_rotation(node);
        let Some(cand) = evaluate_node_anchor(node, bounds, rot, query) else {
            continue;
        };
        if best.as_ref().is_none_or(|cur| cand.beats(cur)) {
            best = Some(cand);
        }
    }

    best.map(|c| (c.endpoint, c.world_pos))
}

/// Convenience wrapper for `nearest_anchor_with_query` with no opposite-end reference.
#[must_use]
pub fn nearest_anchor_at(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    world: Vec2,
    zoom: f64,
    exclude: &BTreeSet<NodeId>,
) -> Option<(ConnectorEndpoint, Vec2)> {
    nearest_anchor_with_query(
        doc,
        text,
        &AnchorQuery {
            world,
            zoom,
            exclude,
            other_ref: None,
            forbid_auto_node: None,
        },
    )
}

/// Check if `world` lies strictly inside `node`'s oriented bounds.
#[must_use]
pub fn point_inside_node_bounds(
    doc: &BoardDoc,
    text: &impl TextCrdt,
    node_id: &NodeId,
    world: Vec2,
) -> bool {
    let Some(node) = doc.nodes.get(node_id) else {
        return false;
    };
    let bounds = effective_node_bounds(doc, text, node);
    let rot = effective_node_rotation(node);
    let local = world_to_node_local(world, bounds, rot);
    local.x >= 0.0 && local.x <= bounds.width && local.y >= 0.0 && local.y <= bounds.height
}

struct AnchorCandidate<'a> {
    is_section: bool,
    inside: bool,
    z_order: &'a str,
    dist_sq: f64,
    endpoint: ConnectorEndpoint,
    world_pos: Vec2,
}

impl AnchorCandidate<'_> {
    fn beats(&self, other: &Self) -> bool {
        if self.is_section != other.is_section {
            return !self.is_section;
        }
        if self.inside != other.inside {
            return self.inside;
        }
        if self.inside {
            return self.z_order > other.z_order;
        }
        self.dist_sq < other.dist_sq
    }
}

fn evaluate_node_anchor<'a>(
    node: &'a Node,
    bounds: Rect,
    rot: f64,
    query: &AnchorQuery<'_>,
) -> Option<AnchorCandidate<'a>> {
    let z = Camera::clamped_zoom(query.zoom);
    let margin = SNAP_MARGIN_PX / z;
    let w = bounds.width.max(1.0);
    let h = bounds.height.max(1.0);
    let local = world_to_node_local(query.world, bounds, rot);
    if local.x < -margin || local.x > w + margin || local.y < -margin || local.y > h + margin {
        return None;
    }

    let inside = local.x >= 0.0 && local.x <= w && local.y >= 0.0 && local.y <= h;
    let is_section = matches!(node.kind, NodeKind::Section { .. });

    // 1. Magnetic snap to any of the 4 cardinal edge ports (N/E/S/W).
    let cardinal_r = if inside {
        (CARDINAL_INNER_PX / z).min(w * 0.28).min(h * 0.28)
    } else {
        CARDINAL_OUTER_PX / z
    };
    if let Some((anchor, wp, d2)) = nearest_cardinal_port(local, bounds, rot, cardinal_r) {
        return Some(AnchorCandidate {
            is_section,
            inside,
            z_order: &node.z_order,
            dist_sq: d2,
            endpoint: ConnectorEndpoint::Bound {
                node_id: node.id.clone(),
                anchor,
            },
            world_pos: wp,
        });
    }

    // 2. Interior body: edge-band pins to the exact border; inner core binds dynamically (`AUTO_ANCHOR`).
    if inside {
        let edge_band = (EDGE_BAND_PX / z).min(w * 0.22).min(h * 0.22);
        let min_edge = local.x.min(w - local.x).min(local.y).min(h - local.y);
        if min_edge <= edge_band {
            let (anchor, wp) = project_onto_nearest_edge(local, bounds, rot);
            return Some(AnchorCandidate {
                is_section,
                inside: true,
                z_order: &node.z_order,
                dist_sq: (query.world - wp).length_sq(),
                endpoint: ConnectorEndpoint::Bound {
                    node_id: node.id.clone(),
                    anchor,
                },
                world_pos: wp,
            });
        }
        if query.forbid_auto_node == Some(&node.id) {
            return None;
        }
        let preview_anchor = query.other_ref.map_or_else(
            || auto_cardinal_anchor(bounds, rot, query.world),
            |other| auto_cardinal_anchor(bounds, rot, other),
        );
        let preview_local = Vec2::new(preview_anchor.x * w, preview_anchor.y * h);
        let wp = node_local_to_world(preview_local, bounds, rot);
        return Some(AnchorCandidate {
            is_section,
            inside: true,
            z_order: &node.z_order,
            dist_sq: 0.0,
            endpoint: ConnectorEndpoint::Bound {
                node_id: node.id.clone(),
                anchor: AUTO_ANCHOR,
            },
            world_pos: wp,
        });
    }

    // 3. Outer halo just outside an edge: project cleanly onto the nearest border.
    let (anchor, wp) = project_onto_nearest_edge(local, bounds, rot);
    let d2 = (query.world - wp).length_sq();
    (d2 <= margin * margin).then(|| AnchorCandidate {
        is_section,
        inside: false,
        z_order: &node.z_order,
        dist_sq: d2,
        endpoint: ConnectorEndpoint::Bound {
            node_id: node.id.clone(),
            anchor,
        },
        world_pos: wp,
    })
}

fn nearest_cardinal_port(
    local: Vec2,
    bounds: Rect,
    rot: f64,
    radius: f64,
) -> Option<(Vec2, Vec2, f64)> {
    let r2 = radius * radius;
    let mut best: Option<(Vec2, Vec2, f64)> = None;
    for anchor in CARDINAL_ANCHORS {
        let lp = Vec2::new(anchor.x * bounds.width, anchor.y * bounds.height);
        let d2 = (local - lp).length_sq();
        if d2 <= r2 && best.as_ref().is_none_or(|(_, _, bd)| d2 < *bd) {
            best = Some((anchor, node_local_to_world(lp, bounds, rot), d2));
        }
    }
    best
}

fn project_onto_nearest_edge(local: Vec2, bounds: Rect, rot: f64) -> (Vec2, Vec2) {
    let w = bounds.width.max(1.0);
    let h = bounds.height.max(1.0);
    let cx = local.x.clamp(0.0, w);
    let cy = local.y.clamp(0.0, h);
    let d_left = (local.x).abs();
    let d_right = (local.x - w).abs();
    let d_top = (local.y).abs();
    let d_bottom = (local.y - h).abs();
    let min_d = d_left.min(d_right).min(d_top).min(d_bottom);

    let rx = (cx / w).clamp(EDGE_RATIO_MIN, EDGE_RATIO_MAX);
    let ry = (cy / h).clamp(EDGE_RATIO_MIN, EDGE_RATIO_MAX);
    let anchor = if (min_d - d_left).abs() < 1e-6 {
        Vec2::new(0.0, ry)
    } else if (min_d - d_right).abs() < 1e-6 {
        Vec2::new(1.0, ry)
    } else if (min_d - d_top).abs() < 1e-6 {
        Vec2::new(rx, 0.0)
    } else {
        Vec2::new(rx, 1.0)
    };
    let lp = Vec2::new(anchor.x * w, anchor.y * h);
    (anchor, node_local_to_world(lp, bounds, rot))
}

fn auto_cardinal_anchor(bounds: Rect, rot: f64, other_world: Vec2) -> Vec2 {
    let local = world_to_node_local(other_world, bounds, rot);
    let hw = (bounds.width * 0.5).max(1.0);
    let hh = (bounds.height * 0.5).max(1.0);
    let dx = local.x - hw;
    let dy = local.y - hh;
    if (dx / hw).abs() >= (dy / hh).abs() {
        if dx >= 0.0 {
            Vec2::new(1.0, 0.5)
        } else {
            Vec2::new(0.0, 0.5)
        }
    } else if dy >= 0.0 {
        Vec2::new(0.5, 1.0)
    } else {
        Vec2::new(0.5, 0.0)
    }
}

fn resolve_endpoint_static_raw(doc: &BoardDoc, ep: &ConnectorEndpoint, fallback: Vec2) -> Vec2 {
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

fn resolve_endpoint_static_with_ref(
    doc: &BoardDoc,
    ep: &ConnectorEndpoint,
    fallback: Vec2,
    other_ref: Option<Vec2>,
) -> Vec2 {
    match ep {
        ConnectorEndpoint::Free { pos } => *pos,
        ConnectorEndpoint::Bound { node_id, anchor } => {
            let Some(target) = doc.nodes.get(node_id) else {
                return fallback;
            };
            let rot = effective_node_rotation(target);
            let eff = if is_auto_anchor(*anchor)
                && let Some(other) = other_ref
            {
                auto_cardinal_anchor(target.bounds, rot, other)
            } else {
                Vec2::new(anchor.x.clamp(0.0, 1.0), anchor.y.clamp(0.0, 1.0))
            };
            let local = Vec2::new(eff.x * target.bounds.width, eff.y * target.bounds.height);
            node_local_to_world(local, target.bounds, rot)
        }
    }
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
