// GENERATED FILE — DO NOT EDIT. Run `cargo run -p canvas-shaders` to regenerate.
import { COLOR_MATH_WGSL, SD_ROUND_BOX_WGSL } from "./generated-shader-chunks.ts";

export const IMAGE_WGSL = /* wgsl */ `
// Textured Quad Pipeline (Media images, PDF pages, Widget snapshots, HTML-in-Canvas, EDR tonemapping)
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

struct ImageEdrUniforms {
  source_headroom: f32,
  display_headroom: f32,
  tex_is_linear: f32,
  _pad: f32,
};

struct ImageQuadInstance {
  origin_rel: vec2<f32>,
  size: vec2<f32>,
  uv_min: vec2<f32>,
  uv_max: vec2<f32>,
  rotation_rad: f32,
  corner_radius: f32,
  flags_bits: u32,
  texture_id_bits: u32,
  tint: vec4<f32>,
};

@group(0) @binding(0) var<uniform> cam: CameraUniforms;
@group(0) @binding(1) var<storage, read> quads: array<ImageQuadInstance>;
@group(0) @binding(2) var<uniform> edr: ImageEdrUniforms;
@group(1) @binding(0) var img_tex: texture_2d<f32>;
@group(1) @binding(1) var img_samp: sampler;

struct ImageVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) local_px: vec2<f32>,
  @location(1) @interpolate(flat) half_size_px: vec2<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) @interpolate(flat) tint: vec4<f32>,
  @location(4) @interpolate(flat) radius_px: f32,
  @location(5) @interpolate(flat) stroke_px: f32,
  @location(6) @interpolate(flat) flags: u32,
  @location(7) @interpolate(flat) border_rgb: vec3<f32>,
};

@vertex
fn image_vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> ImageVsOut {
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0),
  );
  let inst = quads[iid];
  let pad = 4.0;
  let size_px = inst.size * cam.zoom;
  let half_px = size_px * 0.5;
  let corner = quad[vid];
  let local = (corner - 0.5) * (size_px + vec2<f32>(pad * 2.0));

  let c = cos(inst.rotation_rad);
  let s = sin(inst.rotation_rad);
  let rotated = vec2<f32>(local.x * c - local.y * s, local.x * s + local.y * c);
  let center_px = (inst.origin_rel + cam.anchor_offset_rel + inst.size * 0.5) * cam.zoom;
  let screen = center_px + rotated;

  let ndc = vec2<f32>(
    (screen.x / cam.viewport.x) * 2.0 - 1.0,
    1.0 - (screen.y / cam.viewport.y) * 2.0,
  );
  let uv_frac = local / max(size_px, vec2<f32>(0.0001)) + vec2<f32>(0.5);

  var out: ImageVsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.local_px = local;
  out.half_size_px = half_px;
  out.uv = mix(inst.uv_min, inst.uv_max, uv_frac);
  out.tint = vec4<f32>(encode_surface_rgb(inst.tint.rgb, cam.is_linear), inst.tint.a);
  out.radius_px = min(inst.corner_radius * cam.zoom, min(half_px.x, half_px.y));
  out.stroke_px = max(1.0, min(cam.zoom, 1.5));
  out.flags = inst.flags_bits;
  out.border_rgb = oklch_to_surface(select(0.82, 0.34, cam.is_dark > 0.5), 0.0, 0.0, cam.is_linear);
  return out;
}

fn over_premult(dst: vec4<f32>, src_col: vec3<f32>, src_a: f32) -> vec4<f32> {
  let inv = 1.0 - src_a;
  return vec4<f32>(src_col * src_a + dst.rgb * inv, src_a + dst.a * inv);
}

// Display-P3 chromaticity-preserving C1 headroom tone-mapper for extended linear sRGB (scRGB).
fn tonemap_edr(rgb: vec3<f32>, src_headroom: f32, dst_headroom: f32) -> vec3<f32> {
  let dst_h = max(dst_headroom, 1.0);
  let src_h = max(src_headroom, 1.0);
  if (src_h <= dst_h + 0.005) {
    return rgb;
  }
  let p3 = linear_srgb_to_linear_p3(rgb);
  let peak = max(p3.r, max(p3.g, p3.b));
  let knee = mix(0.55, 1.0, clamp(dst_h - 1.0, 0.0, 1.0));
  if (peak <= knee) {
    return rgb;
  }
  let a = max(dst_h - knee, 0.001);
  let b = max(src_h - knee, a + 0.001);
  let u = min(peak - knee, b);
  let mapped = knee + (a * u) / (a + u * (1.0 - a / b));
  return rgb * (mapped / peak);
}

fn eval_fallback_card(
  state: u32,
  local_px: vec2<f32>,
  half_px: vec2<f32>,
  fill_cov: f32,
  border_cov: f32,
  dark: bool,
  alpha: f32,
  is_linear: f32,
) -> vec4<f32> {
  var fill_col = oklch_to_surface(select(0.92, 0.25, dark), 0.0, 0.0, is_linear);
  var border_col = oklch_to_surface(select(0.80, 0.36, dark), 0.0, 0.0, is_linear);
  var cue_cov = 0.0;
  var cue_col = border_col;

  if (state == 2u) {
    fill_col = oklch_to_surface(select(0.93, 0.26, dark), 0.03, 75.0, is_linear);
    border_col = oklch_to_surface(select(0.68, 0.62, dark), 0.14, 70.0, is_linear);
    cue_col = border_col;
    let stripe = abs((local_px.x + local_px.y) - round((local_px.x + local_px.y) / 14.0) * 14.0);
    cue_cov = (1.0 - smoothstep(0.6, 1.6, stripe)) * 0.22 * fill_cov;
  } else if (state == 3u) {
    fill_col = oklch_to_surface(select(0.93, 0.26, dark), 0.035, 25.0, is_linear);
    border_col = oklch_to_surface(select(0.60, 0.62, dark), 0.19, 25.0, is_linear);
    cue_col = border_col;
    let arm = min(half_px.x, half_px.y) * 0.28;
    let in_box = step(max(abs(local_px.x), abs(local_px.y)), arm);
    let d_diag = min(abs(local_px.x - local_px.y), abs(local_px.x + local_px.y));
    cue_cov = (1.0 - smoothstep(1.0, 2.2, d_diag)) * in_box * 0.65 * fill_cov;
  }

  var out = vec4<f32>(fill_col * (fill_cov * alpha), fill_cov * alpha);
  out = over_premult(out, cue_col, cue_cov * alpha);
  return over_premult(out, border_col, border_cov * 0.85 * alpha);
}

fn apply_locked_badge(
  dst: vec4<f32>,
  local_px: vec2<f32>,
  half_px: vec2<f32>,
  dark: bool,
  alpha: f32,
  is_linear: f32,
) -> vec4<f32> {
  if (min(half_px.x, half_px.y) <= 12.0) {
    return dst;
  }
  let badge_center = vec2<f32>(half_px.x - 10.0, -half_px.y + 10.0);
  let dist = length(local_px - badge_center);
  let badge_cov = 1.0 - smoothstep(3.2, 4.4, dist);
  let badge_col = oklch_to_surface(select(0.55, 0.72, dark), 0.14, 240.0, is_linear);
  return over_premult(dst, badge_col, badge_cov * 0.85 * alpha);
}

@fragment
fn image_fs(in: ImageVsOut) -> @location(0) vec4<f32> {
  let tex = textureSample(img_tex, img_samp, in.uv);
  let d = sd_round_box(in.local_px, in.half_size_px, in.radius_px);
  let aa = 1.0;
  let fill_cov = 1.0 - smoothstep(-aa, aa, d);
  let border_cov = fill_cov * smoothstep(-in.stroke_px - aa, -in.stroke_px + aa, d);

  let state = in.flags & 0x3u;
  let has_locked = (in.flags & 4u) != 0u;
  let has_border = (in.flags & 8u) != 0u;
  let dark = cam.is_dark > 0.5;
  let alpha_mul = clamp(in.tint.a, 0.0, 1.0);

  var out = vec4<f32>(0.0);
  if (state == 0u) {
    var surf_tex = tex;
    if (cam.is_linear > 2.5) {
      if (tex.a > 0.0005 && edr.source_headroom > edr.display_headroom + 0.005) {
        let straight = tex.rgb / tex.a;
        surf_tex = vec4<f32>(tonemap_edr(straight, edr.source_headroom, edr.display_headroom) * tex.a, tex.a);
      }
    } else if (cam.is_linear <= 2.5 && edr.tex_is_linear > 0.5) {
      if (tex.a > 0.0005) {
        let straight = tonemap_edr(tex.rgb / tex.a, edr.source_headroom, 1.0);
        let mapped = select(linear_to_srgb(straight), linear_to_srgb(linear_srgb_to_linear_p3(straight)), cam.is_linear > 1.5);
        surf_tex = vec4<f32>(mapped * tex.a, tex.a);
      }
    } else {
      surf_tex = encode_srgb_tex_to_surface(tex, cam.is_linear);
    }
    let mask = alpha_mul * fill_cov;
    out = vec4<f32>(surf_tex.rgb * in.tint.rgb * mask, surf_tex.a * mask);
    if (has_border) {
      out = over_premult(out, in.border_rgb, border_cov * 0.65 * alpha_mul);
    }
  } else {
    out = eval_fallback_card(state, in.local_px, in.half_size_px, fill_cov, border_cov, dark, alpha_mul, cam.is_linear);
  }

  if (has_locked) {
    out = apply_locked_badge(out, in.local_px, in.half_size_px, dark, alpha_mul, cam.is_linear);
  }
  if (out.a < 0.002) {
    discard;
  }
  return out;
}
`;
