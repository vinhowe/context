// WGSL shaders consuming Rust's 48-byte (12 x f32) aligned GPU buffers directly.
// Colors arrive from Rust in extended linear sRGB (scRGB). WebGPU `rgba16float` + `colorSpace: "srgb"`
// swapchains expect unclamped signed extended sRGB gamma (`extendedSRGB`, where > 1.0 drives EDR
// headroom and < 0.0 encodes wide-gamut P3/BT.2020), while 8-bit SDR targets clamp to [0, 1] sRGB.

export const COLOR_MATH_WGSL = /* wgsl */ `
fn linear_channel_to_srgb(v: f32) -> f32 {
  let c = clamp(v, 0.0, 1.0);
  if (c <= 0.0031308) {
    return c * 12.92;
  }
  return 1.055 * pow(c, 1.0 / 2.4) - 0.055;
}

fn linear_to_srgb(rgb: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    linear_channel_to_srgb(rgb.r),
    linear_channel_to_srgb(rgb.g),
    linear_channel_to_srgb(rgb.b),
  );
}

fn linear_channel_to_extended_srgb(v: f32) -> f32 {
  let a = abs(v);
  let e = select(1.055 * pow(a, 1.0 / 2.4) - 0.055, a * 12.92, a <= 0.0031308);
  return select(e, -e, v < 0.0);
}

fn linear_to_extended_srgb(rgb: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    linear_channel_to_extended_srgb(rgb.r),
    linear_channel_to_extended_srgb(rgb.g),
    linear_channel_to_extended_srgb(rgb.b),
  );
}

fn extended_srgb_channel_to_linear(v: f32) -> f32 {
  let a = abs(v);
  let l = select(pow((a + 0.055) / 1.055, 2.4), a / 12.92, a <= 0.04045);
  return select(l, -l, v < 0.0);
}

fn extended_srgb_to_linear(rgb: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    extended_srgb_channel_to_linear(rgb.r),
    extended_srgb_channel_to_linear(rgb.g),
    extended_srgb_channel_to_linear(rgb.b),
  );
}

fn oklch_to_linear(l: f32, c: f32, h_deg: f32) -> vec3<f32> {
  let h = h_deg * 0.01745329252;
  let a = c * cos(h);
  let b = c * sin(h);

  let l_ = l + 0.39633778 * a + 0.21580376 * b;
  let m_ = l - 0.10556135 * a - 0.06385417 * b;
  let s_ = l - 0.08948418 * a - 1.2914855 * b;

  let l3 = l_ * l_ * l_;
  let m3 = m_ * m_ * m_;
  let s3 = s_ * s_ * s_;

  return vec3<f32>(
    4.0767417 * l3 - 3.3077116 * m3 + 0.23096994 * s3,
    -1.268438 * l3 + 2.6097574 * m3 - 0.34131938 * s3,
    -0.0041960863 * l3 - 0.7034186 * m3 + 1.7076147 * s3,
  );
}

fn encode_surface_rgb(lin: vec3<f32>, is_linear: f32) -> vec3<f32> {
  if (is_linear > 0.5) {
    return linear_to_extended_srgb(lin);
  }
  return linear_to_srgb(lin);
}

fn oklch_to_surface(l: f32, c: f32, h_deg: f32, is_linear: f32) -> vec3<f32> {
  return encode_surface_rgb(oklch_to_linear(l, c, h_deg), is_linear);
}
`;

export const GRID_WGSL = /* wgsl */ `
${COLOR_MATH_WGSL}

struct CameraUniforms {
  origin: vec2<f32>,
  viewport: vec2<f32>,
  zoom: f32,
  dpr: f32,
  is_dark: f32,
  is_linear: f32,
};

@group(0) @binding(0) var<uniform> cam: CameraUniforms;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) screen_css: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var corners = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let ndc = corners[vid];
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  var out: VsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.screen_css = uv * cam.viewport;
  return out;
}

fn dot_coverage(world_pos: vec2<f32>, spacing: f32, zoom: f32, radius_px: f32) -> f32 {
  let cell = world_pos / spacing;
  let nearest = (cell - round(cell)) * spacing * zoom;
  let dist = length(nearest);
  let aa = 0.65 / max(cam.dpr, 1.0);
  return 1.0 - smoothstep(radius_px - aa, radius_px + aa, dist);
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let world = cam.origin + in.screen_css / cam.zoom;
  let log_step = log2(max(24.0 / cam.zoom, 0.0001));
  let base_pow = floor(log_step / 2.0) * 2.0;
  let fine_spacing = exp2(base_pow) * 4.0;
  let coarse_spacing = fine_spacing * 4.0;
  let blend = clamp((log_step - base_pow) / 2.0, 0.0, 1.0);

  let dark = cam.is_dark > 0.5;
  // Pure achromatic OKLCH grayscale (chroma = 0) matching --color-canvas-bg in app.css
  let bg_l = select(0.985, 0.165, dark);
  let dot_l = select(0.68, 0.47, dark);

  let cov_fine = dot_coverage(world, fine_spacing, cam.zoom, 1.3) * (1.0 - blend) * 0.72;
  let cov_coarse = dot_coverage(world, coarse_spacing, cam.zoom, 1.65);
  let strength = max(cov_fine, cov_coarse);

  let l_out = mix(bg_l, dot_l, strength);
  return vec4<f32>(oklch_to_surface(l_out, 0.0, 0.0, cam.is_linear), 1.0);
}
`;

export const RECT_WGSL = /* wgsl */ `
${COLOR_MATH_WGSL}

struct CameraUniforms {
  origin: vec2<f32>,
  viewport: vec2<f32>,
  zoom: f32,
  dpr: f32,
  is_dark: f32,
  is_linear: f32,
};

struct RectInstance {
  origin_rel: vec2<f32>,
  size: vec2<f32>,
  color: vec4<f32>,
  params: vec4<f32>, // x = corner_radius, y = rotation_rad, z = stroke_width, w = stroke_mode
};

@group(0) @binding(0) var<uniform> cam: CameraUniforms;
@group(0) @binding(1) var<storage, read> rects: array<RectInstance>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) local_px: vec2<f32>,
  @location(1) half_size_px: vec2<f32>,
  @location(2) color: vec4<f32>,
  @location(3) radius_px: f32,
  @location(4) stroke_px: f32,
  @location(5) @interpolate(flat) stroke_mode: f32,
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
  let inst = rects[iid];
  let pad = 4.0;
  let size_px = inst.size * cam.zoom;
  let half_px = size_px * 0.5;
  let corner = quad[vid];
  let local = (corner - 0.5) * (size_px + vec2<f32>(pad * 2.0));

  let c = cos(inst.params.y);
  let s = sin(inst.params.y);
  let rotated = vec2<f32>(local.x * c - local.y * s, local.x * s + local.y * c);
  let center_px = (inst.origin_rel + inst.size * 0.5) * cam.zoom;
  let screen = center_px + rotated;

  let ndc = vec2<f32>(
    (screen.x / cam.viewport.x) * 2.0 - 1.0,
    1.0 - (screen.y / cam.viewport.y) * 2.0,
  );

  var out: VsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.local_px = local;
  out.half_size_px = half_px;
  out.color = inst.color;
  out.radius_px = min(inst.params.x * cam.zoom, min(half_px.x, half_px.y));
  let is_hollow = inst.params.z > 0.0 && inst.params.w >= 0.5;
  out.stroke_mode = select(0.0, 1.0, is_hollow);
  if (inst.params.z <= 0.0) {
    out.stroke_px = 0.0;
  } else if (is_hollow) {
    out.stroke_px = max(0.5, inst.params.z * cam.zoom);
  } else {
    out.stroke_px = max(1.0, inst.params.z * min(cam.zoom, 1.5));
  }
  return out;
}

fn sd_round_box(p: vec2<f32>, b: vec2<f32>, r: f32) -> f32 {
  let q = abs(p) - b + vec2<f32>(r);
  return length(max(q, vec2<f32>(0.0))) + min(max(q.x, q.y), 0.0) - r;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let d = sd_round_box(in.local_px, in.half_size_px, in.radius_px);
  let aa = 1.0;
  let fill_cov = 1.0 - smoothstep(-aa, aa, d);
  let fill_col = encode_surface_rgb(in.color.rgb, cam.is_linear);

  if (in.stroke_px <= 0.0) {
    let out_a = clamp(in.color.a * fill_cov, 0.0, 1.0);
    if (out_a < 0.002) {
      discard;
    }
    return vec4<f32>(fill_col, out_a);
  }

  let border_cov = fill_cov * smoothstep(-in.stroke_px - aa, -in.stroke_px + aa, d);
  if (in.stroke_mode >= 0.5) {
    let out_a = clamp(in.color.a * border_cov, 0.0, 1.0);
    if (out_a < 0.002) {
      discard;
    }
    return vec4<f32>(fill_col, out_a);
  }

  let fill_srgb = linear_to_srgb(in.color.rgb);
  let border_col = select(
    max(fill_srgb * 0.86, vec3<f32>(0.0)),
    min(fill_srgb * 1.18 + 0.08, vec3<f32>(1.0)),
    cam.is_dark > 0.5,
  );
  let fill_a = in.color.a * fill_cov;
  let out_a = clamp(max(fill_a, border_cov * 0.85), 0.0, 1.0);
  if (out_a < 0.002) {
    discard;
  }
  let rgb = mix(fill_col, border_col, border_cov);
  return vec4<f32>(rgb, out_a);
}
`;

export const INK_WGSL = /* wgsl */ `
${COLOR_MATH_WGSL}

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
  radii: vec4<f32>, // x = r0, y = r1
};

@group(0) @binding(0) var<uniform> cam: CameraUniforms;
@group(0) @binding(1) var<storage, read> segs: array<InkSegment>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) screen_px: vec2<f32>,
  @location(1) a_px: vec2<f32>,
  @location(2) b_px: vec2<f32>,
  @location(3) radii_px: vec2<f32>,
  @location(4) color: vec4<f32>,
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
  let seg = segs[iid];
  let a = seg.p0 * cam.zoom;
  let b = seg.p1 * cam.zoom;
  let r0 = max(seg.radii.x * cam.zoom, 0.6);
  let r1 = max(seg.radii.y * cam.zoom, 0.6);
  let pad = max(r0, r1) + 2.5;

  let lo = min(a, b) - vec2<f32>(pad);
  let hi = max(a, b) + vec2<f32>(pad);
  let screen = mix(lo, hi, quad[vid]);

  let ndc = vec2<f32>(
    (screen.x / cam.viewport.x) * 2.0 - 1.0,
    1.0 - (screen.y / cam.viewport.y) * 2.0,
  );

  var out: VsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.screen_px = screen;
  out.a_px = a;
  out.b_px = b;
  out.radii_px = vec2<f32>(r0, r1);
  out.color = seg.color;
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let pa = in.screen_px - in.a_px;
  let ba = in.b_px - in.a_px;
  let denom = max(dot(ba, ba), 0.0001);
  let t = clamp(dot(pa, ba) / denom, 0.0, 1.0);
  let dist = length(pa - ba * t);
  let radius = mix(in.radii_px.x, in.radii_px.y, t);
  let alpha = (1.0 - smoothstep(radius - 0.85, radius + 0.85, dist)) * in.color.a;
  if (alpha < 0.002) {
    discard;
  }
  return vec4<f32>(encode_surface_rgb(in.color.rgb, cam.is_linear), alpha);
}
`;
