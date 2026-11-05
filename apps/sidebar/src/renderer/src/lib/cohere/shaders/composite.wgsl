// The scene, its bloom and its spikes, tone-mapped (AgX), for the page (holo/gpu.ts).
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -3.0), vec2f(-1.0, 1.0), vec2f(3.0, 1.0));
  return vec4f(p[i], 0.0, 1.0);
}
struct C { texel: vec2f, size: vec2f, margin: f32, dpr: f32, strength: f32, exposure: f32 };
@group(0) @binding(0) var scene: texture_2d<f32>;
@group(0) @binding(1) var bloom: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var<uniform> c: C;
@group(0) @binding(4) var spikes: texture_2d<f32>;
@group(0) @binding(5) var print: texture_2d<f32>;
// AgX (Troy Sobotka's, as Blender has it; this fit by Benjamin Wrensch), its "punchy" look: the
// light into a log space with its primaries pulled in a little, a contrast curve, back out, so very
// bright light goes smoothly to white keeping its hue (where a curve on each channel alone skews it,
// blue to purple, and clips). The result is already for display: no gamma after.
fn agxCurve(x: vec3f) -> vec3f {
  let x2 = x * x;
  let x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
fn agx(c: vec3f) -> vec3f {
  let inset = mat3x3f(
    vec3f(0.842479062253094, 0.0423282422610123, 0.0423756549057051),
    vec3f(0.0784335999999992, 0.878468636469772, 0.0784336),
    vec3f(0.0792237451477643, 0.0791661274605434, 0.879142973793104));
  let outset = mat3x3f(
    vec3f(1.19687900512017, -0.0528968517574562, -0.0529716355144438),
    vec3f(-0.0980208811401368, 1.15190312990417, -0.0980434501171241),
    vec3f(-0.0990297440797205, -0.0989611768448433, 1.15107367264116));
  let lo = -12.47393;
  let hi = 4.026069;
  let v = (clamp(log2(max(inset * c, vec3f(1e-10))), vec3f(lo), vec3f(hi)) - lo) / (hi - lo);
  // The punchy look: more contrast and colour.
  var w = pow(max(agxCurve(v), vec3f(0.0)), vec3f(1.35));
  let luma = dot(w, vec3f(0.2126, 0.7152, 0.0722));
  w = luma + 1.4 * (w - luma);
  return clamp(outset * w, vec3f(0.0), vec3f(1.0));
}
fn sdBox(p: vec2f, b: vec2f, r: f32) -> f32 {
  let q = abs(p) - b + vec2f(r);
  let k = max(q, vec2f(0.0));
  let k2 = k * k;
  return sqrt(sqrt(k2.x * k2.x + k2.y * k2.y)) + min(max(q.x, q.y), 0.0) - r;
}
@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let uv = fc.xy * c.texel;
  let s = textureSampleLevel(scene, samp, uv, 0.0).rgb;
  let b = textureSampleLevel(bloom, samp, uv, 0.0).rgb / 4.0;
  let k = textureSampleLevel(spikes, samp, uv, 0.0).rgb;
  let p = textureSampleLevel(print, samp, uv, 0.0).rgb;
  var col = agx((mix(s, b, c.strength) + k + p) * c.exposure);
  // Grain, a touch, which also dithers away banding.
  let n = fract(sin(dot(fc.xy, vec2f(12.9898, 78.233))) * 43758.5453) - 0.5;
  col = max(col + vec3f(n * 0.018), vec3f(0.0));
  let px = fc.xy / c.dpr - vec2f(c.margin);
  let inside = 1.0 - smoothstep(-0.5, 0.5, sdBox(px - c.size * 0.5, c.size * 0.5, 28.0));
  // Past the card, the glow fades out before the canvas ends (else it stops dead, a box).
  let edge = min(min(px.x, px.y), min(c.size.x - px.x, c.size.y - px.y)) + c.margin;
  let glow = col * smoothstep(0.0, c.margin * 0.9, edge);
  let out = mix(glow, col, inside);
  let a = max(inside, clamp(max(out.r, max(out.g, out.b)), 0.0, 1.0));
  return vec4f(out, a);
}
