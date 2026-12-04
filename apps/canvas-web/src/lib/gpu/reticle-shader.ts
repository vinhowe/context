import { SD_QUAD_BEZIER_WGSL } from "./ink-bezier-wgsl.ts";
import { COLOR_MATH_WGSL } from "./shaders.ts";

// GPU SDF hover reticle shader matching apps/canvas-ipad/Sources/Shaders.metal (reticle_vs / reticle_fs).
export const RETICLE_WGSL = /* wgsl */ `
${COLOR_MATH_WGSL}

struct CameraUniforms {
  origin: vec2<f32>,
  viewport: vec2<f32>,
  zoom: f32,
  dpr: f32,
  is_dark: f32,
  is_linear: f32,
};

struct ReticleUniforms {
  pos_px: vec2<f32>,
  radius_px: f32,
  kind: f32, // 1.0 = pen dot, 2.0 = eraser circle
  color: vec4<f32>,
};

@group(0) @binding(0) var<uniform> cam: CameraUniforms;
@group(0) @binding(1) var<uniform> ret: ReticleUniforms;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) local_px: vec2<f32>,
  @location(1) @interpolate(flat) radius_px: f32,
  @location(2) @interpolate(flat) kind: f32,
  @location(3) @interpolate(flat) color: vec4<f32>,
  @location(4) @interpolate(flat) is_dark: f32,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(-1.0, 1.0),
    vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0),
  );
  let half_ext = max(ret.radius_px, 4.0) + 5.0;
  let local = quad[vid] * half_ext;
  let screen = ret.pos_px + local;
  let ndc = vec2<f32>(
    (screen.x / cam.viewport.x) * 2.0 - 1.0,
    1.0 - (screen.y / cam.viewport.y) * 2.0,
  );

  var out: VsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.local_px = local;
  out.radius_px = ret.radius_px;
  out.kind = ret.kind;
  out.color = vec4<f32>(encode_surface_rgb(ret.color.rgb, cam.is_linear), ret.color.a);
  out.is_dark = cam.is_dark;
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let dist = length(in.local_px);
  let aa = 0.85;
  let dark = in.is_dark > 0.5;
  let contrast = select(vec3<f32>(0.14), vec3<f32>(0.94), dark);
  let halo = select(vec3<f32>(0.98), vec3<f32>(0.08), dark);

  if (in.kind < 1.5) {
    let r = max(in.radius_px, 1.75);
    let fill_cov = 1.0 - smoothstep(r - aa, r + aa, dist);
    let ring_cov =
      (1.0 - smoothstep(r + 1.15 - aa, r + 1.15 + aa, dist))
      * smoothstep(r - 0.35 - aa, r - 0.35 + aa, dist);
    let out_a = max(fill_cov * 0.92, ring_cov * 0.72);
    if (out_a < 0.002) {
      discard;
    }
    return vec4<f32>(mix(contrast, in.color.rgb, fill_cov), out_a);
  }

  let r = max(in.radius_px, 4.0);
  let ring_dist = abs(dist - r);
  let ring_cov = 1.0 - smoothstep(0.9, 0.9 + aa, ring_dist);
  let halo_cov = 1.0 - smoothstep(1.9, 1.9 + aa, ring_dist);
  let fill_cov = (1.0 - smoothstep(r - aa, r + aa, dist)) * select(0.06, 0.09, dark);

  let out_a = clamp(max(max(fill_cov, halo_cov * 0.35), ring_cov * 0.88), 0.0, 1.0);
  if (out_a < 0.002) {
    discard;
  }
  return vec4<f32>(mix(halo, contrast, ring_cov), out_a);
}
`;

// Isolated transparency-layer premultiplied composite shader (supports both stroke atlas tiles and fallback scratch).
export const COMPOSITE_WGSL = /* wgsl */ `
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

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) opacity: f32,
};

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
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
  var out: VsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.uv = mix(comp.uv_min, comp.uv_max, c);
  out.opacity = comp.opacity;
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let texel = textureSample(layer_tex, layer_samp, in.uv);
  if (texel.a < 0.002) {
    discard;
  }
  return texel * in.opacity;
}
`;

// Pre-pass translucent ink atlas shader: renders each stroke into its packed atlas tile via firstVertex = tileIdx * 6.
export const INK_ATLAS_WGSL = /* wgsl */ `
${COLOR_MATH_WGSL}
${SD_QUAD_BEZIER_WGSL}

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

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) screen_px: vec2<f32>,
  @location(1) @interpolate(flat) a_px: vec2<f32>,
  @location(2) @interpolate(flat) ctrl_px: vec2<f32>,
  @location(3) @interpolate(flat) b_px: vec2<f32>,
  @location(4) @interpolate(flat) radii_aa: vec4<f32>,
  @location(5) @interpolate(flat) color: vec4<f32>,
};

@vertex
fn vs_main(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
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

  var out: VsOut;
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
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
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
`;
