// Instanced SDF Continuous-Squircle Rounded Rectangles
// @include color_math
// @include squircle

// @include camera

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
