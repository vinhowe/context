// The scene and its bloom, tone-mapped, for the page (holo/gpu.ts).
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
fn aces(x: vec3f) -> vec3f {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}
fn sdBox(p: vec2f, b: vec2f, r: f32) -> f32 {
  let q = abs(p) - b + vec2f(r);
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r;
}
@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let uv = fc.xy * c.texel;
  let s = textureSampleLevel(scene, samp, uv, 0.0).rgb;
  let b = textureSampleLevel(bloom, samp, uv, 0.0).rgb / 4.0;
  let k = textureSampleLevel(spikes, samp, uv, 0.0).rgb;
  var col = aces((mix(s, b, c.strength) + k) * c.exposure);
  col = pow(col, vec3f(1.0 / 2.2));
  // Grain, a touch, which also dithers away banding.
  let n = fract(sin(dot(fc.xy, vec2f(12.9898, 78.233))) * 43758.5453) - 0.5;
  col = max(col + vec3f(n * 0.018), vec3f(0.0));
  let px = fc.xy / c.dpr - vec2f(c.margin);
  let inside = 1.0 - smoothstep(-0.5, 0.5, sdBox(px - c.size * 0.5, c.size * 0.5, 16.0));
  // Past the card, the glow fades out before the canvas ends (else it stops dead, a box).
  let edge = min(min(px.x, px.y), min(c.size.x - px.x, c.size.y - px.y)) + c.margin;
  let glow = col * smoothstep(0.0, c.margin * 0.9, edge);
  let out = mix(glow, col, inside);
  let a = max(inside, clamp(max(out.r, max(out.g, out.b)), 0.0, 1.0));
  return vec4f(out, a);
}
