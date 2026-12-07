// Sparse Quadtree Tile Pyramid composite shader: draws N visible 512x512 world-space tile quads
// from a shared texture_2d_array in one instanced draw call using premultiplied-alpha blending.
// @include camera

struct TileQuad {
  world_rel_size: vec4<f32>,
  uv_bounds: vec4<f32>,
  layer_meta: vec4<f32>,
};

@group(0) @binding(0) var<uniform> cam: CameraUniforms;
@group(0) @binding(1) var<storage, read> quads: array<TileQuad>;
@group(0) @binding(2) var tile_atlas: texture_2d_array<f32>;
@group(0) @binding(3) var tile_samp: sampler;

struct TileVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) layer: u32,
  @location(2) @interpolate(flat) opacity: f32,
};

@vertex
fn tile_composite_vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> TileVsOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0),
  );
  let c = corners[vid];
  let q = quads[iid];
  let zoom = max(cam.zoom, 0.0001);
  let world_pt = q.world_rel_size.xy + q.world_rel_size.zw * c;
  let screen_px = world_pt * zoom;
  let ndc = vec2<f32>(
    (screen_px.x / max(cam.viewport.x, 1.0)) * 2.0 - 1.0,
    1.0 - (screen_px.y / max(cam.viewport.y, 1.0)) * 2.0,
  );
  var out: TileVsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.uv = mix(q.uv_bounds.xy, q.uv_bounds.zw, c);
  out.layer = u32(max(round(q.layer_meta.x), 0.0));
  out.opacity = q.layer_meta.y;
  return out;
}

@fragment
fn tile_composite_fs(in: TileVsOut) -> @location(0) vec4<f32> {
  return textureSample(tile_atlas, tile_samp, in.uv, i32(in.layer)) * in.opacity;
}
