// GENERATED FILE — DO NOT EDIT. Run `cargo run -p canvas-shaders` to regenerate.
import { COLOR_MATH_WGSL, SD_QUAD_BEZIER_WGSL, SD_ROUND_BOX_WGSL } from "./generated-shader-chunks.ts";

export const GRID_WGSL = /* wgsl */ `
// Procedural Achromatic OKLCH Multi-Scale Dot Grid
${COLOR_MATH_WGSL}

struct CameraUniforms {
  origin: vec2<f32>,
  viewport: vec2<f32>,
  zoom: f32,
  dpr: f32,
  is_dark: f32,
  is_linear: f32,
  anchor_offset_rel: vec2<f32>,
  _pad: vec2<f32>,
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
`;

export const RECT_WGSL = /* wgsl */ `
// Instanced SDF Continuous-Squircle Rounded Rectangles
${COLOR_MATH_WGSL}
${SD_ROUND_BOX_WGSL}

struct CameraUniforms {
  origin: vec2<f32>,
  viewport: vec2<f32>,
  zoom: f32,
  dpr: f32,
  is_dark: f32,
  is_linear: f32,
  anchor_offset_rel: vec2<f32>,
  _pad: vec2<f32>,
};

struct RectInstance {
  origin_rel: vec2<f32>,
  size: vec2<f32>,
  color: vec4<f32>,
  params: vec4<f32>, // x = corner_radius, y = rotation_rad, z = stroke_width, w = stroke_mode
};

@group(0) @binding(0) var<uniform> cam: CameraUniforms;
@group(0) @binding(1) var<storage, read> rects: array<RectInstance>;

struct RectVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) local_px: vec2<f32>,
  @location(1) @interpolate(flat) half_size_px: vec2<f32>,
  @location(2) @interpolate(flat) fill_color: vec4<f32>,
  @location(3) @interpolate(flat) border_rgb: vec3<f32>,
  @location(4) @interpolate(flat) radius_px: f32,
  @location(5) @interpolate(flat) stroke_px: f32,
  @location(6) @interpolate(flat) stroke_mode: f32,
};

@vertex
fn rect_vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> RectVsOut {
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0),
  );
  let inst = rects[iid];
  let pad = 4.0;
  let size_px = inst.size * cam.zoom;
  let half_px = size_px * 0.5;
  let corner = quad[vid];
  let local = (corner - 0.5) * (size_px + vec2<f32>(pad * 2.0));

  let c = cos(inst.params.y);
  let s = sin(inst.params.y);
  let rotated = vec2<f32>(local.x * c - local.y * s, local.x * s + local.y * c);
  let center_px = (inst.origin_rel + cam.anchor_offset_rel + inst.size * 0.5) * cam.zoom;
  let screen = center_px + rotated;

  let ndc = vec2<f32>(
    (screen.x / cam.viewport.x) * 2.0 - 1.0,
    1.0 - (screen.y / cam.viewport.y) * 2.0,
  );

  let fill_rgb = encode_surface_rgb(inst.color.rgb, cam.is_linear);
  let fill_srgb = linear_to_srgb(inst.color.rgb);
  let border_srgb = select(
    max(fill_srgb * 0.86, vec3<f32>(0.0)),
    min(fill_srgb * 1.18 + 0.08, vec3<f32>(1.0)),
    cam.is_dark > 0.5,
  );
  let border_rgb = encode_surface_rgb(srgb_to_linear(border_srgb), cam.is_linear);

  var out: RectVsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.local_px = local;
  out.half_size_px = half_px;
  out.fill_color = vec4<f32>(fill_rgb, inst.color.a);
  out.border_rgb = border_rgb;
  out.radius_px = min(inst.params.x * cam.zoom, min(half_px.x, half_px.y));
  let mode_raw = max(inst.params.w, 0.0);
  let shape_kind = floor((mode_raw + 0.25) * 0.5);
  let hollow_flag = mode_raw - shape_kind * 2.0;
  let is_hollow = inst.params.z > 0.0 && hollow_flag >= 0.5;
  out.stroke_mode = shape_kind * 2.0 + select(0.0, 1.0, is_hollow);
  if (inst.params.z <= 0.0) {
    out.stroke_px = 0.0;
  } else if (is_hollow) {
    out.stroke_px = max(0.5, inst.params.z * cam.zoom);
  } else {
    out.stroke_px = max(1.0, inst.params.z * min(cam.zoom, 1.5));
  }
  return out;
}

@fragment
fn rect_fs(in: RectVsOut) -> @location(0) vec4<f32> {
  let shape_kind = floor((in.stroke_mode + 0.25) * 0.5);
  let is_hollow = (in.stroke_mode - shape_kind * 2.0) >= 0.5;
  let d = sd_card_shape(shape_kind, in.local_px, in.half_size_px, in.radius_px);
  let aa = 1.0;
  let fill_cov = 1.0 - smoothstep(-aa, aa, d);

  if (in.stroke_px <= 0.0) {
    let out_a = clamp(in.fill_color.a * fill_cov, 0.0, 1.0);
    if (out_a < 0.002) {
      discard;
    }
    return vec4<f32>(in.fill_color.rgb, out_a);
  }

  let border_cov = fill_cov * smoothstep(-in.stroke_px - aa, -in.stroke_px + aa, d);
  if (is_hollow) {
    let out_a = clamp(in.fill_color.a * border_cov, 0.0, 1.0);
    if (out_a < 0.002) {
      discard;
    }
    return vec4<f32>(in.fill_color.rgb, out_a);
  }

  let fill_a = in.fill_color.a * fill_cov;
  let out_a = clamp(max(fill_a, border_cov * 0.85), 0.0, 1.0);
  if (out_a < 0.002) {
    discard;
  }
  let rgb = mix(in.fill_color.rgb, in.border_rgb, border_cov);
  return vec4<f32>(rgb, out_a);
}
`;

export const INK_WGSL = /* wgsl */ `
// Instanced SDF Variable-Width Quadratic Bezier Ink Capsules
${COLOR_MATH_WGSL}
${SD_QUAD_BEZIER_WGSL}

struct CameraUniforms {
  origin: vec2<f32>,
  viewport: vec2<f32>,
  zoom: f32,
  dpr: f32,
  is_dark: f32,
  is_linear: f32,
  anchor_offset_rel: vec2<f32>,
  _pad: vec2<f32>,
};

struct InkSegment {
  p0: vec2<f32>,
  p1: vec2<f32>,
  color: vec4<f32>,
  radii: vec4<f32>, // x = r0 (neg = clipped start join), y = r1 (neg = clipped end join), zw = quadratic control offset
};

@group(0) @binding(0) var<uniform> cam: CameraUniforms;
@group(0) @binding(1) var<storage, read> segs: array<InkSegment>;

struct InkVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) screen_px: vec2<f32>,
  @location(1) @interpolate(flat) a_px: vec2<f32>,
  @location(2) @interpolate(flat) ctrl_px: vec2<f32>,
  @location(3) @interpolate(flat) b_px: vec2<f32>,
  @location(4) @interpolate(flat) radii_aa: vec4<f32>,
  @location(5) @interpolate(flat) color: vec4<f32>,
};

@vertex
fn ink_vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> InkVsOut {
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0),
  );
  let seg = segs[iid];
  let a = (seg.p0 + cam.anchor_offset_rel) * cam.zoom;
  let b = (seg.p1 + cam.anchor_offset_rel) * cam.zoom;
  let ctrl = (a + b) * 0.5 + seg.radii.zw * cam.zoom;
  let r0 = max(abs(seg.radii.x) * cam.zoom, 0.6);
  let r1 = max(abs(seg.radii.y) * cam.zoom, 0.6);
  let clip_flags = select(0.0, 1.0, seg.radii.x < 0.0) + select(0.0, 2.0, seg.radii.y < 0.0);
  let aa = 0.65 / max(cam.dpr, 1.0);
  let pad = max(r0, r1) + aa + 2.0;

  let chord = b - a;
  let chord_len = length(chord);
  let dir = select(vec2<f32>(1.0, 0.0), chord / max(chord_len, 1e-4), chord_len > 1e-4);
  let nrm = vec2<f32>(-dir.y, dir.x);
  let dc = ctrl - a;
  let c_u = dot(dc, dir);
  let c_v = dot(dc, nrm);
  let min_u = min(0.0, min(chord_len, c_u)) - pad;
  let max_u = max(0.0, max(chord_len, c_u)) + pad;
  let min_v = min(0.0, c_v) - pad;
  let max_v = max(0.0, c_v) + pad;
  let q = quad[vid];
  let screen = a + dir * mix(min_u, max_u, q.x) + nrm * mix(min_v, max_v, q.y);

  let ndc = vec2<f32>(
    (screen.x / cam.viewport.x) * 2.0 - 1.0,
    1.0 - (screen.y / cam.viewport.y) * 2.0,
  );

  var out: InkVsOut;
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
fn ink_fs(in: InkVsOut) -> @location(0) vec4<f32> {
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
