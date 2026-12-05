// GPU SDF Hover Reticle (Pen dot & Eraser circle)
// @include color_math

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

struct ReticleVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) local_px: vec2<f32>,
  @location(1) @interpolate(flat) radius_px: f32,
  @location(2) @interpolate(flat) kind: f32,
  @location(3) @interpolate(flat) color: vec4<f32>,
  @location(4) @interpolate(flat) is_dark: f32,
  @location(5) @interpolate(flat) is_linear: f32,
};

@vertex
fn reticle_vs(@builtin(vertex_index) vid: u32) -> ReticleVsOut {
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

  var out: ReticleVsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.local_px = local;
  out.radius_px = ret.radius_px;
  out.kind = ret.kind;
  out.color = vec4<f32>(encode_surface_rgb(ret.color.rgb, cam.is_linear), ret.color.a);
  out.is_dark = cam.is_dark;
  out.is_linear = cam.is_linear;
  return out;
}

@fragment
fn reticle_fs(in: ReticleVsOut) -> @location(0) vec4<f32> {
  let dist = length(in.local_px);
  let aa = 0.85;
  let dark = in.is_dark > 0.5;
  let contrast = encode_srgb_const(select(vec3<f32>(0.14), vec3<f32>(0.94), dark), in.is_linear);
  let halo = encode_srgb_const(select(vec3<f32>(0.98), vec3<f32>(0.08), dark), in.is_linear);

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
