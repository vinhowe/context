#include <metal_stdlib>
using namespace metal;

struct SlugCameraUniforms {
  float2 origin;
  float2 viewport;
  float zoom;
  float dpr;
  float is_dark;
  float is_linear;
};

struct SlugGlyphInstance {
  float2 origin_rel;
  float2 m_row0;
  float2 m_row1;
  float2 color_rg;
  float2 color_ba;
  float2 em_min;
  float2 em_max;
  uint band_offset_bits;
  uint band_meta_bits;
};

struct SlugCurve {
  float2 p0;
  float2 p1;
  float2 p2;
  float2 _pad;
};

struct SlugVsOut {
  float4 pos [[position]];
  float2 em;
  float4 color;
  float2 em_min [[flat]];
  float2 em_max [[flat]];
  float2 ppe [[flat]];
  uint band_offset_bits [[flat]];
  uint band_meta_bits [[flat]];
  float is_linear [[flat]];
};

static inline float slug_linear_channel_to_srgb(float v) {
  float c = clamp(v, 0.0f, 1.0f);
  return (c <= 0.0031308f) ? (c * 12.92f) : (1.055f * pow(c, 1.0f / 2.4f) - 0.055f);
}

static inline float3 slug_linear_to_srgb(float3 rgb) {
  return float3(
    slug_linear_channel_to_srgb(rgb.r),
    slug_linear_channel_to_srgb(rgb.g),
    slug_linear_channel_to_srgb(rgb.b)
  );
}

static inline float2 slug_solve_roots(float a, float b, float c) {
  if (abs(a) < 1e-5f) {
    if (abs(b) > 1e-8f) {
      float t_lin = c / (2.0f * b);
      return float2(t_lin, t_lin);
    }
    if (abs(a) <= 1e-12f) {
      return float2(0.0f, 0.0f);
    }
  }
  float disc = b * b - a * c;
  if (disc < 0.0f) {
    float t_tan = (abs(a) > 1e-12f) ? (b / a) : 0.0f;
    return float2(t_tan, t_tan);
  }
  float d = sqrt(disc);
  if (b >= 0.0f) {
    float s = b + d;
    if (s == 0.0f) {
      return float2(0.0f, 0.0f);
    }
    return float2(c / s, s / a);
  }
  float s = b - d;
  return float2(s / a, c / s);
}

static inline float2 slug_eval_h_band(
  float2 em,
  float ppe_x,
  uint list_offset,
  uint count,
  const device SlugCurve *curves,
  const device uint *bands
) {
  float xcov = 0.0f;
  float xwgt = 0.0f;
  float cutoff = -0.5f / max(ppe_x, 1e-4f);
  for (uint i = 0u; i < count; ++i) {
    SlugCurve curve = curves[bands[list_offset + i]];
    float2 p0 = curve.p0 - em;
    float2 p1 = curve.p1 - em;
    float2 p2 = curve.p2 - em;
    if (max(p0.x, max(p1.x, p2.x)) < cutoff) {
      break;
    }
    uint shift = ((p0.y > 0.0f) ? 2u : 0u) + ((p1.y > 0.0f) ? 4u : 0u) + ((p2.y > 0.0f) ? 8u : 0u);
    uint code = (0x2E74u >> shift) & 3u;
    if (code == 0u) {
      continue;
    }
    float2 a = p0 - 2.0f * p1 + p2;
    float2 b = p0 - p1;
    float2 ts = slug_solve_roots(a.y, b.y, p0.y);
    if ((code & 1u) != 0u) {
      float rx = ((a.x * ts.x - 2.0f * b.x) * ts.x + p0.x) * ppe_x;
      xcov -= clamp(0.5f + rx, 0.0f, 1.0f);
      xwgt = max(xwgt, clamp(1.0f - abs(rx) * 2.0f, 0.0f, 1.0f));
    }
    if ((code & 2u) != 0u) {
      float rx = ((a.x * ts.y - 2.0f * b.x) * ts.y + p0.x) * ppe_x;
      xcov += clamp(0.5f + rx, 0.0f, 1.0f);
      xwgt = max(xwgt, clamp(1.0f - abs(rx) * 2.0f, 0.0f, 1.0f));
    }
  }
  return float2(xcov, xwgt);
}

static inline float2 slug_eval_v_band(
  float2 em,
  float ppe_y,
  uint list_offset,
  uint count,
  const device SlugCurve *curves,
  const device uint *bands
) {
  float ycov = 0.0f;
  float ywgt = 0.0f;
  float cutoff = -0.5f / max(ppe_y, 1e-4f);
  for (uint i = 0u; i < count; ++i) {
    SlugCurve curve = curves[bands[list_offset + i]];
    float2 p0 = curve.p0 - em;
    float2 p1 = curve.p1 - em;
    float2 p2 = curve.p2 - em;
    if (max(p0.y, max(p1.y, p2.y)) < cutoff) {
      break;
    }
    uint shift = ((p0.x > 0.0f) ? 2u : 0u) + ((p1.x > 0.0f) ? 4u : 0u) + ((p2.x > 0.0f) ? 8u : 0u);
    uint code = (0x2E74u >> shift) & 3u;
    if (code == 0u) {
      continue;
    }
    float2 a = p0 - 2.0f * p1 + p2;
    float2 b = p0 - p1;
    float2 ts = slug_solve_roots(a.x, b.x, p0.x);
    if ((code & 1u) != 0u) {
      float ry = ((a.y * ts.x - 2.0f * b.y) * ts.x + p0.y) * ppe_y;
      ycov += clamp(0.5f + ry, 0.0f, 1.0f);
      ywgt = max(ywgt, clamp(1.0f - abs(ry) * 2.0f, 0.0f, 1.0f));
    }
    if ((code & 2u) != 0u) {
      float ry = ((a.y * ts.y - 2.0f * b.y) * ts.y + p0.y) * ppe_y;
      ycov -= clamp(0.5f + ry, 0.0f, 1.0f);
      ywgt = max(ywgt, clamp(1.0f - abs(ry) * 2.0f, 0.0f, 1.0f));
    }
  }
  return float2(ycov, ywgt);
}

vertex SlugVsOut slug_vs(
  uint vid [[vertex_id]],
  uint iid [[instance_id]],
  constant SlugCameraUniforms &cam [[buffer(0)]],
  const device SlugGlyphInstance *glyphs [[buffer(1)]]
) {
  constexpr float2 quad[6] = {
    float2(0.0f, 0.0f), float2(1.0f, 0.0f), float2(0.0f, 1.0f),
    float2(1.0f, 0.0f), float2(1.0f, 1.0f), float2(0.0f, 1.0f)
  };
  SlugGlyphInstance inst = glyphs[iid];

  float2 j0 = float2(inst.m_row0.x, inst.m_row1.x) * cam.zoom;
  float2 j1 = float2(inst.m_row0.y, inst.m_row1.y) * cam.zoom;
  float det = max(abs(j0.x * j1.y - j0.y * j1.x), 1e-10f);
  float dpr = max(cam.dpr, 1.0f);
  float2 ppe = float2(det / max(length(j1), 1e-6f), det / max(length(j0), 1e-6f)) * dpr;

  float2 pad = 1.5f / max(ppe, float2(1e-4f));
  float2 lo = inst.em_min - pad;
  float2 hi = inst.em_max + pad;
  float2 em = mix(lo, hi, quad[vid]);

  float2 world_rel = inst.origin_rel + float2(dot(inst.m_row0, em), dot(inst.m_row1, em));
  float2 screen = world_rel * cam.zoom;
  float2 ndc = float2(
    (screen.x / cam.viewport.x) * 2.0f - 1.0f,
    1.0f - (screen.y / cam.viewport.y) * 2.0f
  );

  SlugVsOut out;
  out.pos = float4(ndc, 0.0f, 1.0f);
  out.em = em;
  out.color = float4(inst.color_rg, inst.color_ba);
  out.em_min = inst.em_min;
  out.em_max = inst.em_max;
  out.ppe = ppe;
  out.band_offset_bits = inst.band_offset_bits;
  out.band_meta_bits = inst.band_meta_bits;
  out.is_linear = cam.is_linear;
  return out;
}

fragment float4 slug_fs(
  SlugVsOut in [[stage_in]],
  const device SlugCurve *curves [[buffer(1)]],
  const device uint *bands [[buffer(2)]]
) {
  if (in.band_meta_bits == 0u) {
    discard_fragment();
  }
  uint band_offset = in.band_offset_bits & 0x007fffffu;
  uint h_bands = in.band_meta_bits & 0xffu;
  uint v_bands = (in.band_meta_bits >> 8u) & 0xffu;
  if (h_bands == 0u || v_bands == 0u) {
    discard_fragment();
  }

  float2 em_extent = max(in.em_max - in.em_min, float2(1e-6f));
  float2 em_norm = clamp((in.em - in.em_min) / em_extent, 0.0f, 0.999999f);
  uint h_idx = min(uint(floor(em_norm.y * float(h_bands))), h_bands - 1u);
  uint v_idx = min(uint(floor(em_norm.x * float(v_bands))), v_bands - 1u);

  uint h_hdr = band_offset + h_idx * 2u;
  uint v_hdr = band_offset + (h_bands + v_idx) * 2u;

  float2 xh = slug_eval_h_band(in.em, in.ppe.x, bands[h_hdr], bands[h_hdr + 1u], curves, bands);
  float2 yv = slug_eval_v_band(in.em, in.ppe.y, bands[v_hdr], bands[v_hdr + 1u], curves, bands);

  float weighted = abs(xh.x * xh.y + yv.x * yv.y) / max(xh.y + yv.y, 1.0f / 65536.0f);
  float raw_cov = clamp(max(weighted, min(abs(xh.x), abs(yv.x))), 0.0f, 1.0f);
  float cov = raw_cov;
  if (in.is_linear > 0.5f) {
    float lum = clamp(dot(max(in.color.rgb, float3(0.0f)), float3(0.2126f, 0.7152f, 0.0722f)), 0.0f, 1.0f);
    float percep_l = pow(lum, 1.0f / 2.2f);
    float cov_dark = 1.0f - pow(max(1.0f - raw_cov, 0.0f), 2.2f);
    float cov_light = pow(raw_cov, 2.2f);
    cov = mix(cov_dark, cov_light, percep_l);
  }

  float out_a = clamp(in.color.a * cov, 0.0f, 1.0f);
  if (out_a < 0.002f) {
    discard_fragment();
  }
  float3 out_rgb = (in.is_linear > 0.5f) ? in.color.rgb : slug_linear_to_srgb(in.color.rgb);
  return float4(out_rgb, out_a);
}
