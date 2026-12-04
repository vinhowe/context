// Analytical quadratic Bezier SDF shared by INK_WGSL and INK_ATLAS_WGSL
// (1:1 parity with apps/canvas-ipad/Sources/InkShaders.metal).
// Returns vec2(shortest_distance_px, curve_t_in_0_1); falls back cleanly to linear capsule
// when the quadratic curvature is sub-pixel (e.g., straight connectors, math strokes, or flat spans).
export const SD_QUAD_BEZIER_WGSL = /* wgsl */ `
fn cbrt_signed(v: f32) -> f32 {
  return select(sign(v) * pow(abs(v), 1.0 / 3.0), 0.0, abs(v) < 1e-12);
}

fn sd_quad_bezier(pos: vec2<f32>, a: vec2<f32>, b: vec2<f32>, c: vec2<f32>) -> vec2<f32> {
  let aa = b - a;
  let bb = a - 2.0 * b + c;
  let bb_dot = dot(bb, bb);
  if (bb_dot < 0.0016) {
    let pa = pos - a;
    let ca = c - a;
    let t = clamp(dot(pa, ca) / max(dot(ca, ca), 0.0001), 0.0, 1.0);
    return vec2<f32>(length(pa - ca * t), t);
  }
  let cc = aa * 2.0;
  let dd = a - pos;
  let kk = 1.0 / bb_dot;
  let kx = kk * dot(aa, bb);
  let ky = kk * (2.0 * dot(aa, aa) + dot(dd, bb)) / 3.0;
  let kz = kk * dot(dd, aa);

  let p = ky - kx * kx;
  let p3 = p * p * p;
  let q = kx * (2.0 * kx * kx - 3.0 * ky) + kz;
  let h = q * q + 4.0 * p3;

  if (h >= 0.0) {
    let sh = sqrt(h);
    let x = (vec2<f32>(sh, -sh) - q) * 0.5;
    let t = clamp(cbrt_signed(x.x) + cbrt_signed(x.y) - kx, 0.0, 1.0);
    let q_pt = dd + (cc + bb * t) * t;
    return vec2<f32>(length(q_pt), t);
  }

  let z = sqrt(max(-p, 1e-12));
  let v = acos(clamp(q / min(p * z * 2.0, -1e-12), -1.0, 1.0)) / 3.0;
  let m = cos(v);
  let n = sin(v) * 1.732050808;
  let roots = clamp(vec3<f32>(m + m, -n - m, n - m) * z - vec3<f32>(kx), vec3<f32>(0.0), vec3<f32>(1.0));

  let q0 = dd + (cc + bb * roots.x) * roots.x;
  let d0 = dot(q0, q0);
  let q1 = dd + (cc + bb * roots.y) * roots.y;
  let d1 = dot(q1, q1);
  let q2 = dd + (cc + bb * roots.z) * roots.z;
  let d2 = dot(q2, q2);

  var best_d = d0;
  var best_t = roots.x;
  if (d1 < best_d) {
    best_d = d1;
    best_t = roots.y;
  }
  if (d2 < best_d) {
    best_d = d2;
    best_t = roots.z;
  }
  return vec2<f32>(sqrt(max(best_d, 0.0)), best_t);
}

// Clip protruding semicircular endcaps at interior C1 midpoint joins so adjacent Bézier spans
// partition the shared normal plane with zero AA-fringe or translucent double-blending.
fn ink_join_clipped(
  pos: vec2<f32>,
  a: vec2<f32>,
  ctrl: vec2<f32>,
  b: vec2<f32>,
  t: f32,
  clip_flags: f32,
) -> bool {
  if (clip_flags < 0.5) {
    return false;
  }
  let clip_start = (clip_flags < 1.5) || (clip_flags >= 2.5);
  let clip_end = clip_flags >= 1.5;
  if (clip_start && t <= 1e-4) {
    let ts = ctrl - a;
    let t_start = select(b - a, ts, dot(ts, ts) > 1e-6);
    if (dot(pos - a, t_start) <= 0.0) {
      return true;
    }
  }
  if (clip_end && t >= 1.0 - 1e-4) {
    let te = b - ctrl;
    let t_end = select(b - a, te, dot(te, te) > 1e-6);
    if (dot(pos - b, t_end) > 0.0) {
      return true;
    }
  }
  return false;
}
`;
