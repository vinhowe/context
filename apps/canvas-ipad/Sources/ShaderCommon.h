#pragma once
#ifdef __METAL_VERSION__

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

#endif
