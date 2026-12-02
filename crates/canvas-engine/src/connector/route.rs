//! Deterministic `FigJam`-style orthogonal elbow routing with tight-gap handling,
//! dual-rect obstacle avoidance, and adaptive quadratic corner rounding.

use super::polyline::{round_polyline_corners, simplify_polyline};
use super::{ConnectorRoute, ResolvedEndpoint};
use canvas_math::{Rect, Vec2};

const DEFAULT_STUB_LEN: f64 = 24.0;
const MIN_WRAP_STUB: f64 = 14.0;
const BYPASS_PAD: f64 = 20.0;
const OBSTACLE_PENALTY: f64 = 100_000.0;
const BEND_PENALTY: f64 = 12.0;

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
    let raw = build_best_orthogonal(start, end, (n0, n1), dist);
    let ortho = simplify_polyline(&raw);
    let start_dir = segment_unit(ortho.first().copied(), ortho.get(1).copied(), n0);
    let end_dir = segment_unit(
        ortho
            .len()
            .checked_sub(2)
            .and_then(|i| ortho.get(i).copied()),
        ortho.last().copied(),
        Vec2::new(-n1.x, -n1.y),
    );
    let points = round_polyline_corners(&ortho);
    ConnectorRoute {
        points,
        start_pos: start.pos,
        end_pos: end.pos,
        start_dir,
        end_dir,
    }
}

pub(super) fn dominant_cardinal(v: Vec2) -> Vec2 {
    if v.x.abs() >= v.y.abs() {
        Vec2::new(if v.x >= 0.0 { 1.0 } else { -1.0 }, 0.0)
    } else {
        Vec2::new(0.0, if v.y >= 0.0 { 1.0 } else { -1.0 })
    }
}

fn build_best_orthogonal(
    start: ResolvedEndpoint,
    end: ResolvedEndpoint,
    normals: (Vec2, Vec2),
    dist: f64,
) -> Vec<Vec2> {
    let (n0, n1) = normals;
    let dot = n0.x * n1.x + n0.y * n1.y;
    let horiz0 = n0.x.abs() > 0.5;
    let stub = (dist * 0.35).clamp(MIN_WRAP_STUB, DEFAULT_STUB_LEN);

    if dot < -0.5 {
        return route_opposing(start, end, normals, (horiz0, stub));
    }
    if dot > 0.5 {
        return route_same_side(start, end, normals, (horiz0, stub));
    }
    route_perpendicular(start, end, normals, (horiz0, stub))
}

fn route_opposing(
    start: ResolvedEndpoint,
    end: ResolvedEndpoint,
    normals: (Vec2, Vec2),
    axis: (bool, f64),
) -> Vec<Vec2> {
    let (n0, n1) = normals;
    let (horiz0, stub) = axis;
    let clearance = (end.pos.x - start.pos.x) * n0.x + (end.pos.y - start.pos.y) * n0.y;
    if clearance > 1.0 {
        let direct = if horiz0 {
            let mid_x = (start.pos.x + end.pos.x) * 0.5;
            vec![
                start.pos,
                Vec2::new(mid_x, start.pos.y),
                Vec2::new(mid_x, end.pos.y),
                end.pos,
            ]
        } else {
            let mid_y = (start.pos.y + end.pos.y) * 0.5;
            vec![
                start.pos,
                Vec2::new(start.pos.x, mid_y),
                Vec2::new(end.pos.x, mid_y),
                end.pos,
            ]
        };
        if count_obstacle_hits(&direct, start.target_rect, end.target_rect) == 0 {
            return direct;
        }
    }

    let s1 = start.pos + n0.scale(stub);
    let e1 = end.pos + n1.scale(stub);
    let s_axes = axis_exit_variants(s1, n0, end.target_rect, horiz0);
    let e_axes = axis_exit_variants(e1, n1, start.target_rect, horiz0);
    let lanes = collect_bypass_lanes(start, end, horiz0);

    let mut candidates = Vec::with_capacity(s_axes.len() * e_axes.len() * lanes.len());
    for &sa in &s_axes {
        for &ea in &e_axes {
            for &lane in &lanes {
                candidates.push(wrap_path(start.pos, end.pos, horiz0, (sa, ea, lane)));
            }
        }
    }
    pick_best_candidate(&candidates, start.target_rect, end.target_rect)
}

fn route_same_side(
    start: ResolvedEndpoint,
    end: ResolvedEndpoint,
    normals: (Vec2, Vec2),
    axis: (bool, f64),
) -> Vec<Vec2> {
    let (n0, n1) = normals;
    let (horiz0, stub) = axis;
    let s1 = start.pos + n0.scale(stub);
    let e1 = end.pos + n1.scale(stub);
    let ext = if horiz0 {
        if n0.x > 0.0 {
            s1.x.max(e1.x)
        } else {
            s1.x.min(e1.x)
        }
    } else if n0.y > 0.0 {
        s1.y.max(e1.y)
    } else {
        s1.y.min(e1.y)
    };
    let direct = u_bend_path(start.pos, end.pos, horiz0, ext);
    if count_obstacle_hits(&direct, start.target_rect, end.target_rect) == 0 {
        return direct;
    }

    let mut candidates = vec![direct];
    let s_axes = axis_exit_variants(s1, n0, end.target_rect, horiz0);
    let e_axes = axis_exit_variants(e1, n1, start.target_rect, horiz0);
    let lanes = collect_bypass_lanes(start, end, horiz0);
    for &sa in &s_axes {
        for &ea in &e_axes {
            let outer = if (horiz0 && n0.x > 0.0) || (!horiz0 && n0.y > 0.0) {
                sa.max(ea)
            } else {
                sa.min(ea)
            };
            candidates.push(u_bend_path(start.pos, end.pos, horiz0, outer));
            for &lane in &lanes {
                candidates.push(wrap_path(start.pos, end.pos, horiz0, (sa, ea, lane)));
            }
        }
    }
    pick_best_candidate(&candidates, start.target_rect, end.target_rect)
}

fn route_perpendicular(
    start: ResolvedEndpoint,
    end: ResolvedEndpoint,
    normals: (Vec2, Vec2),
    axis: (bool, f64),
) -> Vec<Vec2> {
    let (n0, n1) = normals;
    let (horiz0, stub) = axis;
    let corner = if horiz0 {
        Vec2::new(end.pos.x, start.pos.y)
    } else {
        Vec2::new(start.pos.x, end.pos.y)
    };
    let s_ok = (corner.x - start.pos.x) * n0.x + (corner.y - start.pos.y) * n0.y >= 2.0;
    let e_ok = (corner.x - end.pos.x) * n1.x + (corner.y - end.pos.y) * n1.y >= 2.0;
    if s_ok && e_ok {
        let direct_l = vec![start.pos, corner, end.pos];
        if count_obstacle_hits(&direct_l, start.target_rect, end.target_rect) == 0 {
            return direct_l;
        }
    }

    let s1 = start.pos + n0.scale(stub);
    let e1 = end.pos + n1.scale(stub);
    let mut candidates = Vec::new();
    let s_axes = axis_exit_variants(s1, n0, end.target_rect, horiz0);
    let e_axes = axis_exit_variants(e1, n1, start.target_rect, !horiz0);
    for &sa in &s_axes {
        for &ea in &e_axes {
            candidates.push(dogleg_path(start.pos, end.pos, horiz0, sa, ea));
        }
    }
    push_midpoint_doglegs(
        &mut candidates,
        (start.pos, end.pos),
        normals,
        horiz0,
        (&s_axes, &e_axes),
    );
    pick_best_candidate(&candidates, start.target_rect, end.target_rect)
}

fn push_midpoint_doglegs(
    candidates: &mut Vec<Vec<Vec2>>,
    pts: (Vec2, Vec2),
    normals: (Vec2, Vec2),
    horiz0: bool,
    axes: (&[f64], &[f64]),
) {
    let (start_pos, end_pos) = pts;
    let (n0, n1) = normals;
    let (s_axes, e_axes) = axes;
    let (s_mid, s_dir, e_mid, e_dir) = if horiz0 {
        (
            (start_pos.x + end_pos.x) * 0.5,
            (end_pos.x - start_pos.x) * n0.x,
            (start_pos.y + end_pos.y) * 0.5,
            (start_pos.y - end_pos.y) * n1.y,
        )
    } else {
        (
            (start_pos.y + end_pos.y) * 0.5,
            (end_pos.y - start_pos.y) * n0.y,
            (start_pos.x + end_pos.x) * 0.5,
            (start_pos.x - end_pos.x) * n1.x,
        )
    };
    if s_dir > 2.0 {
        for &ea in e_axes {
            candidates.push(dogleg_path(start_pos, end_pos, horiz0, s_mid, ea));
        }
    }
    if e_dir > 2.0 {
        for &sa in s_axes {
            candidates.push(dogleg_path(start_pos, end_pos, horiz0, sa, e_mid));
        }
    }
}

fn wrap_path(start: Vec2, end: Vec2, horiz0: bool, coords: (f64, f64, f64)) -> Vec<Vec2> {
    let (sa, ea, lane) = coords;
    if horiz0 {
        vec![
            start,
            Vec2::new(sa, start.y),
            Vec2::new(sa, lane),
            Vec2::new(ea, lane),
            Vec2::new(ea, end.y),
            end,
        ]
    } else {
        vec![
            start,
            Vec2::new(start.x, sa),
            Vec2::new(lane, sa),
            Vec2::new(lane, ea),
            Vec2::new(end.x, ea),
            end,
        ]
    }
}

fn u_bend_path(start: Vec2, end: Vec2, horiz0: bool, ext: f64) -> Vec<Vec2> {
    if horiz0 {
        vec![start, Vec2::new(ext, start.y), Vec2::new(ext, end.y), end]
    } else {
        vec![start, Vec2::new(start.x, ext), Vec2::new(end.x, ext), end]
    }
}

fn dogleg_path(start: Vec2, end: Vec2, horiz0: bool, sa: f64, ea: f64) -> Vec<Vec2> {
    if horiz0 {
        vec![
            start,
            Vec2::new(sa, start.y),
            Vec2::new(sa, ea),
            Vec2::new(end.x, ea),
            end,
        ]
    } else {
        vec![
            start,
            Vec2::new(start.x, sa),
            Vec2::new(ea, sa),
            Vec2::new(ea, end.y),
            end,
        ]
    }
}

fn axis_exit_variants(stub_pt: Vec2, normal: Vec2, other: Option<Rect>, horiz: bool) -> Vec<f64> {
    let base = if horiz { stub_pt.x } else { stub_pt.y };
    let dir = if horiz { normal.x } else { normal.y };
    let mut out = vec![base];
    if let Some(r) = other {
        let (r_min, r_max) = if horiz {
            (r.x, r.x + r.width)
        } else {
            (r.y, r.y + r.height)
        };
        let cleared = if dir > 0.0 {
            base.max(r_max + BYPASS_PAD)
        } else {
            base.min(r_min - BYPASS_PAD)
        };
        if (cleared - base).abs() > 1.0 {
            out.push(cleared);
        }
    }
    out
}

fn collect_bypass_lanes(start: ResolvedEndpoint, end: ResolvedEndpoint, horiz0: bool) -> Vec<f64> {
    let mut lanes = Vec::with_capacity(6);
    let mid = if horiz0 {
        (start.pos.y + end.pos.y) * 0.5
    } else {
        (start.pos.x + end.pos.x) * 0.5
    };
    lanes.push(mid);

    let span = |r: Rect| {
        if horiz0 {
            (r.y, r.y + r.height)
        } else {
            (r.x, r.x + r.width)
        }
    };
    match (start.target_rect, end.target_rect) {
        (Some(rs), Some(re)) => {
            let (s0, s1) = span(rs);
            let (e0, e1) = span(re);
            if s1 + 8.0 < e0 {
                lanes.push((s1 + e0) * 0.5);
            } else if e1 + 8.0 < s0 {
                lanes.push((e1 + s0) * 0.5);
            }
            lanes.push(s0.min(e0) - BYPASS_PAD);
            lanes.push(s1.max(e1) + BYPASS_PAD);
            lanes.push(s0 - BYPASS_PAD);
            lanes.push(s1 + BYPASS_PAD);
        }
        (Some(r), None) | (None, Some(r)) => {
            let (r0, r1) = span(r);
            lanes.push(r0 - BYPASS_PAD);
            lanes.push(r1 + BYPASS_PAD);
        }
        (None, None) => {}
    }
    lanes
}

fn pick_best_candidate(
    candidates: &[Vec<Vec2>],
    r_start: Option<Rect>,
    r_end: Option<Rect>,
) -> Vec<Vec2> {
    let mut best_score = f64::INFINITY;
    let mut best_idx = 0usize;
    for (idx, cand) in candidates.iter().enumerate() {
        let score = score_candidate(cand, r_start, r_end);
        if score < best_score {
            best_score = score;
            best_idx = idx;
        }
    }
    candidates.get(best_idx).cloned().unwrap_or_default()
}

fn score_candidate(raw: &[Vec2], r_start: Option<Rect>, r_end: Option<Rect>) -> f64 {
    let pts = simplify_polyline(raw);
    let hits = count_obstacle_hits(&pts, r_start, r_end);
    let bends = pts.len().saturating_sub(2);
    let mut length = 0.0;
    for win in pts.windows(2) {
        if let [a, b] = *win {
            length += (b.x - a.x).abs() + (b.y - a.y).abs();
        }
    }
    #[expect(clippy::cast_precision_loss, reason = "small candidate counts to f64")]
    let penalty = (hits as f64) * OBSTACLE_PENALTY + (bends as f64) * BEND_PENALTY;
    penalty + length
}

fn count_obstacle_hits(pts: &[Vec2], r_start: Option<Rect>, r_end: Option<Rect>) -> usize {
    let seg_count = pts.len().saturating_sub(1);
    let mut hits = 0usize;
    for (idx, win) in pts.windows(2).enumerate() {
        let [a, b] = *win else {
            continue;
        };
        if idx > 0
            && let Some(rs) = r_start
            && axis_seg_hits_rect(a, b, rs)
        {
            hits += 1;
        }
        if idx + 1 < seg_count
            && let Some(re) = r_end
            && axis_seg_hits_rect(a, b, re)
        {
            hits += 1;
        }
    }
    hits
}

fn axis_seg_hits_rect(a: Vec2, b: Vec2, r: Rect) -> bool {
    let inset_x = (r.width * 0.25).min(1.0);
    let inset_y = (r.height * 0.25).min(1.0);
    let rect_left = r.x + inset_x;
    let rect_right = r.x + r.width - inset_x;
    let rect_top = r.y + inset_y;
    let rect_bottom = r.y + r.height - inset_y;
    let seg_left = a.x.min(b.x);
    let seg_right = a.x.max(b.x);
    let seg_top = a.y.min(b.y);
    let seg_bottom = a.y.max(b.y);
    seg_right > rect_left && seg_left < rect_right && seg_bottom > rect_top && seg_top < rect_bottom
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
