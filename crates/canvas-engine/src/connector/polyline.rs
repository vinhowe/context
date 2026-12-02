//! Pure polyline simplification, adaptive quadratic corner rounding, and arrowhead shaft trimming.

use canvas_math::Vec2;

const MAX_CORNER_RADIUS: f64 = 12.0;
const ARC_SUBDIVISIONS: usize = 6;

/// Remove near-duplicate vertices and redundant collinear interior points.
#[must_use]
pub(super) fn simplify_polyline(raw: &[Vec2]) -> Vec<Vec2> {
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

/// Tessellate orthogonal elbows into smooth `FigJam`-style quadratic arcs with adaptive radius
/// (`<= 12px` and `<= 45%` of each adjacent segment so neighboring bends never overlap).
#[must_use]
pub(super) fn round_polyline_corners(ortho: &[Vec2]) -> Vec<Vec2> {
    if ortho.len() <= 2 {
        return ortho.to_vec();
    }
    let Some(&first) = ortho.first() else {
        return Vec::new();
    };
    let Some(&last) = ortho.last() else {
        return ortho.to_vec();
    };
    let mut out = Vec::with_capacity(ortho.len() * (ARC_SUBDIVISIONS + 1));
    out.push(first);

    for win in ortho.windows(3) {
        let [prev, curr, next] = *win else {
            continue;
        };
        let v_in = curr - prev;
        let v_out = next - curr;
        let len_in = v_in.length_sq().sqrt();
        let len_out = v_out.length_sq().sqrt();
        let radius = MAX_CORNER_RADIUS.min(len_in * 0.45).min(len_out * 0.45);
        if radius < 0.75 || len_in < 1e-4 || len_out < 1e-4 {
            push_dedup(&mut out, curr);
            continue;
        }
        let a = curr - v_in.scale(radius / len_in);
        let b = curr + v_out.scale(radius / len_out);
        #[expect(clippy::cast_precision_loss, reason = "small arc subdivision count")]
        let inv_n = 1.0 / (ARC_SUBDIVISIONS as f64);
        for step in 0..=ARC_SUBDIVISIONS {
            #[expect(clippy::cast_precision_loss, reason = "small arc step")]
            let t = (step as f64) * inv_n;
            let mt = 1.0 - t;
            let pt = a.scale(mt * mt) + curr.scale(2.0 * mt * t) + b.scale(t * t);
            push_dedup(&mut out, pt);
        }
    }

    push_dedup(&mut out, last);
    out
}

pub(super) fn trim_polyline_start(pts: &mut Vec<Vec2>, mut dist: f64) {
    while pts.len() >= 2 && dist > 1e-6 {
        let (Some(&a), Some(&b)) = (pts.first(), pts.get(1)) else {
            break;
        };
        let seg = b - a;
        let len = seg.length_sq().sqrt();
        if len > dist + 0.25 {
            if let Some(first) = pts.first_mut() {
                *first = a + seg.scale(dist / len);
            }
            break;
        }
        if pts.len() == 2 {
            break;
        }
        pts.remove(0);
        dist -= len;
    }
}

pub(super) fn trim_polyline_end(pts: &mut Vec<Vec2>, mut dist: f64) {
    while pts.len() >= 2 && dist > 1e-6 {
        let len_pts = pts.len();
        let (Some(&a), Some(&b)) = (pts.get(len_pts - 2), pts.last()) else {
            break;
        };
        let seg = a - b;
        let len = seg.length_sq().sqrt();
        if len > dist + 0.25 {
            if let Some(last) = pts.last_mut() {
                *last = b + seg.scale(dist / len);
            }
            break;
        }
        if len_pts == 2 {
            break;
        }
        pts.pop();
        dist -= len;
    }
}

fn is_collinear(a: Vec2, b: Vec2, c: Vec2) -> bool {
    let ab = b - a;
    let bc = c - b;
    let cross = (ab.x * bc.y - ab.y * bc.x).abs();
    let dot = ab.x * bc.x + ab.y * bc.y;
    cross < 1e-3 && dot >= 0.0
}

fn push_dedup(out: &mut Vec<Vec2>, pt: Vec2) {
    if out
        .last()
        .is_none_or(|prev| (*prev - pt).length_sq() > 0.04)
    {
        out.push(pt);
    }
}
