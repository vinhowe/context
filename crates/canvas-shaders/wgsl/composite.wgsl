// Isolated transparency-layer premultiplied composite shader (supports stroke atlas tiles & scratch layer).
struct CompositeEntry {
  min_px: vec2<f32>,
  max_px: vec2<f32>,
  uv_min: vec2<f32>,
  uv_max: vec2<f32>,
  viewport: vec2<f32>,
  opacity: f32,
  _pad: f32,
};

@group(0) @binding(0) var<storage, read> entries: array<CompositeEntry>;
@group(0) @binding(1) var layer_tex: texture_2d<f32>;
@group(0) @binding(2) var layer_samp: sampler;

struct CompositeVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) opacity: f32,
};

@vertex
fn composite_vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> CompositeVsOut {
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0),
  );
  let comp = entries[iid];
  let c = quad[vid];
  let screen = mix(comp.min_px, comp.max_px, c);
  let ndc = vec2<f32>(
    (screen.x / comp.viewport.x) * 2.0 - 1.0,
    1.0 - (screen.y / comp.viewport.y) * 2.0,
  );
  var out: CompositeVsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.uv = mix(comp.uv_min, comp.uv_max, c);
  out.opacity = comp.opacity;
  return out;
}

@fragment
fn composite_fs(in: CompositeVsOut) -> @location(0) vec4<f32> {
  let texel = textureSample(layer_tex, layer_samp, in.uv);
  if (texel.a < 0.002) {
    discard;
  }
  return texel * in.opacity;
}
