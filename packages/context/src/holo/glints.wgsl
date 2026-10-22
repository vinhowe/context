// The glints a lens would spike (spikes.wgsl): points far brighter than what's around them, not
// lit areas (a broad glare smeared along spikes is a box, not a star). From the bloom's
// quarter-size copy of the scene: each pixel less the mean of a ring around it, kept where what's
// left is well past white.
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -3.0), vec2f(-1.0, 1.0), vec2f(3.0, 1.0));
  return vec4f(p[i], 0.0, 1.0);
}
struct P { texel: vec2f, first: f32, pad: f32 };
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> p: P;

@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let uv = fc.xy * p.texel;
  let c = textureSampleLevel(src, samp, uv, 0.0).rgb;
  var mean = vec3f(0.0);
  for (var i = 0; i < 12; i++) {
    let a = f32(i) * 0.5235988;
    mean += textureSampleLevel(src, samp, uv + vec2f(cos(a), sin(a)) * p.texel * 5.0, 0.0).rgb;
  }
  let hp = max(c - mean / 12.0, vec3f(0.0));
  let l = dot(hp, vec3f(0.2126, 0.7152, 0.0722));
  return vec4f(hp * smoothstep(1.0, 3.0, l), 1.0);
}
