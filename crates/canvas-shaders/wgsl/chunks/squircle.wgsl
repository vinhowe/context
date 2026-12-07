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

// Soft-corner rhombus/diamond SDF bounded by half-axes `b` with corner radius `r`.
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
