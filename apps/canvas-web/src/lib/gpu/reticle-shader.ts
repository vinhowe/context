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
  @location(1) radius_px: f32,
  @location(2) kind: f32,
  @location(3) color: vec4<f32>,
  @location(4) is_dark: f32,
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
  out.color = ret.color;
  out.is_dark = cam.is_dark;
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let dist = length(in.local_px);
  let aa = 0.85;
  let dark = in.is_dark > 0.5;
  let contrast_srgb = select(vec3<f32>(0.14), vec3<f32>(0.94), dark);
  let halo_srgb = select(vec3<f32>(0.98), vec3<f32>(0.08), dark);
  let contrast = select(contrast_srgb, srgb_to_linear(contrast_srgb), cam.is_linear > 0.5);
  let halo = select(halo_srgb, srgb_to_linear(halo_srgb), cam.is_linear > 0.5);

  if (in.kind < 1.5) {
    let r = max(in.radius_px, 1.75);
    let fill_cov = 1.0 - smoothstep(r - aa, r + aa, dist);
    let ring_cov =
      (1.0 - smoothstep(r + 1.15 - aa, r + 1.15 + aa, dist))
      * smoothstep(r - 0.35 - aa, r - 0.35 + aa, dist);
    let dot_rgb = encode_surface_rgb(in.color.rgb, cam.is_linear);
    let out_a = max(fill_cov * 0.92, ring_cov * 0.72);
    if (out_a < 0.002) {
      discard;
    }
    return vec4<f32>(mix(contrast, dot_rgb, fill_cov), out_a);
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

// Isolated transparency-layer premultiplied composite shader matching Metal composite_vs / composite_fs.
export const COMPOSITE_WGSL = /* wgsl */ `
struct CompositeEntry {
  min_px: vec2<f32>,
  max_px: vec2<f32>,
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
  @location(1) opacity: f32,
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
  let screen = mix(comp.min_px, comp.max_px, quad[vid]);
  let ndc = vec2<f32>(
    (screen.x / comp.viewport.x) * 2.0 - 1.0,
    1.0 - (screen.y / comp.viewport.y) * 2.0,
  );
  var out: VsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.uv = screen / comp.viewport;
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
