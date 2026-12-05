// Procedural Achromatic OKLCH Multi-Scale Dot Grid
// @include color_math

struct CameraUniforms {
  origin: vec2<f32>,
  viewport: vec2<f32>,
  zoom: f32,
  dpr: f32,
  is_dark: f32,
  is_linear: f32,
};

@group(0) @binding(0) var<uniform> cam: CameraUniforms;

struct GridVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) screen_css: vec2<f32>,
  @location(1) @interpolate(flat) bg_rgb: vec3<f32>,
  @location(2) @interpolate(flat) dot_rgb: vec3<f32>,
  @location(3) @interpolate(flat) spacing: vec4<f32>,
  @location(4) @interpolate(flat) params: vec4<f32>,
};

@vertex
fn grid_vs(@builtin(vertex_index) vid: u32) -> GridVsOut {
  var corners = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let ndc = corners[vid];
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let zoom = max(cam.zoom, 0.0001);
  let log_step = log2(max(24.0 / zoom, 0.0001));
  let base_pow = floor(log_step / 2.0) * 2.0;
  let fine = exp2(base_pow) * 4.0;
  let coarse = fine * 4.0;
  let blend = clamp((log_step - base_pow) / 2.0, 0.0, 1.0);
  let dark = cam.is_dark > 0.5;
  let bg_l = select(0.985, 0.165, dark);
  let dot_l = select(0.68, 0.47, dark);

  var out: GridVsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.screen_css = uv * cam.viewport;
  out.bg_rgb = oklch_to_surface(bg_l, 0.0, 0.0, cam.is_linear);
  out.dot_rgb = oklch_to_surface(dot_l, 0.0, 0.0, cam.is_linear);
  out.spacing = vec4<f32>(fine, 1.0 / fine, coarse, 1.0 / coarse);
  out.params = vec4<f32>(1.0 / zoom, (1.0 - blend) * 0.72, 0.65 / max(cam.dpr, 1.0), zoom);
  return out;
}

fn dot_coverage(world_pos: vec2<f32>, spacing: f32, inv_spacing: f32, zoom: f32, radius_px: f32, aa: f32) -> f32 {
  let cell = world_pos * inv_spacing;
  let nearest = (cell - round(cell)) * (spacing * zoom);
  let dist = length(nearest);
  return 1.0 - smoothstep(radius_px - aa, radius_px + aa, dist);
}

@fragment
fn grid_fs(in: GridVsOut) -> @location(0) vec4<f32> {
  let world = cam.origin + in.screen_css * in.params.x;
  let cov_fine = dot_coverage(world, in.spacing.x, in.spacing.y, in.params.w, 1.3, in.params.z) * in.params.y;
  let cov_coarse = dot_coverage(world, in.spacing.z, in.spacing.w, in.params.w, 1.65, in.params.z);
  let strength = max(cov_fine, cov_coarse);
  return vec4<f32>(mix(in.bg_rgb, in.dot_rgb, strength), 1.0);
}
