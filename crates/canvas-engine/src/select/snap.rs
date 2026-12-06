use super::drag::AxisLock;
use crate::CanvasEngine;
use crate::geometry::{node_world_aabb_with_layout, union_node_aabbs_with_layout};
use crate::state::SnapGuide;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{Node, NodeId, NodeKind};
use std::collections::BTreeMap;

const SNAP_THRESHOLD_PX: f64 = 6.0;

pub(super) fn compute_snap(
    engine: &mut CanvasEngine,
    originals: &BTreeMap<NodeId, Node>,
    raw_delta: Vec2,
    axis_lock: Option<AxisLock>,
) -> (Vec2, Vec<SnapGuide>) {
    let base_aabb = {
        let hook = Some(engine.layout_hook());
        let Some(b) = union_node_aabbs_with_layout(
            &engine.sync.view_doc,
            originals.values(),
            &engine.sync.text,
            hook,
        ) else {
            return (raw_delta, Vec::new());
        };
        b
    };
    let moving = Rect::new(
        base_aabb.x + raw_delta.x,
        base_aabb.y + raw_delta.y,
        base_aabb.width,
        base_aabb.height,
    );
    let zoom = Camera::clamped_zoom(engine.camera.zoom);
    let threshold = SNAP_THRESHOLD_PX / zoom;
    let pad = 256.0 / zoom;
    let vp_w = (engine.viewport.x / zoom).max(0.0);
    let vp_h = (engine.viewport.y / zoom).max(0.0);
    let min_x = engine.camera.origin.x.min(moving.x) - pad;
    let min_y = engine.camera.origin.y.min(moving.y) - pad;
    let max_x = (engine.camera.origin.x + vp_w).max(moving.x + moving.width) + pad;
    let max_y = (engine.camera.origin.y + vp_h).max(moving.y + moving.height) + pad;
    let search_area = Rect::new(min_x, min_y, max_x - min_x, max_y - min_y);

    let mut ranks = Vec::new();
    engine.scratch.spatial_index.query_area_ranks(
        &engine.sync.view_doc,
        search_area,
        true,
        &mut ranks,
    );
    let hook = Some(engine.layout_hook());
    let others: Vec<Rect> = ranks
        .iter()
        .filter_map(|&rank| {
            let id = engine.scratch.spatial_index.node_id_at(rank)?;
            if originals.contains_key(id) {
                return None;
            }
            let node = engine.sync.view_doc.nodes.get(id)?;
            if matches!(node.kind, NodeKind::Group | NodeKind::Connector { .. }) {
                return None;
            }
            Some(node_world_aabb_with_layout(
                &engine.sync.view_doc,
                node,
                &engine.sync.text,
                hook,
            ))
        })
        .collect();

    let (dx, x_guide) = if axis_lock == Some(AxisLock::Vertical) {
        (0.0, None)
    } else {
        snap_axis_x(moving, &others, threshold)
    };
    let (dy, y_guide) = if axis_lock == Some(AxisLock::Horizontal) {
        (0.0, None)
    } else {
        snap_axis_y(moving, &others, threshold)
    };
    let mut guides = Vec::new();
    if let Some(g) = x_guide {
        guides.push(g);
    }
    if let Some(g) = y_guide {
        guides.push(g);
    }
    (Vec2::new(raw_delta.x + dx, raw_delta.y + dy), guides)
}

fn snap_axis_x(moving: Rect, others: &[Rect], tol: f64) -> (f64, Option<SnapGuide>) {
    let m_pts = [
        moving.x,
        moving.x + moving.width * 0.5,
        moving.x + moving.width,
    ];
    let mut best: Option<(f64, f64, SnapGuide)> = None;
    for o in others {
        let o_pts = [o.x, o.x + o.width * 0.5, o.x + o.width];
        for mp in m_pts {
            for op in o_pts {
                let diff = op - mp;
                if diff.abs() <= tol && best.is_none_or(|(d, _, _)| diff.abs() < d) {
                    let y1 = moving.y.min(o.y) - 12.0;
                    let y2 = (moving.y + moving.height).max(o.y + o.height) + 12.0;
                    best = Some((
                        diff.abs(),
                        diff,
                        SnapGuide {
                            x1: op,
                            y1,
                            x2: op,
                            y2,
                            is_gap: false,
                        },
                    ));
                }
            }
        }
    }
    if let Some((_, diff, guide)) = best {
        return (diff, Some(guide));
    }
    snap_equal_gap_x(moving, others, tol)
}

fn snap_equal_gap_x(moving: Rect, others: &[Rect], tol: f64) -> (f64, Option<SnapGuide>) {
    let mut best_b: Option<(f64, Rect)> = None;
    let mut best_a: Option<(f64, Rect)> = None;
    for &o in others {
        let right = o.x + o.width;
        if right > moving.x + tol {
            continue;
        }
        if best_b.is_none_or(|(br, _)| right >= br) {
            best_a = best_b;
            best_b = Some((right, o));
        } else if best_a.is_none_or(|(ar, _)| right >= ar) {
            best_a = Some((right, o));
        }
    }
    if let (Some((_, a)), Some((_, b))) = (best_a, best_b) {
        let gap = b.x - (a.x + a.width);
        if gap > 4.0 {
            let target_x = b.x + b.width + gap;
            let diff = target_x - moving.x;
            if diff.abs() <= tol {
                let y = moving.y + moving.height * 0.5;
                return (
                    diff,
                    Some(SnapGuide {
                        x1: b.x + b.width,
                        y1: y,
                        x2: target_x,
                        y2: y,
                        is_gap: true,
                    }),
                );
            }
        }
    }
    (0.0, None)
}

fn snap_axis_y(moving: Rect, others: &[Rect], tol: f64) -> (f64, Option<SnapGuide>) {
    let m_pts = [
        moving.y,
        moving.y + moving.height * 0.5,
        moving.y + moving.height,
    ];
    let mut best: Option<(f64, f64, SnapGuide)> = None;
    for o in others {
        let o_pts = [o.y, o.y + o.height * 0.5, o.y + o.height];
        for mp in m_pts {
            for op in o_pts {
                let diff = op - mp;
                if diff.abs() <= tol && best.is_none_or(|(d, _, _)| diff.abs() < d) {
                    let x1 = moving.x.min(o.x) - 12.0;
                    let x2 = (moving.x + moving.width).max(o.x + o.width) + 12.0;
                    best = Some((
                        diff.abs(),
                        diff,
                        SnapGuide {
                            x1,
                            y1: op,
                            x2,
                            y2: op,
                            is_gap: false,
                        },
                    ));
                }
            }
        }
    }
    if let Some((_, diff, guide)) = best {
        return (diff, Some(guide));
    }
    (0.0, None)
}
