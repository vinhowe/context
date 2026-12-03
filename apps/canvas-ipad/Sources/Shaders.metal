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

struct RectInstance {
  float2 origin_rel;
  float2 size;
  float4 color;
  float4 params; // x = corner_radius, y = rotation_rad, z = stroke_width, w = stroke_mode
};

struct InkSegment {
  float2 p0;
  float2 p1;
  float4 color;
  float4 radii; // x = r0, y = r1
};

static inline float linear_channel_to_srgb(float v) {
  float c = clamp(v, 0.0f, 1.0f);
  return (c <= 0.0031308f) ? (c * 12.92f) : (1.055f * pow(c, 1.0f / 2.4f) - 0.055f);
}

static inline float3 linear_to_srgb(float3 rgb) {
  return float3(
    linear_channel_to_srgb(rgb.r),
    linear_channel_to_srgb(rgb.g),
    linear_channel_to_srgb(rgb.b)
  );
}

static inline float srgb_channel_to_linear(float v) {
  float c = clamp(v, 0.0f, 1.0f);
  return (c <= 0.04045f) ? (c / 12.92f) : pow((c + 0.055f) / 1.055f, 2.4f);
}

static inline float3 srgb_to_linear(float3 rgb) {
  return float3(
    srgb_channel_to_linear(rgb.r),
    srgb_channel_to_linear(rgb.g),
    srgb_channel_to_linear(rgb.b)
  );
}

static inline float3 oklch_to_linear(float l, float c, float h_deg) {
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

static inline float3 encode_surface_rgb(float3 lin, float is_linear) {
  return (is_linear > 0.5f) ? lin : linear_to_srgb(lin);
}

static inline float3 oklch_to_surface(float l, float c, float h_deg, float is_linear) {
  return encode_surface_rgb(oklch_to_linear(l, c, h_deg), is_linear);
}

// --- 1. Procedural Achromatic OKLCH Multi-Scale Dot Grid ---

struct GridVsOut {
  float4 pos [[position]];
  float2 screen_pt;
  float3 bg_rgb [[flat]];
  float3 dot_rgb [[flat]];
  float4 spacing [[flat]]; // fine, inv_fine, coarse, inv_coarse
  float4 params [[flat]];  // inv_zoom, fine_alpha, aa, zoom
};

vertex GridVsOut grid_vs(uint vid [[vertex_id]], constant CameraUniforms &cam [[buffer(0)]]) {
  constexpr float2 corners[3] = {
    float2(-1.0f, -1.0f),
    float2(3.0f, -1.0f),
    float2(-1.0f, 3.0f)
  };
  float2 ndc = corners[vid];
  float2 uv = float2(ndc.x * 0.5f + 0.5f, 0.5f - ndc.y * 0.5f);
  float zoom = max(cam.zoom, 0.0001f);
  float log_step = log2(max(24.0f / zoom, 0.0001f));
  float base_pow = floor(log_step / 2.0f) * 2.0f;
  float fine = exp2(base_pow) * 4.0f;
  float coarse = fine * 4.0f;
  float blend = clamp((log_step - base_pow) / 2.0f, 0.0f, 1.0f);
  bool dark = cam.is_dark > 0.5f;
  float bg_l = dark ? 0.165f : 0.985f;
  float dot_l = dark ? 0.47f : 0.68f;

  GridVsOut out;
  out.pos = float4(ndc, 0.0f, 1.0f);
  out.screen_pt = uv * cam.viewport;
  out.bg_rgb = oklch_to_surface(bg_l, 0.0f, 0.0f, cam.is_linear);
  out.dot_rgb = oklch_to_surface(dot_l, 0.0f, 0.0f, cam.is_linear);
  out.spacing = float4(fine, 1.0f / fine, coarse, 1.0f / coarse);
  out.params = float4(1.0f / zoom, (1.0f - blend) * 0.72f, 0.65f / max(cam.dpr, 1.0f), zoom);
  return out;
}

static inline float dot_coverage(
  float2 world_pos,
  float spacing,
  float inv_spacing,
  float zoom,
  float radius_pt,
  float aa
) {
  float2 cell = world_pos * inv_spacing;
  float2 nearest = (cell - round(cell)) * (spacing * zoom);
  float dist = length(nearest);
  return 1.0f - smoothstep(radius_pt - aa, radius_pt + aa, dist);
}

fragment float4 grid_fs(GridVsOut in [[stage_in]], constant CameraUniforms &cam [[buffer(0)]]) {
  float2 world = cam.origin + in.screen_pt * in.params.x;
  float cov_fine = dot_coverage(world, in.spacing.x, in.spacing.y, in.params.w, 1.3f, in.params.z) * in.params.y;
  float cov_coarse = dot_coverage(world, in.spacing.z, in.spacing.w, in.params.w, 1.65f, in.params.z);
  float strength = max(cov_fine, cov_coarse);
  return float4(mix(in.bg_rgb, in.dot_rgb, strength), 1.0f);
}

// --- 2. Instanced SDF Rounded Rectangles ---

struct RectVsOut {
  float4 pos [[position]];
  float2 local_pt;
  float2 half_size_pt [[flat]];
  float4 fill_color [[flat]];
  float3 border_rgb [[flat]];
  float radius_pt [[flat]];
  float stroke_pt [[flat]];
  float stroke_mode [[flat]];
};

vertex RectVsOut rect_vs(
  uint vid [[vertex_id]],
  uint iid [[instance_id]],
  constant CameraUniforms &cam [[buffer(0)]],
  const device RectInstance *rects [[buffer(1)]]
) {
  constexpr float2 quad[6] = {
    float2(0.0f, 0.0f), float2(1.0f, 0.0f), float2(0.0f, 1.0f),
    float2(1.0f, 0.0f), float2(1.0f, 1.0f), float2(0.0f, 1.0f)
  };
  RectInstance inst = rects[iid];
  float pad = 4.0f;
  float2 size_pt = inst.size * cam.zoom;
  float2 half_pt = size_pt * 0.5f;
  float2 local = (quad[vid] - 0.5f) * (size_pt + float2(pad * 2.0f));

  float c = cos(inst.params.y);
  float s = sin(inst.params.y);
  float2 rotated = float2(local.x * c - local.y * s, local.x * s + local.y * c);
  float2 center_pt = (inst.origin_rel + inst.size * 0.5f) * cam.zoom;
  float2 screen = center_pt + rotated;

  float2 ndc = float2(
    (screen.x / cam.viewport.x) * 2.0f - 1.0f,
    1.0f - (screen.y / cam.viewport.y) * 2.0f
  );

  float3 fill_col = encode_surface_rgb(inst.color.rgb, cam.is_linear);
  float3 fill_srgb = linear_to_srgb(inst.color.rgb);
  float3 border_srgb = cam.is_dark > 0.5f
    ? min(fill_srgb * 1.18f + 0.08f, float3(1.0f))
    : max(fill_srgb * 0.86f, float3(0.0f));
  float3 border_col = (cam.is_linear > 0.5f) ? srgb_to_linear(border_srgb) : border_srgb;

  RectVsOut out;
  out.pos = float4(ndc, 0.0f, 1.0f);
  out.local_pt = local;
  out.half_size_pt = half_pt;
  out.fill_color = float4(fill_col, inst.color.a);
  out.border_rgb = border_col;
  out.radius_pt = min(inst.params.x * cam.zoom, min(half_pt.x, half_pt.y));
  if (inst.params.z <= 0.0f) {
    out.stroke_pt = 0.0f;
    out.stroke_mode = 0.0f;
  } else if (inst.params.w >= 0.5f) {
    out.stroke_pt = max(0.5f, inst.params.z * cam.zoom);
    out.stroke_mode = 1.0f;
  } else {
    out.stroke_pt = max(1.0f, inst.params.z * min(cam.zoom, 1.5f));
    out.stroke_mode = 0.0f;
  }
  return out;
}

static inline float sd_round_box(float2 p, float2 b, float r) {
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

fragment float4 rect_fs(RectVsOut in [[stage_in]]) {
  float d = sd_round_box(in.local_pt, in.half_size_pt, in.radius_pt);
  float aa = 1.0f;
  float fill_cov = 1.0f - smoothstep(-aa, aa, d);

  // Borderless filled rect (params.z <= 0)
  if (in.stroke_pt <= 0.0f) {
    float out_a = clamp(in.fill_color.a * fill_cov, 0.0f, 1.0f);
    if (out_a < 0.002f) {
      discard_fragment();
    }
    return float4(in.fill_color.rgb, out_a);
  }

  float border_cov = fill_cov * smoothstep(-in.stroke_pt - aa, -in.stroke_pt + aa, d);

  // Stroke-only hollow rect with explicit color (params.z > 0 && params.w >= 0.5)
  if (in.stroke_mode >= 0.5f) {
    float out_a = clamp(in.fill_color.a * border_cov, 0.0f, 1.0f);
    if (out_a < 0.002f) {
      discard_fragment();
    }
    return float4(in.fill_color.rgb, out_a);
  }

  // Legacy filled rect + auto-derived border (params.z > 0 && params.w < 0.5)
  float out_a = clamp(max(in.fill_color.a * fill_cov, border_cov * 0.85f), 0.0f, 1.0f);
  if (out_a < 0.002f) {
    discard_fragment();
  }
  return float4(mix(in.fill_color.rgb, in.border_rgb, border_cov), out_a);
}

// --- 3. Instanced SDF Variable-Width Ink Capsules ---

struct InkVsOut {
  float4 pos [[position]];
  float2 screen_pt;
  float2 a_pt;
  float2 b_pt;
  float2 radii_pt;
  float4 color;
  float is_linear [[flat]];
};

vertex InkVsOut ink_vs(
  uint vid [[vertex_id]],
  uint iid [[instance_id]],
  constant CameraUniforms &cam [[buffer(0)]],
  const device InkSegment *segs [[buffer(1)]]
) {
  constexpr float2 quad[6] = {
    float2(0.0f, 0.0f), float2(1.0f, 0.0f), float2(0.0f, 1.0f),
    float2(1.0f, 0.0f), float2(1.0f, 1.0f), float2(0.0f, 1.0f)
  };
  InkSegment seg = segs[iid];
  float2 a = seg.p0 * cam.zoom;
  float2 b = seg.p1 * cam.zoom;
  float r0 = max(seg.radii.x * cam.zoom, 0.6f);
  float r1 = max(seg.radii.y * cam.zoom, 0.6f);
  float pad = max(r0, r1) + 2.5f;

  float2 lo = min(a, b) - float2(pad);
  float2 hi = max(a, b) + float2(pad);
  float2 screen = mix(lo, hi, quad[vid]);

  float2 ndc = float2(
    (screen.x / cam.viewport.x) * 2.0f - 1.0f,
    1.0f - (screen.y / cam.viewport.y) * 2.0f
  );

  InkVsOut out;
  out.pos = float4(ndc, 0.0f, 1.0f);
  out.screen_pt = screen;
  out.a_pt = a;
  out.b_pt = b;
  out.radii_pt = float2(r0, r1);
  out.color = seg.color;
  out.is_linear = cam.is_linear;
  return out;
}

fragment float4 ink_fs(InkVsOut in [[stage_in]]) {
  float2 pa = in.screen_pt - in.a_pt;
  float2 ba = in.b_pt - in.a_pt;
  float denom = max(dot(ba, ba), 0.0001f);
  float t = clamp(dot(pa, ba) / denom, 0.0f, 1.0f);
  float dist = length(pa - ba * t);
  float radius = mix(in.radii_pt.x, in.radii_pt.y, t);
  float alpha = (1.0f - smoothstep(radius - 0.85f, radius + 0.85f, dist)) * in.color.a;
  if (alpha < 0.002f) {
    discard_fragment();
  }
  return float4(encode_surface_rgb(in.color.rgb, in.is_linear), alpha);
}

// --- 4. GPU SDF Hover Reticle (Pen dot & Eraser circle) ---

struct ReticleUniforms {
  float2 pos_pt;
  float radius_pt;
  float kind; // 1.0 = pen dot, 2.0 = eraser circle
  float4 color; // linear RGBA
};

struct ReticleVsOut {
  float4 pos [[position]];
  float2 local_pt;
  float radius_pt;
  float kind;
  float4 color;
  float is_dark;
  float is_linear [[flat]];
};

vertex ReticleVsOut reticle_vs(
  uint vid [[vertex_id]],
  constant CameraUniforms &cam [[buffer(0)]],
  constant ReticleUniforms &ret [[buffer(1)]]
) {
  constexpr float2 quad[6] = {
    float2(-1.0f, -1.0f), float2(1.0f, -1.0f), float2(-1.0f, 1.0f),
    float2(1.0f, -1.0f), float2(1.0f, 1.0f), float2(-1.0f, 1.0f)
  };
  float half_ext = max(ret.radius_pt, 4.0f) + 5.0f;
  float2 local = quad[vid] * half_ext;
  float2 screen = ret.pos_pt + local;
  float2 ndc = float2(
    (screen.x / cam.viewport.x) * 2.0f - 1.0f,
    1.0f - (screen.y / cam.viewport.y) * 2.0f
  );

  ReticleVsOut out;
  out.pos = float4(ndc, 0.0f, 1.0f);
  out.local_pt = local;
  out.radius_pt = ret.radius_pt;
  out.kind = ret.kind;
  out.color = ret.color;
  out.is_dark = cam.is_dark;
  out.is_linear = cam.is_linear;
  return out;
}

fragment float4 reticle_fs(ReticleVsOut in [[stage_in]]) {
  float dist = length(in.local_pt);
  float aa = 0.85f;
  bool dark = in.is_dark > 0.5f;
  float3 contrast_srgb = dark ? float3(0.94f) : float3(0.14f);
  float3 halo_srgb = dark ? float3(0.08f) : float3(0.98f);
  float3 contrast = (in.is_linear > 0.5f) ? srgb_to_linear(contrast_srgb) : contrast_srgb;
  float3 halo = (in.is_linear > 0.5f) ? srgb_to_linear(halo_srgb) : halo_srgb;

  if (in.kind < 1.5f) {
    // Pen hover dot: true-size color fill + crisp contrasting hairline ring
    float r = max(in.radius_pt, 1.75f);
    float fill_cov = 1.0f - smoothstep(r - aa, r + aa, dist);
    float ring_cov =
      (1.0f - smoothstep(r + 1.15f - aa, r + 1.15f + aa, dist))
      * smoothstep(r - 0.35f - aa, r - 0.35f + aa, dist);
    float3 dot_rgb = encode_surface_rgb(in.color.rgb, in.is_linear);
    float out_a = max(fill_cov * 0.92f, ring_cov * 0.72f);
    if (out_a < 0.002f) {
      discard_fragment();
    }
    float3 rgb = mix(contrast, dot_rgb, fill_cov);
    return float4(rgb, out_a);
  }

  // Eraser circle: exact radius ring + subtle halo & translucent interior
  float r = max(in.radius_pt, 4.0f);
  float ring_dist = abs(dist - r);
  float ring_cov = 1.0f - smoothstep(0.9f, 0.9f + aa, ring_dist);
  float halo_cov = 1.0f - smoothstep(1.9f, 1.9f + aa, ring_dist);
  float fill_cov = (1.0f - smoothstep(r - aa, r + aa, dist)) * (dark ? 0.09f : 0.06f);

  float out_a = clamp(max(max(fill_cov, halo_cov * 0.35f), ring_cov * 0.88f), 0.0f, 1.0f);
  if (out_a < 0.002f) {
    discard_fragment();
  }
  float3 rgb = mix(halo, contrast, ring_cov);
  return float4(rgb, out_a);
}

// --- 5. Isolated Transparency-Layer Composite (Premultiplied Alpha) ---

struct CompositeUniforms {
  float2 min_pt;
  float2 max_pt;
  float2 viewport;
  float opacity;
  float _pad;
};

struct CompositeVsOut {
  float4 pos [[position]];
  float2 uv;
};

vertex CompositeVsOut composite_vs(
  uint vid [[vertex_id]],
  constant CompositeUniforms &comp [[buffer(0)]]
) {
  constexpr float2 quad[6] = {
    float2(0.0f, 0.0f), float2(1.0f, 0.0f), float2(0.0f, 1.0f),
    float2(1.0f, 0.0f), float2(1.0f, 1.0f), float2(0.0f, 1.0f)
  };
  float2 screen = mix(comp.min_pt, comp.max_pt, quad[vid]);
  float2 ndc = float2(
    (screen.x / comp.viewport.x) * 2.0f - 1.0f,
    1.0f - (screen.y / comp.viewport.y) * 2.0f
  );
  CompositeVsOut out;
  out.pos = float4(ndc, 0.0f, 1.0f);
  out.uv = screen / comp.viewport;
  return out;
}

fragment float4 composite_fs(
  CompositeVsOut in [[stage_in]],
  constant CompositeUniforms &comp [[buffer(0)]],
  texture2d<float> layer_tex [[texture(0)]]
) {
  constexpr sampler s(coord::normalized, address::clamp_to_edge, filter::nearest);
  float4 texel = layer_tex.sample(s, in.uv);
  if (texel.a < 0.002f) {
    discard_fragment();
  }
  return texel * comp.opacity;
}
