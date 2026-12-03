#include <metal_stdlib>
using namespace metal;

struct CameraUniforms {
  float2 origin;
  float2 viewport;
  float zoom;
  float dpr;
  float is_dark;
  float is_linear;
};

struct ImageEdrUniforms {
  float source_headroom;
  float display_headroom;
  float tex_is_linear;
  float _pad;
};

struct ImageQuadInstance {
  float2 origin_rel;
  float2 size;
  float2 uv_min;
  float2 uv_max;
  float rotation_rad;
  float corner_radius;
  uint flags_bits;
  uint texture_id_bits;
  float4 tint;
};

constant uint IMAGE_STATE_MASK = 0x3u;
constant uint IMAGE_STATE_TEXTURE = 0u;
constant uint IMAGE_STATE_LOADING = 1u;
constant uint IMAGE_STATE_MISSING = 2u;
constant uint IMAGE_FLAG_LOCKED = 4u;
constant uint IMAGE_FLAG_BORDER = 8u;

static inline float img_linear_channel_to_srgb(float v) {
  float c = clamp(v, 0.0f, 1.0f);
  return (c <= 0.0031308f) ? (c * 12.92f) : (1.055f * pow(c, 1.0f / 2.4f) - 0.055f);
}

static inline float3 img_linear_to_srgb(float3 rgb) {
  return float3(
    img_linear_channel_to_srgb(rgb.r),
    img_linear_channel_to_srgb(rgb.g),
    img_linear_channel_to_srgb(rgb.b)
  );
}

static inline float3 img_oklch_to_linear(float l, float c, float h_deg) {
  float h = h_deg * 0.01745329252f;
  float a = c * cos(h);
  float b = c * sin(h);

  float l_ = l + 0.39633778f * a + 0.21580376f * b;
  float m_ = l - 0.10556135f * a - 0.06385417f * b;
  float s_ = l - 0.08948418f * a - 1.2914855f * b;

  float l3 = l_ * l_ * l_;
  float m3 = m_ * m_ * m_;
  float s3 = s_ * s_ * s_;

  return float3(
    4.0767417f * l3 - 3.3077116f * m3 + 0.23096994f * s3,
    -1.268438f * l3 + 2.6097574f * m3 - 0.34131938f * s3,
    -0.0041960863f * l3 - 0.7034186f * m3 + 1.7076147f * s3
  );
}

static inline float3 img_encode_surface_rgb(float3 lin, float is_linear) {
  return (is_linear > 0.5f) ? lin : img_linear_to_srgb(lin);
}

static inline float3 img_oklch_to_surface(float l, float c, float h_deg, float is_linear) {
  return img_encode_surface_rgb(img_oklch_to_linear(l, c, h_deg), is_linear);
}

static inline float4 img_over_premult(float4 dst, float3 src_col, float src_a) {
  float inv = 1.0f - src_a;
  return float4(src_col * src_a + dst.rgb * inv, src_a + dst.a * inv);
}

static inline float img_sd_round_box(float2 p, float2 b, float r) {
  float m = min(b.x, b.y);
  float rc = min(r, m);
  if (rc <= 0.001f) {
    float2 q0 = abs(p) - b;
    return length(max(q0, float2(0.0f))) + min(max(q0.x, q0.y), 0.0f);
  }
  // Apple .continuous / CSS superellipse(1.7) with 1.5x lead-in; blends to circular (p=2) for pills/circles.
  float lead = min(rc * 1.5f, m);
  float t = clamp((lead / rc - 1.0f) * 2.0f, 0.0f, 1.0f);
  float exp_p = mix(2.0f, 3.2490096f, t);
  float2 q = abs(p) - b + float2(lead);
  if (q.x <= 0.0f || q.y <= 0.0f) {
    return max(q.x, q.y) - lead;
  }
  float u = q.x / lead;
  float v = q.y / lead;
  float s = pow(pow(u, exp_p) + pow(v, exp_p), 1.0f / exp_p);
  float du = pow(u / s, exp_p - 1.0f);
  float dv = pow(v / s, exp_p - 1.0f);
  float grad = max(length(float2(du, dv)), 0.001f);
  return (s - 1.0f) * lead / grad;
}

static inline float4 img_apply_locked_badge(
  float4 dst,
  float2 local_pt,
  float2 half_pt,
  bool dark,
  float alpha,
  float is_linear
) {
  if (min(half_pt.x, half_pt.y) <= 12.0f) {
    return dst;
  }
  float2 badge_center = float2(half_pt.x - 10.0f, -half_pt.y + 10.0f);
  float dist = length(local_pt - badge_center);
  float badge_cov = 1.0f - smoothstep(3.2f, 4.4f, dist);
  float3 badge_rgb = img_oklch_to_surface(dark ? 0.72f : 0.55f, 0.14f, 240.0f, is_linear);
  return img_over_premult(dst, badge_rgb, badge_cov * 0.85f * alpha);
}

static inline float4 img_eval_fallback_card(
  uint state,
  float2 local_pt,
  float2 half_pt,
  float fill_cov,
  float border_cov,
  bool dark,
  float alpha,
  float is_linear
) {
  float3 fill_col = img_oklch_to_surface(dark ? 0.25f : 0.92f, 0.0f, 0.0f, is_linear);
  float3 border_col = img_oklch_to_surface(dark ? 0.36f : 0.80f, 0.0f, 0.0f, is_linear);
  float cue_cov = 0.0f;
  float3 cue_col = border_col;

  if (state == IMAGE_STATE_MISSING) {
    fill_col = img_oklch_to_surface(dark ? 0.26f : 0.93f, 0.03f, 75.0f, is_linear);
    border_col = img_oklch_to_surface(dark ? 0.62f : 0.68f, 0.14f, 70.0f, is_linear);
    cue_col = border_col;
    float stripe = abs((local_pt.x + local_pt.y) - round((local_pt.x + local_pt.y) / 14.0f) * 14.0f);
    cue_cov = (1.0f - smoothstep(0.6f, 1.6f, stripe)) * 0.22f * fill_cov;
  } else if (state != IMAGE_STATE_LOADING) {
    // IMAGE_STATE_CORRUPT (3u)
    fill_col = img_oklch_to_surface(dark ? 0.26f : 0.93f, 0.035f, 25.0f, is_linear);
    border_col = img_oklch_to_surface(dark ? 0.62f : 0.60f, 0.19f, 25.0f, is_linear);
    cue_col = border_col;
    float arm = min(half_pt.x, half_pt.y) * 0.28f;
    float in_box = step(max(abs(local_pt.x), abs(local_pt.y)), arm);
    float d_diag = min(abs(local_pt.x - local_pt.y), abs(local_pt.x + local_pt.y));
    cue_cov = (1.0f - smoothstep(1.0f, 2.2f, d_diag)) * in_box * 0.65f * fill_cov;
  }

  float4 out = float4(fill_col * (fill_cov * alpha), fill_cov * alpha);
  out = img_over_premult(out, cue_col, cue_cov * alpha);
  return img_over_premult(out, border_col, border_cov * 0.85f * alpha);
}

struct ImageVsOut {
  float4 pos [[position]];
  float2 uv;
  float2 local_pt;
  float2 half_size_pt [[flat]];
  float radius_pt [[flat]];
  float stroke_pt [[flat]];
  uint flags [[flat]];
  float4 tint_encoded [[flat]];
  float3 border_rgb [[flat]];
};

vertex ImageVsOut image_vs(
  uint vid [[vertex_id]],
  uint iid [[instance_id]],
  constant CameraUniforms &cam [[buffer(0)]],
  const device ImageQuadInstance *quads [[buffer(1)]]
) {
  constexpr float2 quad[6] = {
    float2(0.0f, 0.0f), float2(1.0f, 0.0f), float2(0.0f, 1.0f),
    float2(1.0f, 0.0f), float2(1.0f, 1.0f), float2(0.0f, 1.0f)
  };
  ImageQuadInstance inst = quads[iid];
  float pad = 4.0f;
  float2 size_pt = inst.size * cam.zoom;
  float2 half_pt = size_pt * 0.5f;
  float2 local = (quad[vid] - 0.5f) * (size_pt + float2(pad * 2.0f));

  float c = cos(inst.rotation_rad);
  float s = sin(inst.rotation_rad);
  float2 rotated = float2(local.x * c - local.y * s, local.x * s + local.y * c);
  float2 center_pt = (inst.origin_rel + inst.size * 0.5f) * cam.zoom;
  float2 screen = center_pt + rotated;

  float2 ndc = float2(
    (screen.x / cam.viewport.x) * 2.0f - 1.0f,
    1.0f - (screen.y / cam.viewport.y) * 2.0f
  );

  float2 unit_uv = local / max(size_pt, float2(0.0001f)) + 0.5f;
  bool dark = cam.is_dark > 0.5f;

  ImageVsOut out;
  out.pos = float4(ndc, 0.0f, 1.0f);
  out.uv = mix(inst.uv_min, inst.uv_max, unit_uv);
  out.local_pt = local;
  out.half_size_pt = half_pt;
  out.radius_pt = min(inst.corner_radius * cam.zoom, min(half_pt.x, half_pt.y));
  out.stroke_pt = max(1.0f, min(cam.zoom, 1.5f));
  out.flags = inst.flags_bits;
  out.tint_encoded = float4(img_encode_surface_rgb(inst.tint.rgb, cam.is_linear), clamp(inst.tint.a, 0.0f, 1.0f));
  out.border_rgb = img_oklch_to_surface(dark ? 0.34f : 0.82f, 0.0f, 0.0f, cam.is_linear);
  return out;
}

// Display-P3 chromaticity-preserving C1 headroom tone-mapper for extended linear sRGB (scRGB).
// Keeps SDR tones untouched when display_headroom >= 2.0, rolls off smoothly from knee -> dst_h,
// preserves Display P3 saturation, and prevents hard-clipping colored HDR highlights to flat white.
static inline float3 img_tonemap_edr(float3 rgb, float src_headroom, float dst_headroom) {
  float dst_h = max(dst_headroom, 1.0f);
  float src_h = max(src_headroom, 1.0f);
  if (src_h <= dst_h + 0.005f) {
    return rgb;
  }
  float3 p3 = float3(
    0.8224620f * rgb.r + 0.1775380f * rgb.g,
    0.0331942f * rgb.r + 0.9668058f * rgb.g,
    0.0170826f * rgb.r + 0.0723974f * rgb.g + 0.9105200f * rgb.b
  );
  float peak = max(p3.r, max(p3.g, p3.b));
  float knee = mix(0.55f, 1.0f, clamp(dst_h - 1.0f, 0.0f, 1.0f));
  if (peak <= knee) {
    return rgb;
  }
  float a = max(dst_h - knee, 0.001f);
  float b = max(src_h - knee, a + 0.001f);
  float u = min(peak - knee, b);
  float mapped = knee + (a * u) / (a + u * (1.0f - a / b));
  return rgb * (mapped / peak);
}

fragment float4 image_fs(
  ImageVsOut in [[stage_in]],
  constant CameraUniforms &cam [[buffer(0)]],
  constant ImageEdrUniforms &edr [[buffer(1)]],
  texture2d<float> image_tex [[texture(0)]],
  sampler image_sampler [[sampler(0)]]
) {
  float d = img_sd_round_box(in.local_pt, in.half_size_pt, in.radius_pt);
  float aa = 1.0f;
  float fill_cov = 1.0f - smoothstep(-aa, aa, d);
  if (fill_cov < 0.002f) {
    discard_fragment();
  }
  float border_cov = fill_cov * smoothstep(-in.stroke_pt - aa, -in.stroke_pt + aa, d);

  uint state = in.flags & IMAGE_STATE_MASK;
  bool dark = cam.is_dark > 0.5f;
  float alpha_mul = in.tint_encoded.a;
  float3 tint_col = in.tint_encoded.rgb;

  float4 out_col = float4(0.0f);

  if (state == IMAGE_STATE_TEXTURE) {
    float4 texel = image_tex.sample(image_sampler, in.uv);
    float3 premult_rgb = texel.rgb;
    if (texel.a > 0.0005f) {
      if (cam.is_linear > 0.5f && edr.source_headroom > edr.display_headroom + 0.005f) {
        float3 straight = premult_rgb / texel.a;
        premult_rgb = img_tonemap_edr(straight, edr.source_headroom, edr.display_headroom) * texel.a;
      } else if (cam.is_linear <= 0.5f && edr.tex_is_linear > 0.5f) {
        // First transition frame before .hdr16 promotion completes: encode linear HDR texture to sRGB cleanly.
        float3 straight = img_tonemap_edr(premult_rgb / texel.a, edr.source_headroom, 1.0f);
        premult_rgb = img_linear_to_srgb(straight) * texel.a;
      }
    }
    // premult_rgb is premultiplied in the target's working space (sRGB for 8-bit SDR, extended linear for 16F HDR).
    out_col = float4(premult_rgb * tint_col * alpha_mul, texel.a * alpha_mul) * fill_cov;
    if ((in.flags & IMAGE_FLAG_BORDER) != 0u) {
      out_col = img_over_premult(out_col, in.border_rgb, border_cov * 0.65f * alpha_mul);
    }
  } else {
    out_col = img_eval_fallback_card(
      state,
      in.local_pt,
      in.half_size_pt,
      fill_cov,
      border_cov,
      dark,
      alpha_mul,
      cam.is_linear
    );
  }

  if ((in.flags & IMAGE_FLAG_LOCKED) != 0u) {
    out_col = img_apply_locked_badge(out_col, in.local_pt, in.half_size_pt, dark, alpha_mul, cam.is_linear);
  }

  if (out_col.a < 0.002f) {
    discard_fragment();
  }
  return out_col;
}
