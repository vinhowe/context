// GENERATED FILE — DO NOT EDIT. Run `cargo run -p canvas-shaders` to regenerate.
import { COLOR_MATH_WGSL } from "./generated-shader-chunks.ts";

export const SLUG_WGSL = /* wgsl */ `
// Slug GPU Vector Curve Glyph Renderer (exact quadratic Bezier winding numbers in em-space)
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

struct GlyphInstance {
  origin_rel: vec2<f32>,
  m_row0: vec2<f32>,
  m_row1: vec2<f32>,
  color_rg: vec2<f32>,
  color_ba: vec2<f32>,
  em_min: vec2<f32>,
  em_max: vec2<f32>,
  band_offset_bits: u32,
  band_meta_bits: u32,
};

struct SlugCurve {
  p0: vec2<f32>,
  p1: vec2<f32>,
  p2: vec2<f32>,
  _pad: vec2<f32>,
};

@group(0) @binding(0) var<uniform> cam: CameraUniforms;
@group(0) @binding(1) var<storage, read> glyphs: array<GlyphInstance>;
@group(0) @binding(2) var<storage, read> curves: array<SlugCurve>;
@group(0) @binding(3) var<storage, read> bands: array<u32>;

struct SlugVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) em_pos: vec2<f32>,
  @location(1) @interpolate(flat) color: vec4<f32>,
  @location(2) @interpolate(flat) em_min: vec2<f32>,
  @location(3) @interpolate(flat) inv_em_extent: vec2<f32>,
  @location(4) @interpolate(flat) ppe: vec2<f32>,
  @location(5) @interpolate(flat) band_offset_bits: u32,
  @location(6) @interpolate(flat) band_meta_bits: u32,
  @location(7) @interpolate(flat) edr_percep_l: f32,
};

@vertex
fn slug_vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> SlugVsOut {
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0),
  );
  let inst = glyphs[iid];
  let det_px = cam.zoom * cam.zoom * (inst.m_row0.x * inst.m_row1.y - inst.m_row0.y * inst.m_row1.x);
  if (abs(det_px) < 1e-12 || inst.em_max.x <= inst.em_min.x || inst.em_max.y <= inst.em_min.y) {
    var empty_out: SlugVsOut;
    empty_out.pos = vec4<f32>(0.0, 0.0, 0.0, 1.0);
    empty_out.band_meta_bits = 0u;
    return empty_out;
  }

  let inv_row_x = cam.zoom * vec2<f32>(inst.m_row1.y, -inst.m_row0.y);
  let inv_row_y = cam.zoom * vec2<f32>(-inst.m_row1.x, inst.m_row0.x);
  let dpr = max(cam.dpr, 1.0);
  let ppe = vec2<f32>(
    abs(det_px) / max(length(inv_row_x), 1e-12),
    abs(det_px) / max(length(inv_row_y), 1e-12),
  ) * dpr;

  let pad_em = vec2<f32>(0.75) / max(ppe, vec2<f32>(1e-4));
  let em = mix(inst.em_min - pad_em, inst.em_max + pad_em, quad[vid]);
  let world_rel = inst.origin_rel + cam.anchor_offset_rel + vec2<f32>(dot(inst.m_row0, em), dot(inst.m_row1, em));
  let screen = world_rel * cam.zoom;
  let ndc = vec2<f32>(
    (screen.x / cam.viewport.x) * 2.0 - 1.0,
    1.0 - (screen.y / cam.viewport.y) * 2.0,
  );

  let encoded_rgb = encode_surface_rgb(vec3<f32>(inst.color_rg, inst.color_ba.x), cam.is_linear);
  let lum = clamp(dot(max(encoded_rgb, vec3<f32>(0.0)), vec3<f32>(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
  var out: SlugVsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.em_pos = em;
  out.color = vec4<f32>(encoded_rgb, inst.color_ba.y);
  out.em_min = inst.em_min;
  out.inv_em_extent = vec2<f32>(1.0) / max(inst.em_max - inst.em_min, vec2<f32>(1e-6));
  out.ppe = ppe;
  out.band_offset_bits = inst.band_offset_bits;
  out.band_meta_bits = inst.band_meta_bits;
  out.edr_percep_l = select(-1.0, pow(lum, 1.0 / 2.2), cam.is_linear > 2.5);
  return out;
}

fn calc_root_code(y0: f32, y1: f32, y2: f32) -> u32 {
  let shift = select(0u, 2u, y0 > 0.0) | select(0u, 4u, y1 > 0.0) | select(0u, 8u, y2 > 0.0);
  return (0x2E74u >> shift) & 0x3u;
}

fn solve_roots(a: f32, b: f32, c: f32) -> vec2<f32> {
  if (abs(a) < 1e-5) {
    if (abs(b) > 1e-8) {
      let t_lin = c / (2.0 * b);
      return vec2<f32>(t_lin, t_lin);
    }
    if (abs(a) <= 1e-12) {
      return vec2<f32>(0.0, 0.0);
    }
  }
  let disc = b * b - a * c;
  if (disc < 0.0) {
    let t_tan = select(0.0, b / a, abs(a) > 1e-12);
    return vec2<f32>(t_tan, t_tan);
  }
  let d = sqrt(disc);
  if (b >= 0.0) {
    let s = b + d;
    if (s == 0.0) {
      return vec2<f32>(0.0, 0.0);
    }
    return vec2<f32>(c / s, s / a);
  }
  let s = b - d;
  return vec2<f32>(s / a, c / s);
}

fn eval_h_band(em: vec2<f32>, ppe_x: f32, list_offset: u32, count: u32) -> vec2<f32> {
  var xcov = 0.0;
  var xwgt = 0.0;
  for (var i = 0u; i < count; i++) {
    let curve = curves[bands[list_offset + i]];
    let q0 = curve.p0 - em;
    let q1 = curve.p1 - em;
    let q2 = curve.p2 - em;
    if (max(max(q0.x, q1.x), q2.x) * ppe_x < -0.5) {
      break;
    }
    let code = calc_root_code(q0.y, q1.y, q2.y);
    if (code == 0u) {
      continue;
    }
    let a = q0 - 2.0 * q1 + q2;
    let b = q0 - q1;
    let ts = solve_roots(a.y, b.y, q0.y);
    if ((code & 1u) != 0u) {
      let rx = ((a.x * ts.x - 2.0 * b.x) * ts.x + q0.x) * ppe_x;
      xcov -= clamp(rx + 0.5, 0.0, 1.0);
      xwgt = max(xwgt, clamp(1.0 - abs(rx) * 2.0, 0.0, 1.0));
    }
    if ((code & 2u) != 0u) {
      let rx = ((a.x * ts.y - 2.0 * b.x) * ts.y + q0.x) * ppe_x;
      xcov += clamp(rx + 0.5, 0.0, 1.0);
      xwgt = max(xwgt, clamp(1.0 - abs(rx) * 2.0, 0.0, 1.0));
    }
  }
  return vec2<f32>(xcov, xwgt);
}

fn eval_v_band(em: vec2<f32>, ppe_y: f32, list_offset: u32, count: u32) -> vec2<f32> {
  var ycov = 0.0;
  var ywgt = 0.0;
  for (var i = 0u; i < count; i++) {
    let curve = curves[bands[list_offset + i]];
    let q0 = curve.p0 - em;
    let q1 = curve.p1 - em;
    let q2 = curve.p2 - em;
    if (max(max(q0.y, q1.y), q2.y) * ppe_y < -0.5) {
      break;
    }
    let code = calc_root_code(q0.x, q1.x, q2.x);
    if (code == 0u) {
      continue;
    }
    let a = q0 - 2.0 * q1 + q2;
    let b = q0 - q1;
    let ts = solve_roots(a.x, b.x, q0.x);
    if ((code & 1u) != 0u) {
      let ry = ((a.y * ts.x - 2.0 * b.y) * ts.x + q0.y) * ppe_y;
      ycov += clamp(ry + 0.5, 0.0, 1.0);
      ywgt = max(ywgt, clamp(1.0 - abs(ry) * 2.0, 0.0, 1.0));
    }
    if ((code & 2u) != 0u) {
      let ry = ((a.y * ts.y - 2.0 * b.y) * ts.y + q0.y) * ppe_y;
      ycov -= clamp(ry + 0.5, 0.0, 1.0);
      ywgt = max(ywgt, clamp(1.0 - abs(ry) * 2.0, 0.0, 1.0));
    }
  }
  return vec2<f32>(ycov, ywgt);
}

@fragment
fn slug_fs(in: SlugVsOut) -> @location(0) vec4<f32> {
  if (in.band_meta_bits == 0u) {
    discard;
  }
  let band_offset = in.band_offset_bits & 0x007fffffu;
  let h_bands = in.band_meta_bits & 0xffu;
  let v_bands = (in.band_meta_bits >> 8u) & 0xffu;
  if (h_bands == 0u || v_bands == 0u) {
    discard;
  }

  let em_norm = clamp((in.em_pos - in.em_min) * in.inv_em_extent, vec2<f32>(0.0), vec2<f32>(0.999999));
  let h_idx = min(u32(floor(em_norm.y * f32(h_bands))), h_bands - 1u);
  let v_idx = min(u32(floor(em_norm.x * f32(v_bands))), v_bands - 1u);

  let h_hdr = band_offset + h_idx * 2u;
  let v_hdr = band_offset + (h_bands + v_idx) * 2u;
  let xh = eval_h_band(in.em_pos, in.ppe.x, bands[h_hdr], bands[h_hdr + 1u]);
  let yv = eval_v_band(in.em_pos, in.ppe.y, bands[v_hdr], bands[v_hdr + 1u]);

  let weighted = abs(xh.x * xh.y + yv.x * yv.y) / max(xh.y + yv.y, 1.0 / 65536.0);
  let raw_cov = clamp(max(weighted, min(abs(xh.x), abs(yv.x))), 0.0, 1.0);
  var cov = raw_cov;
  if (in.edr_percep_l >= 0.0) {
    // Extended linear target (iPad Metal rgba16Float EDR): gamma-compensate coverage so glyph stem weights match sRGB.
    let percep_l = in.edr_percep_l;
    let cov_dark = 1.0 - pow(max(1.0 - raw_cov, 0.0), 2.2);
    let cov_light = pow(raw_cov, 2.2);
    cov = mix(cov_dark, cov_light, percep_l);
  }

  let out_a = clamp(in.color.a * cov, 0.0, 1.0);
  if (out_a < 0.002) {
    discard;
  }
  return vec4<f32>(in.color.rgb, out_a);
}
`;
