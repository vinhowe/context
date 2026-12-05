// Pre-pass translucent ink atlas shader (WebGPU): renders each stroke into its packed atlas tile via firstVertex = tileIdx * 6.
// @include color_math
// @include ink_bezier

struct CameraUniforms {
  origin: vec2<f32>,
  viewport: vec2<f32>,
  zoom: f32,
  dpr: f32,
  is_dark: f32,
  is_linear: f32,
};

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
  @builtin(position) pos: vec4<f32>,
  @location(0) screen_px: vec2<f32>,
  @location(1) @interpolate(flat) a_px: vec2<f32>,
  @location(2) @interpolate(flat) ctrl_px: vec2<f32>,
  @location(3) @interpolate(flat) b_px: vec2<f32>,
  @location(4) @interpolate(flat) radii_aa: vec4<f32>,
  @location(5) @interpolate(flat) color: vec4<f32>,
};

@vertex
fn ink_atlas_vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> InkAtlasVsOut {
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0),
  );
  let tile = tiles[vid / 6u];
  let seg = segs[iid];
  let a = seg.p0 * cam.zoom;
  let b = seg.p1 * cam.zoom;
  let ctrl = (a + b) * 0.5 + seg.radii.zw * cam.zoom;
  let r0 = max(abs(seg.radii.x) * cam.zoom, 0.6);
  let r1 = max(abs(seg.radii.y) * cam.zoom, 0.6);
  let clip_flags = select(0.0, 1.0, seg.radii.x < 0.0) + select(0.0, 2.0, seg.radii.y < 0.0);
  let aa = 0.65 / max(cam.dpr, 1.0);
  let pad = max(r0, r1) + aa + 2.0;

  let lo = min(min(a, b), ctrl) - vec2<f32>(pad);
  let hi = max(max(a, b), ctrl) + vec2<f32>(pad);
  let screen = mix(lo, hi, quad[vid % 6u]);

  let uv_tile = (screen - tile.min_px) * tile.inv_span_px;
  let uv_atlas = tile.atlas_origin + uv_tile * tile.atlas_scale;
  let ndc = vec2<f32>(uv_atlas.x * 2.0 - 1.0, 1.0 - uv_atlas.y * 2.0);

  var out: InkAtlasVsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.screen_px = screen;
  out.a_px = a;
  out.ctrl_px = ctrl;
  out.b_px = b;
  out.radii_aa = vec4<f32>(r0, r1, aa, clip_flags);
  out.color = vec4<f32>(encode_surface_rgb(seg.color.rgb, cam.is_linear), seg.color.a);
  return out;
}

@fragment
fn ink_atlas_fs(in: InkAtlasVsOut) -> @location(0) vec4<f32> {
  let hit = sd_quad_bezier(in.screen_px, in.a_px, in.ctrl_px, in.b_px);
  if (ink_join_clipped(in.screen_px, in.a_px, in.ctrl_px, in.b_px, hit.y, in.radii_aa.w)) {
    discard;
  }
  let radius = mix(in.radii_aa.x, in.radii_aa.y, hit.y);
  let aa = in.radii_aa.z;
  let alpha = (1.0 - smoothstep(radius - aa, radius + aa, hit.x)) * in.color.a;
  if (alpha < 0.002) {
    discard;
  }
  return vec4<f32>(in.color.rgb, alpha);
}
