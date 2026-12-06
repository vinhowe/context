// Pre-pass translucent ink atlas shader (WebGPU): renders each stroke into its packed atlas tile via firstVertex = tileIdx * 6.
// @include color_math
// @include ink_bezier

// @include camera

struct InkSegment {
  p0: vec2<f32>,
  p1: vec2<f32>,
  color: vec4<f32>,
  radii: vec4<f32>,
};

struct AtlasTile {
  min_px: vec2<f32>,
  inv_span_px: vec2<f32>,
  atlas_origin: vec2<f32>,
  atlas_scale: vec2<f32>,
};

@group(0) @binding(0) var<uniform> cam: CameraUniforms;
@group(0) @binding(1) var<storage, read> segs: array<InkSegment>;
@group(0) @binding(2) var<storage, read> tiles: array<AtlasTile>;

struct InkAtlasVsOut {
// @include ink_common#vs_out_fields
};

@vertex
fn ink_atlas_vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> InkAtlasVsOut {
// @include ink_common#quad_verts
  let tile = tiles[vid / 6u];
// @include ink_common#vs_quad_bounds
  let q = quad[vid % 6u];
  let screen = a + dir * mix(min_u, max_u, q.x) + nrm * mix(min_v, max_v, q.y);

  let uv_tile = (screen - tile.min_px) * tile.inv_span_px;
  let uv_atlas = tile.atlas_origin + uv_tile * tile.atlas_scale;
  let ndc = vec2<f32>(uv_atlas.x * 2.0 - 1.0, 1.0 - uv_atlas.y * 2.0);

  var out: InkAtlasVsOut;
// @include ink_common#vs_return
}

@fragment
fn ink_atlas_fs(in: InkAtlasVsOut) -> @location(0) vec4<f32> {
// @include ink_common#fs_body
}
