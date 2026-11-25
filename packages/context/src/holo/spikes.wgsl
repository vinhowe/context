// Diffraction spikes: a lens's aperture spreads each bright point along its blades' edges into
// spikes, and the longer the wavelength the further (red farther out than blue), so each spike
// fringes from blue near the light to red at its tip. Run on the glints (glints.wgsl: the points
// far brighter than what's around them, from the bloom's quarter-size copy), streaked out along six
// spikes (three lines), sampled close enough to be continuous, each colour stretched by its own
// wavelength, fading with distance. Added in the composite (composite.wgsl).
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -3.0), vec2f(-1.0, 1.0), vec2f(3.0, 1.0));
  return vec4f(p[i], 0.0, 1.0);
}
struct P { texel: vec2f, first: f32, pad: f32 };
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> p: P;

fn at(uv: vec2f) -> vec3f { return textureSampleLevel(src, samp, uv, 0.0).rgb; }

@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let uv = fc.xy * p.texel;
  var col = vec3f(0.0);
  for (var a = 0; a < 3; a++) {
    let ang = 0.5235988 + f32(a) * 1.0471976;
    let dir = vec2f(cos(ang), sin(ang)) * p.texel;
    for (var i = 1; i <= 32; i++) {
      let d = f32(i) * 1.6;
      let w = 1.0 / (1.0 + d * 0.25);
      for (var side = -1.0; side <= 1.0; side += 2.0) {
        let o = dir * d * side;
        col += vec3f(at(uv + o * 1.0).r, at(uv + o * 0.86).g, at(uv + o * 0.72).b) * w;
      }
    }
  }
  return vec4f(col * 0.016, 1.0);
}
