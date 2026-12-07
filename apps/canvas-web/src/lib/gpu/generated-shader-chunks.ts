// GENERATED FILE — DO NOT EDIT. Run `cargo run -p canvas-shaders` to regenerate.
// Shared WGSL shader chunks (validated by Naga).

export const COLOR_MATH_WGSL = /* wgsl */ `
// Unified WGSL color conversion utilities for:
//   surface_mode = 0: clamped 8-bit sRGB gamma (Web 8-bit sRGB & iPad 8-bit sRGB)
//   surface_mode = 1: extended sRGB gamma (WebGPU rgba16float + colorSpace: "srgb")
//   surface_mode = 2: clamped 8-bit Display P3 gamma (WebGPU 8-bit Display P3)
//   surface_mode = 3: extended linear sRGB / scRGB passthrough (iPad Metal rgba16Float EDR)

fn linear_channel_to_srgb(v: f32) -> f32 {
  let c = clamp(v, 0.0, 1.0);
  if (c <= 0.0031308) {
    return c * 12.92;
  }
  return 1.055 * pow(c, 1.0 / 2.4) - 0.055;
}

fn linear_to_srgb(rgb: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    linear_channel_to_srgb(rgb.r),
    linear_channel_to_srgb(rgb.g),
    linear_channel_to_srgb(rgb.b),
  );
}

fn srgb_channel_to_linear(v: f32) -> f32 {
  let c = clamp(v, 0.0, 1.0);
  if (c <= 0.04045) {
    return c / 12.92;
  }
  return pow((c + 0.055) / 1.055, 2.4);
}

fn srgb_to_linear(rgb: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    srgb_channel_to_linear(rgb.r),
    srgb_channel_to_linear(rgb.g),
    srgb_channel_to_linear(rgb.b),
  );
}

fn linear_channel_to_extended_srgb(v: f32) -> f32 {
  let a = abs(v);
  let e = select(1.055 * pow(a, 1.0 / 2.4) - 0.055, a * 12.92, a <= 0.0031308);
  return select(e, -e, v < 0.0);
}

fn linear_to_extended_srgb(rgb: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    linear_channel_to_extended_srgb(rgb.r),
    linear_channel_to_extended_srgb(rgb.g),
    linear_channel_to_extended_srgb(rgb.b),
  );
}

fn extended_srgb_channel_to_linear(v: f32) -> f32 {
  let a = abs(v);
  let l = select(pow((a + 0.055) / 1.055, 2.4), a / 12.92, a <= 0.04045);
  return select(l, -l, v < 0.0);
}

fn extended_srgb_to_linear(rgb: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    extended_srgb_channel_to_linear(rgb.r),
    extended_srgb_channel_to_linear(rgb.g),
    extended_srgb_channel_to_linear(rgb.b),
  );
}

fn oklch_to_linear(l: f32, c: f32, h_deg: f32) -> vec3<f32> {
  let h = h_deg * 0.01745329252;
  let a = c * cos(h);
  let b = c * sin(h);

  let l_ = l + 0.39633778 * a + 0.21580376 * b;
  let m_ = l - 0.10556135 * a - 0.06385417 * b;
  let s_ = l - 0.08948418 * a - 1.2914855 * b;

  let l3 = l_ * l_ * l_;
  let m3 = m_ * m_ * m_;
  let s3 = s_ * s_ * s_;

  return vec3<f32>(
    4.0767417 * l3 - 3.3077116 * m3 + 0.23096994 * s3,
    -1.268438 * l3 + 2.6097574 * m3 - 0.34131938 * s3,
    -0.0041960863 * l3 - 0.7034186 * m3 + 1.7076147 * s3,
  );
}

fn linear_srgb_to_linear_p3(rgb: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    0.8224620 * rgb.r + 0.1775380 * rgb.g,
    0.0331942 * rgb.r + 0.9668058 * rgb.g,
    0.0170826 * rgb.r + 0.0723974 * rgb.g + 0.9105200 * rgb.b,
  );
}

fn encode_surface_rgb(lin: vec3<f32>, surface_mode: f32) -> vec3<f32> {
  if (surface_mode > 2.5) {
    return lin;
  }
  if (surface_mode > 1.5) {
    return linear_to_srgb(linear_srgb_to_linear_p3(lin));
  }
  if (surface_mode > 0.5) {
    return linear_to_extended_srgb(lin);
  }
  return linear_to_srgb(lin);
}

fn encode_srgb_const(srgb: vec3<f32>, surface_mode: f32) -> vec3<f32> {
  if (surface_mode > 2.5) {
    return srgb_to_linear(srgb);
  }
  return srgb;
}

fn encode_srgb_tex_to_surface(premult: vec4<f32>, surface_mode: f32) -> vec4<f32> {
  if (surface_mode <= 1.5 || surface_mode > 2.5 || premult.a <= 0.0001) {
    return premult;
  }
  let unpremult = premult.rgb / premult.a;
  let p3 = linear_to_srgb(linear_srgb_to_linear_p3(extended_srgb_to_linear(unpremult)));
  return vec4<f32>(p3 * premult.a, premult.a);
}

fn oklch_to_surface(l: f32, c: f32, h_deg: f32, surface_mode: f32) -> vec3<f32> {
  return encode_surface_rgb(oklch_to_linear(l, c, h_deg), surface_mode);
}
`;

export const SD_ROUND_BOX_WGSL = /* wgsl */ `
// Shared Apple-matched continuous squircle SDF (superellipse(1.7) with 1.5x lead-in).
fn sd_round_box(p: vec2<f32>, b: vec2<f32>, r: f32) -> f32 {
  let m = min(b.x, b.y);
  let rc = min(r, m);
  if (rc <= 0.001) {
    let q0 = abs(p) - b;
    return length(max(q0, vec2<f32>(0.0))) + min(max(q0.x, q0.y), 0.0);
  }
  let lead = min(rc * 1.5, m);
  let t = clamp((lead / rc - 1.0) * 2.0, 0.0, 1.0);
  let exp_p = mix(2.0, 3.2490096, t);
  let q = abs(p) - b + vec2<f32>(lead);
  if (q.x <= 0.0 || q.y <= 0.0) {
    return max(q.x, q.y) - lead;
  }
  let u = q.x / lead;
  let v = q.y / lead;
  let up = pow(u, exp_p);
  let vp = pow(v, exp_p);
  let sp = up + vp;
  let s = pow(sp, 1.0 / exp_p);
  let grad = max((s / max(sp, 1e-12)) * length(vec2<f32>(up / u, vp / v)), 0.001);
  return (s - 1.0) * lead / grad;
}

// Gradient-normalized ellipse SDF (exact pixel distance along arbitrary aspect-ratio ellipses).
fn sd_ellipse(p: vec2<f32>, b: vec2<f32>) -> f32 {
  let sb = max(b, vec2<f32>(0.001));
  let k0 = length(p / sb);
  if (k0 < 1e-5) {
    return -min(sb.x, sb.y);
  }
  let k1 = length(p / (sb * sb));
  return k0 * (k0 - 1.0) / max(k1, 1e-6);
}

// Soft-corner rhombus/diamond SDF bounded by half-axes \`b\` with corner radius \`r\`.
fn sd_diamond(p: vec2<f32>, b: vec2<f32>, r: f32) -> f32 {
  let sb = max(b, vec2<f32>(0.001));
  let edge_len = length(sb);
  let area = max(sb.x * sb.y, 1e-4);
  let rc = min(max(r, 0.0), 0.25 * area / max(edge_len, 1e-4));
  let scale = max(0.05, 1.0 - (rc * edge_len) / area);
  let bs = sb * scale;
  let q = abs(p);
  let pa = q - vec2<f32>(bs.x, 0.0);
  let ba = vec2<f32>(-bs.x, bs.y);
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  let dist = length(pa - ba * h);
  let inside = (q.x * bs.y + q.y * bs.x) < (bs.x * bs.y);
  return select(dist, -dist, inside) - rc;
}

fn sd_card_shape(shape_kind: f32, p: vec2<f32>, b: vec2<f32>, r: f32) -> f32 {
  if (shape_kind >= 1.5) {
    return sd_diamond(p, b, r);
  }
  if (shape_kind >= 0.5) {
    return sd_ellipse(p, b);
  }
  return sd_round_box(p, b, r);
}
`;

export const SD_QUAD_BEZIER_WGSL = /* wgsl */ `
// Analytical quadratic Bezier SDF shared by ink and ink_atlas shaders.
// Returns vec2(shortest_distance_px, curve_t_in_0_1); falls back cleanly to linear capsule
// when quadratic curvature is sub-pixel.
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

// Clip protruding semicircular endcaps at interior C1 midpoint joins so adjacent Bezier spans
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
