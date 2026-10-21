// Bloom, up a halving (holo/gpu.ts).
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -3.0), vec2f(-1.0, 1.0), vec2f(3.0, 1.0));
  return vec4f(p[i], 0.0, 1.0);
}
struct P { texel: vec2f, first: f32, pad: f32 };
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> p: P;
@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let uv = fc.xy * p.texel * 0.5;
  let t = p.texel;
  var s = textureSampleLevel(src, samp, uv, 0.0).rgb * 4.0;
  s += (textureSampleLevel(src, samp, uv + t * vec2f(0.0, -1.0), 0.0).rgb + textureSampleLevel(src, samp, uv + t * vec2f(-1.0, 0.0), 0.0).rgb
      + textureSampleLevel(src, samp, uv + t * vec2f(1.0, 0.0), 0.0).rgb + textureSampleLevel(src, samp, uv + t * vec2f(0.0, 1.0), 0.0).rgb) * 2.0;
  s += textureSampleLevel(src, samp, uv + t * vec2f(-1.0, -1.0), 0.0).rgb + textureSampleLevel(src, samp, uv + t * vec2f(1.0, -1.0), 0.0).rgb
     + textureSampleLevel(src, samp, uv + t * vec2f(-1.0, 1.0), 0.0).rgb + textureSampleLevel(src, samp, uv + t * vec2f(1.0, 1.0), 0.0).rgb;
  return vec4f(s / 16.0, 1.0);
}
