/**
 * Shared Apple-matched continuous squircle SDF (`superellipse(1.7)` with 1.5x lead-in).
 *
 * Matches CSS `corner-shape: superellipse(1.7)` with `1.5x` radius compensation and Apple's
 * `RoundedRectangle(cornerRadius:, style: .continuous)` to ~0.008r RMSE while smoothly blending
 * back to an exact circular arc (`p = 2.0`) as `r -> min(b.x, b.y)` so pills and circles stay true.
 */

export const SQUIRCLE_LEAD_SCALE = 1.5;
export const SQUIRCLE_EXPONENT = 2 ** 1.7; // 3.249009585424942

export const SD_ROUND_BOX_WGSL = /* wgsl */ `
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
`;

/** CPU reference mirror of `SD_ROUND_BOX_WGSL` for geometry invariants and parity tests. */
export function evalContinuousSquircleSdf(
  p: readonly [number, number],
  b: readonly [number, number],
  r: number,
): number {
  const [px, py] = p;
  const [bx, by] = b;
  const m = Math.min(bx, by);
  const rc = Math.min(r, m);
  if (rc <= 0.001) {
    const qx = Math.abs(px) - bx;
    const qy = Math.abs(py) - by;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0);
  }
  const lead = Math.min(rc * SQUIRCLE_LEAD_SCALE, m);
  const t = Math.max(0, Math.min(1, (lead / rc - 1) * 2));
  const expP = 2 + (SQUIRCLE_EXPONENT - 2) * t;
  const qx = Math.abs(px) - bx + lead;
  const qy = Math.abs(py) - by + lead;
  if (qx <= 0 || qy <= 0) {
    return Math.max(qx, qy) - lead;
  }
  const u = qx / lead;
  const v = qy / lead;
  const s = (u ** expP + v ** expP) ** (1 / expP);
  const du = (u / s) ** (expP - 1);
  const dv = (v / s) ** (expP - 1);
  const grad = Math.max(Math.hypot(du, dv), 0.001);
  return ((s - 1) * lead) / grad;
}
