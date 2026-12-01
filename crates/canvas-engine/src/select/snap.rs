use super::drag::AxisLock;
use crate::CanvasEngine;
use crate::geometry::{node_world_aabb_with_layout, union_node_aabbs_with_layout};
use crate::state::SnapGuide;
use canvas_math::{Camera, Rect, Vec2};
use canvas_schema::{Node, NodeId, NodeKind};
use std::collections::BTreeMap;

const SNAP_THRESHOLD_PX: f64 = 6.0;

pub(super) fn compute_snap(
    engine: &CanvasEngine,
    originals: &BTreeMap<NodeId, Node>,
    raw_delta: Vec2,
    axis_lock: Option<AxisLock>,
) -> (Vec2, Vec<SnapGuide>) {
    let hook = Some(engine.layout_hook());
    let Some(base_aabb) = union_node_aabbs_with_layout(
        &engine.sync.view_doc,
        originals.values(),
        &engine.sync.text,
        hook,
    ) else {
        return (raw_delta, Vec::new());
    };
    let moving = Rect::new(
        base_aabb.x + raw_delta.x,
        base_aabb.y + raw_delta.y,
        base_aabb.width,
        base_aabb.height,
    );
    let threshold = SNAP_THRESHOLD_PX / Camera::clamped_zoom(engine.camera.zoom);
    let others: Vec<Rect> = engine
        .sync
        .view_doc
        .nodes
        .values()
        .filter(|n| {
            !originals.contains_key(&n.id)
                && !matches!(n.kind, NodeKind::Group | NodeKind::Connector { .. })
        })
        .map(|n| node_world_aabb_with_layout(&engine.sync.view_doc, n, &engine.sync.text, hook))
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
    let mut left_of: Vec<Rect> = others
        .iter()
        .copied()
        .filter(|o| o.x + o.width <= moving.x + tol)
        .collect();
    left_of.sort_by(|a, b| (a.x + a.width).total_cmp(&(b.x + b.width)));
    if left_of.len() >= 2
        && let (Some(a), Some(b)) = (left_of.get(left_of.len() - 2), left_of.last())
    {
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
