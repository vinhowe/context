import { COLOR_MATH_WGSL } from "./generated-shader-chunks.ts";

const FULLSCREEN_VS_WGSL = /* wgsl */ `
struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var corners = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let ndc = corners[vid];
  var out: VsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  return out;
}
`;

const TONE_MAP_P3_WGSL = /* wgsl */ `
fn srgb_to_p3(s: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    0.8224621 * s.r + 0.1775380 * s.g,
    0.0331941 * s.r + 0.9668058 * s.g,
    0.0170827 * s.r + 0.0723974 * s.g + 0.9105199 * s.b,
  );
}

fn p3_to_srgb(p: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    1.2249401 * p.r - 0.2249401 * p.g,
    -0.0420569 * p.r + 1.0420569 * p.g,
    -0.0196376 * p.r - 0.0786361 * p.g + 1.0982737 * p.b,
  );
}

fn bt2020_to_srgb(b: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    1.6604910 * b.r - 0.5876411 * b.g - 0.0728499 * b.b,
    -0.1245505 * b.r + 1.1328999 * b.g - 0.0083494 * b.b,
    -0.0181508 * b.r - 0.1005789 * b.g + 1.1187297 * b.b,
  );
}

// Display-P3 chromaticity-preserving C1 rational shoulder into [0, headroom].
fn tone_map_p3_headroom(lin_srgb: vec3<f32>, headroom: f32) -> vec3<f32> {
  let h = max(headroom, 1.0);
  let p3 = srgb_to_p3(lin_srgb);
  let p3_pos = max(p3, vec3<f32>(0.0));
  let m = max(p3_pos.r, max(p3_pos.g, p3_pos.b));
  let knee = select(0.75, min(max(1.0, h * 0.72), h - 0.15), h > 1.25);
  if (m <= knee || m <= 1e-6) {
    return lin_srgb;
  }
  let span = max(h - knee, 0.05);
  let excess = m - knee;
  let mapped_m = knee + span * (excess / (excess + span));
  return p3_to_srgb(p3 * (mapped_m / m));
}
`;

export const GAINMAP_HDR_WGSL = /* wgsl */ `
${COLOR_MATH_WGSL}
${TONE_MAP_P3_WGSL}
${FULLSCREEN_VS_WGSL}

struct GainMapUniforms {
  gain_min: vec4<f32>,
  gain_max: vec4<f32>,
  inv_gamma: vec4<f32>,
  base_offset: vec4<f32>,
  alt_offset: vec4<f32>,
  params: vec4<f32>, // x = targetHeadroom, y = weight W, z = gainOrientation (1..8)
};

@group(0) @binding(0) var<uniform> u: GainMapUniforms;
@group(0) @binding(1) var base_tex: texture_2d<f32>;
@group(0) @binding(2) var gain_tex: texture_2d<f32>;
@group(0) @binding(3) var tex_samp: sampler;

fn map_gain_uv(uv: vec2<f32>, orient: i32) -> vec2<f32> {
  if (orient == 2) { return vec2<f32>(1.0 - uv.x, uv.y); }
  if (orient == 3) { return vec2<f32>(1.0 - uv.x, 1.0 - uv.y); }
  if (orient == 4) { return vec2<f32>(uv.x, 1.0 - uv.y); }
  if (orient == 5) { return vec2<f32>(uv.y, uv.x); }
  if (orient == 6) { return vec2<f32>(uv.y, 1.0 - uv.x); }
  if (orient == 7) { return vec2<f32>(1.0 - uv.y, 1.0 - uv.x); }
  if (orient == 8) { return vec2<f32>(1.0 - uv.y, uv.x); }
  return uv;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let base_texel = textureSample(base_tex, tex_samp, in.uv);
  let gain_uv = map_gain_uv(in.uv, i32(round(u.params.z)));
  let gain_texel = textureSample(gain_tex, tex_samp, gain_uv);
  let base_lin = extended_srgb_to_linear(base_texel.rgb);
  let w = u.params.y;
  if (abs(w) <= 1e-5) {
    return vec4<f32>(linear_to_extended_srgb(base_lin) * base_texel.a, base_texel.a);
  }
  let recovery = pow(clamp(gain_texel.rgb, vec3<f32>(0.0), vec3<f32>(1.0)), u.inv_gamma.rgb);
  let log_recovery = mix(u.gain_min.rgb, u.gain_max.rgb, recovery);
  let hdr_lin = (base_lin + u.base_offset.rgb) * exp2(log_recovery * w) - u.alt_offset.rgb;
  let mapped_lin = tone_map_p3_headroom(hdr_lin, u.params.x);
  return vec4<f32>(linear_to_extended_srgb(mapped_lin) * base_texel.a, base_texel.a);
}
`;

export const CICP_HDR_WGSL = /* wgsl */ `
${COLOR_MATH_WGSL}
${TONE_MAP_P3_WGSL}
${FULLSCREEN_VS_WGSL}

struct CicpUniforms {
  params: vec4<f32>, // x = targetHeadroom, y = transfer (16=PQ,18=HLG), z = primaries (1,9,12), w = fullRange
};

@group(0) @binding(0) var<uniform> u: CicpUniforms;
@group(0) @binding(1) var raw_tex: texture_2d<f32>;
@group(0) @binding(2) var tex_samp: sampler;

fn pq_channel_to_linear_sdr(v: f32) -> f32 {
  let c = clamp(v, 0.0, 1.0);
  let np = pow(c, 1.0 / 78.84375);
  let num = max(np - 0.8359375, 0.0);
  let den = max(18.8515625 - 18.6875 * np, 1e-6);
  let norm = pow(num / den, 1.0 / 0.1593017578125);
  return norm * (10000.0 / 203.0);
}

fn hlg_channel_to_scene(e: f32) -> f32 {
  let c = clamp(e, 0.0, 1.0);
  if (c <= 0.5) {
    return (c * c) / 3.0;
  }
  return (exp((c - 0.55991073) / 0.17883277) + 0.28466892) / 12.0;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let raw = textureSample(raw_tex, tex_samp, in.uv);
  let code = select(
    clamp((raw.rgb - vec3<f32>(16.0 / 255.0)) * (255.0 / 219.0), vec3<f32>(0.0), vec3<f32>(1.0)),
    raw.rgb,
    u.params.w > 0.5,
  );
  var lin_native = vec3<f32>(0.0);
  if (u.params.y < 17.0) {
    lin_native = vec3<f32>(
      pq_channel_to_linear_sdr(code.r),
      pq_channel_to_linear_sdr(code.g),
      pq_channel_to_linear_sdr(code.b),
    );
  } else {
    let scene = vec3<f32>(
      hlg_channel_to_scene(code.r),
      hlg_channel_to_scene(code.g),
      hlg_channel_to_scene(code.b),
    );
    let lum_w = select(
      select(vec3<f32>(0.2126, 0.7152, 0.0722), vec3<f32>(0.22897, 0.69174, 0.07929), abs(u.params.z - 12.0) < 0.5),
      vec3<f32>(0.2627, 0.6780, 0.0593),
      abs(u.params.z - 9.0) < 0.5,
    );
    let ys = max(dot(scene, lum_w), 1e-6);
    lin_native = scene * pow(ys, 0.2) * (1000.0 / 203.0);
  }
  var lin_srgb = lin_native;
  if (abs(u.params.z - 9.0) < 0.5) {
    lin_srgb = bt2020_to_srgb(lin_native);
  } else if (abs(u.params.z - 12.0) < 0.5) {
    lin_srgb = p3_to_srgb(lin_native);
  }
  let mapped = tone_map_p3_headroom(lin_srgb, u.params.x);
  return vec4<f32>(linear_to_extended_srgb(mapped) * raw.a, raw.a);
}
`;
