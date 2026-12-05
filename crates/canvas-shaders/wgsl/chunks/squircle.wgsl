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
  let s = pow(pow(u, exp_p) + pow(v, exp_p), 1.0 / exp_p);
  let du = pow(u / s, exp_p - 1.0);
  let dv = pow(v / s, exp_p - 1.0);
  let grad = max(length(vec2<f32>(du, dv)), 0.001);
  return (s - 1.0) * lead / grad;
}
