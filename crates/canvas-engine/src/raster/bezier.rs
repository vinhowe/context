/// Precomputed per-segment quadratic Bézier solver & tight OBB rejector.
/// Matches `SD_QUAD_BEZIER_WGSL` and `InkShaders.metal` 1:1 while hoisting all
/// pixel-invariant curve coefficients out of the raster scanline loop.
pub(super) struct PreparedQuadBezier {
    p0: (f32, f32),
    ctrl: (f32, f32),
    p1: (f32, f32),
    is_linear: bool,
    ca: (f32, f32),
    inv_ca_dot: f32,
    aa: (f32, f32),
    bb: (f32, f32),
    cc: (f32, f32),
    kk: f32,
    kx: f32,
    two_aa_dot: f32,
    dir: (f32, f32),
    nrm: (f32, f32),
    min_u: f32,
    max_u: f32,
    min_v: f32,
    max_v: f32,
}

impl PreparedQuadBezier {
    #[must_use]
    pub(super) fn new(p0: (f32, f32), ctrl: (f32, f32), p1: (f32, f32), margin: f32) -> Self {
        let aa = (ctrl.0 - p0.0, ctrl.1 - p0.1);
        let bb = (p0.0 - 2.0 * ctrl.0 + p1.0, p0.1 - 2.0 * ctrl.1 + p1.1);
        let bb_dot = dot2(bb, bb);
        let is_linear = bb_dot < 0.0016;
        let ca = (p1.0 - p0.0, p1.1 - p0.1);
        let ca_dot = dot2(ca, ca);
        let inv_ca_dot = 1.0 / ca_dot.max(1e-4);
        let kk = if is_linear { 0.0 } else { 1.0 / bb_dot };
        let kx = kk * dot2(aa, bb);
        let two_aa_dot = 2.0 * dot2(aa, aa);
        let cc = (aa.0 * 2.0, aa.1 * 2.0);

        let chord_len = ca_dot.sqrt();
        let dir = if chord_len > 1e-4 {
            (ca.0 / chord_len, ca.1 / chord_len)
        } else {
            (1.0, 0.0)
        };
        let nrm = (-dir.1, dir.0);
        let c_u = dot2(aa, dir);
        let c_v = dot2(aa, nrm);
        Self {
            p0,
            ctrl,
            p1,
            is_linear,
            ca,
            inv_ca_dot,
            aa,
            bb,
            cc,
            kk,
            kx,
            two_aa_dot,
            dir,
            nrm,
            min_u: chord_len.min(c_u).min(0.0) - margin,
            max_u: chord_len.max(c_u).max(0.0) + margin,
            min_v: c_v.min(0.0) - margin,
            max_v: c_v.max(0.0) + margin,
        }
    }

    #[inline]
    pub(super) fn obb_contains(&self, pos: (f32, f32)) -> bool {
        let dx = pos.0 - self.p0.0;
        let dy = pos.1 - self.p0.1;
        let v = dx * self.nrm.0 + dy * self.nrm.1;
        if v < self.min_v || v > self.max_v {
            return false;
        }
        let u = dx * self.dir.0 + dy * self.dir.1;
        u >= self.min_u && u <= self.max_u
    }

    #[inline]
    pub(super) fn sd(&self, pos: (f32, f32)) -> (f32, f32) {
        if self.is_linear {
            let pa = (pos.0 - self.p0.0, pos.1 - self.p0.1);
            let param_t = (dot2(pa, self.ca) * self.inv_ca_dot).clamp(0.0, 1.0);
            let dx = pa.0 - self.ca.0 * param_t;
            let dy = pa.1 - self.ca.1 * param_t;
            return ((dx * dx + dy * dy).sqrt(), param_t);
        }
        let dd = (self.p0.0 - pos.0, self.p0.1 - pos.1);
        let ky = self.kk * (self.two_aa_dot + dot2(dd, self.bb)) * (1.0 / 3.0);
        let kz = self.kk * dot2(dd, self.aa);
        let kx = self.kx;

        let dep_p = ky - kx * kx;
        let dep_p3 = dep_p * dep_p * dep_p;
        let dep_q = kx * (2.0 * kx * kx - 3.0 * ky) + kz;
        let disc = dep_q * dep_q + 4.0 * dep_p3;
        if disc >= 0.0 {
            let sh = disc.sqrt();
            let param_t =
                ((0.5 * (sh - dep_q)).cbrt() + (0.5 * (-sh - dep_q)).cbrt() - kx).clamp(0.0, 1.0);
            return (eval_dist_sq(dd, self.cc, self.bb, param_t).sqrt(), param_t);
        }

        let rad = (-dep_p).max(1e-12).sqrt();
        let theta = (dep_q / (dep_p * rad * 2.0).min(-1e-12))
            .clamp(-1.0, 1.0)
            .acos()
            * (1.0 / 3.0);
        let cos_v = theta.cos();
        let sin_v = theta.sin() * 1.732_050_8;
        let roots = [
            ((cos_v + cos_v) * rad - kx).clamp(0.0, 1.0),
            ((-sin_v - cos_v) * rad - kx).clamp(0.0, 1.0),
            ((sin_v - cos_v) * rad - kx).clamp(0.0, 1.0),
        ];
        let mut best_t = roots[0];
        let mut best_d = eval_dist_sq(dd, self.cc, self.bb, best_t);
        for &cand_t in &roots[1..] {
            let cand_d = eval_dist_sq(dd, self.cc, self.bb, cand_t);
            if cand_d < best_d {
                best_d = cand_d;
                best_t = cand_t;
            }
        }
        (best_d.max(0.0).sqrt(), best_t)
    }

    #[inline]
    pub(super) fn join_clipped(&self, pos: (f32, f32), param_t: f32, clip: (bool, bool)) -> bool {
        ink_join_clipped(pos, (self.p0, self.ctrl, self.p1), param_t, clip)
    }
}

#[inline]
fn dot2(lhs: (f32, f32), rhs: (f32, f32)) -> f32 {
    lhs.0 * rhs.0 + lhs.1 * rhs.1
}

#[inline]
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
