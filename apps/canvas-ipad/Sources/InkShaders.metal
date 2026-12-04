#include <metal_stdlib>
using namespace metal;

struct InkCameraUniforms {
  float2 origin;
  float2 viewport;
  float zoom;
  float dpr;
  float is_dark;
  float is_linear;
};

struct InkSegment {
  float2 p0;
  float2 p1;
  float4 color;
  float4 radii; // x = r0, y = r1, zw = quadratic Bezier control offset from chord midpoint
};

static inline float ink_linear_channel_to_srgb(float v) {
  float c = clamp(v, 0.0f, 1.0f);
  return (c <= 0.0031308f) ? (c * 12.92f) : (1.055f * pow(c, 1.0f / 2.4f) - 0.055f);
}

static inline float3 ink_encode_surface_rgb(float3 lin, float is_linear) {
  if (is_linear > 1.5f) {
    float3 p3 = float3(
      0.82246197f * lin.r + 0.17753803f * lin.g,
      0.03319420f * lin.r + 0.96680580f * lin.g,
      0.01708263f * lin.r + 0.07239744f * lin.g + 0.91051993f * lin.b
    );
    return float3(
      ink_linear_channel_to_srgb(p3.r),
      ink_linear_channel_to_srgb(p3.g),
      ink_linear_channel_to_srgb(p3.b)
    );
  }
  if (is_linear > 0.5f) {
    return lin;
  }
  return float3(
    ink_linear_channel_to_srgb(lin.r),
    ink_linear_channel_to_srgb(lin.g),
    ink_linear_channel_to_srgb(lin.b)
  );
}

static inline float ink_cbrt_signed(float v) {
  return (fabs(v) < 1e-12f) ? 0.0f : copysign(pow(fabs(v), 1.0f / 3.0f), v);
}

static inline float2 sd_quad_bezier(float2 pos, float2 a, float2 b, float2 c) {
  float2 aa = b - a;
  float2 bb = a - 2.0f * b + c;
  float bb_dot = dot(bb, bb);
  if (bb_dot < 0.0016f) {
    float2 pa = pos - a;
    float2 ca = c - a;
    float t = clamp(dot(pa, ca) / max(dot(ca, ca), 0.0001f), 0.0f, 1.0f);
    return float2(length(pa - ca * t), t);
  }
  float2 cc = aa * 2.0f;
  float2 dd = a - pos;
  float kk = 1.0f / bb_dot;
  float kx = kk * dot(aa, bb);
  float ky = kk * (2.0f * dot(aa, aa) + dot(dd, bb)) / 3.0f;
  float kz = kk * dot(dd, aa);

  float p = ky - kx * kx;
  float p3 = p * p * p;
  float q = kx * (2.0f * kx * kx - 3.0f * ky) + kz;
  float h = q * q + 4.0f * p3;

  if (h >= 0.0f) {
    float sh = sqrt(h);
    float2 x = (float2(sh, -sh) - q) * 0.5f;
    float t = clamp(ink_cbrt_signed(x.x) + ink_cbrt_signed(x.y) - kx, 0.0f, 1.0f);
    float2 q_pt = dd + (cc + bb * t) * t;
    return float2(length(q_pt), t);
  }

  float z = sqrt(max(-p, 1e-12f));
  float v = acos(clamp(q / min(p * z * 2.0f, -1e-12f), -1.0f, 1.0f)) / 3.0f;
  float m = cos(v);
  float n = sin(v) * 1.732050808f;
  float3 roots = clamp(float3(m + m, -n - m, n - m) * z - float3(kx), float3(0.0f), float3(1.0f));

  float2 q0 = dd + (cc + bb * roots.x) * roots.x;
  float d0 = dot(q0, q0);
  float2 q1 = dd + (cc + bb * roots.y) * roots.y;
  float d1 = dot(q1, q1);
  float2 q2 = dd + (cc + bb * roots.z) * roots.z;
  float d2 = dot(q2, q2);

  float best_d = d0;
  float best_t = roots.x;
  if (d1 < best_d) {
    best_d = d1;
    best_t = roots.y;
  }
  if (d2 < best_d) {
    best_d = d2;
    best_t = roots.z;
  }
  return float2(sqrt(max(best_d, 0.0f)), best_t);
}

struct InkVsOut {
  float4 pos [[position]];
  float2 screen_pt;
  float2 a_pt [[flat]];
  float2 ctrl_pt [[flat]];
  float2 b_pt [[flat]];
  float3 radii_aa [[flat]];
  float4 color [[flat]];
};

vertex InkVsOut ink_vs(
  uint vid [[vertex_id]],
  uint iid [[instance_id]],
  constant InkCameraUniforms &cam [[buffer(0)]],
  const device InkSegment *segs [[buffer(1)]]
) {
  constexpr float2 quad[6] = {
    float2(0.0f, 0.0f), float2(1.0f, 0.0f), float2(0.0f, 1.0f),
    float2(1.0f, 0.0f), float2(1.0f, 1.0f), float2(0.0f, 1.0f)
  };
  InkSegment seg = segs[iid];
  float2 a = seg.p0 * cam.zoom;
  float2 b = seg.p1 * cam.zoom;
  float2 ctrl = (a + b) * 0.5f + seg.radii.zw * cam.zoom;
  float r0 = max(seg.radii.x * cam.zoom, 0.6f);
  float r1 = max(seg.radii.y * cam.zoom, 0.6f);
  float aa = 0.65f / max(cam.dpr, 1.0f);
  float pad = max(r0, r1) + aa + 2.0f;

  float2 lo = min(min(a, b), ctrl) - float2(pad);
  float2 hi = max(max(a, b), ctrl) + float2(pad);
  float2 screen = mix(lo, hi, quad[vid]);

  float2 ndc = float2(
    (screen.x / cam.viewport.x) * 2.0f - 1.0f,
    1.0f - (screen.y / cam.viewport.y) * 2.0f
  );

  InkVsOut out;
  out.pos = float4(ndc, 0.0f, 1.0f);
  out.screen_pt = screen;
  out.a_pt = a;
  out.ctrl_pt = ctrl;
  out.b_pt = b;
  out.radii_aa = float3(r0, r1, aa);
  out.color = float4(ink_encode_surface_rgb(seg.color.rgb, cam.is_linear), seg.color.a);
  return out;
}

fragment float4 ink_fs(InkVsOut in [[stage_in]]) {
  float2 hit = sd_quad_bezier(in.screen_pt, in.a_pt, in.ctrl_pt, in.b_pt);
  float radius = mix(in.radii_aa.x, in.radii_aa.y, hit.y);
  float aa = in.radii_aa.z;
  float alpha = (1.0f - smoothstep(radius - aa, radius + aa, hit.x)) * in.color.a;
  if (alpha < 0.002f) {
    discard_fragment();
  }
  return float4(in.color.rgb, alpha);
}
