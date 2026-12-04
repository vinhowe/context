/// Analytical shortest distance and curve parameter `t in [0, 1]` from `pos` to quadratic Bezier `(p0, ctrl, p1)`.
/// Matches `SD_QUAD_BEZIER_WGSL` and `InkShaders.metal` 1:1.
#[must_use]
pub(super) fn sd_quad_bezier(
    pos: (f32, f32),
    p0: (f32, f32),
    ctrl: (f32, f32),
    p1: (f32, f32),
) -> (f32, f32) {
    let aa = (ctrl.0 - p0.0, ctrl.1 - p0.1);
    let bb = (p0.0 - 2.0 * ctrl.0 + p1.0, p0.1 - 2.0 * ctrl.1 + p1.1);
    let bb_dot = dot2(bb, bb);
    if bb_dot < 0.0016 {
        let pa = (pos.0 - p0.0, pos.1 - p0.1);
        let ca = (p1.0 - p0.0, p1.1 - p0.1);
        let param_t = (dot2(pa, ca) / dot2(ca, ca).max(1e-4)).clamp(0.0, 1.0);
        let dx = pa.0 - ca.0 * param_t;
        let dy = pa.1 - ca.1 * param_t;
        return ((dx * dx + dy * dy).sqrt(), param_t);
    }
    let cc = (aa.0 * 2.0, aa.1 * 2.0);
    let dd = (p0.0 - pos.0, p0.1 - pos.1);
    let kk = 1.0 / bb_dot;
    let kx = kk * dot2(aa, bb);
    let ky = kk * (2.0 * dot2(aa, aa) + dot2(dd, bb)) / 3.0;
    let kz = kk * dot2(dd, aa);

    let dep_p = ky - kx * kx;
    let dep_p3 = dep_p * dep_p * dep_p;
    let dep_q = kx * (2.0 * kx * kx - 3.0 * ky) + kz;
    let disc = dep_q * dep_q + 4.0 * dep_p3;
    if disc >= 0.0 {
        let sh = disc.sqrt();
        let param_t =
            ((0.5 * (sh - dep_q)).cbrt() + (0.5 * (-sh - dep_q)).cbrt() - kx).clamp(0.0, 1.0);
        return (eval_dist_sq(dd, cc, bb, param_t).sqrt(), param_t);
    }

    let rad = (-dep_p).max(1e-12).sqrt();
    let theta = (dep_q / (dep_p * rad * 2.0).min(-1e-12))
        .clamp(-1.0, 1.0)
        .acos()
        / 3.0;
    let cos_v = theta.cos();
    let sin_v = theta.sin() * 1.732_050_8;
    let roots = [
        ((cos_v + cos_v) * rad - kx).clamp(0.0, 1.0),
        ((-sin_v - cos_v) * rad - kx).clamp(0.0, 1.0),
        ((sin_v - cos_v) * rad - kx).clamp(0.0, 1.0),
    ];
    let mut best_t = roots[0];
    let mut best_d = eval_dist_sq(dd, cc, bb, best_t);
    for &cand_t in &roots[1..] {
        let cand_d = eval_dist_sq(dd, cc, bb, cand_t);
        if cand_d < best_d {
            best_d = cand_d;
            best_t = cand_t;
        }
    }
    (best_d.max(0.0).sqrt(), best_t)
}

fn dot2(lhs: (f32, f32), rhs: (f32, f32)) -> f32 {
    lhs.0 * rhs.0 + lhs.1 * rhs.1
}

fn eval_dist_sq(dd: (f32, f32), cc: (f32, f32), bb: (f32, f32), param_t: f32) -> f32 {
    let qx = dd.0 + (cc.0 + bb.0 * param_t) * param_t;
    let qy = dd.1 + (cc.1 + bb.1 * param_t) * param_t;
    qx * qx + qy * qy
}

/// Mirror of `ink_join_clipped` in WGSL and Metal: clips protruding semicircular endcaps at
/// interior C1 midpoint joins (`clip_start` / `clip_end`) with zero overlap or gap.
#[must_use]
pub(super) fn ink_join_clipped(
    pos: (f32, f32),
    curve: ((f32, f32), (f32, f32), (f32, f32)),
    param_t: f32,
    clip: (bool, bool),
) -> bool {
    let (p0, ctrl, p1) = curve;
    let (clip_start, clip_end) = clip;
    let chord = (p1.0 - p0.0, p1.1 - p0.1);
    if clip_start && param_t <= 1e-4 {
        let ts = (ctrl.0 - p0.0, ctrl.1 - p0.1);
        let t_start = if dot2(ts, ts) > 1e-6 { ts } else { chord };
        if dot2((pos.0 - p0.0, pos.1 - p0.1), t_start) <= 0.0 {
            return true;
        }
    }
    if clip_end && param_t >= 1.0 - 1e-4 {
        let te = (p1.0 - ctrl.0, p1.1 - ctrl.1);
        let t_end = if dot2(te, te) > 1e-6 { te } else { chord };
        if dot2((pos.0 - p1.0, pos.1 - p1.1), t_end) > 0.0 {
            return true;
        }
    }
    false
}
