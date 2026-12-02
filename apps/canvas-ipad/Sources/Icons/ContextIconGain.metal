#include <metal_stdlib>
#include <SwiftUI/SwiftUI_Metal.h>
using namespace metal;

static inline float srgbToLinear(float c) {
  return (c <= 0.04045f) ? (c / 12.92f) : pow((c + 0.055f) / 1.055f, 2.4f);
}

static inline float linearToSrgb(float c) {
  float v = clamp(c, 0.0f, 1.0f);
  return (v <= 0.0031308f) ? (12.92f * v) : (1.055f * pow(v, 1.0f / 2.4f) - 0.055f);
}

static inline float3 srgbToOklab(float3 rgb) {
  float r = srgbToLinear(rgb.r);
  float g = srgbToLinear(rgb.g);
  float b = srgbToLinear(rgb.b);

  float l = 0.4122214708f * r + 0.5363325363f * g + 0.0514459929f * b;
  float m = 0.2119034982f * r + 0.6806995451f * g + 0.1073969566f * b;
  float s = 0.0883024619f * r + 0.2817188376f * g + 0.6299787005f * b;

  float l_ = (l > 0.0f) ? pow(l, 1.0f / 3.0f) : 0.0f;
  float m_ = (m > 0.0f) ? pow(m, 1.0f / 3.0f) : 0.0f;
  float s_ = (s > 0.0f) ? pow(s, 1.0f / 3.0f) : 0.0f;

  return float3(
    0.2104542553f * l_ + 0.7936177850f * m_ - 0.0040720468f * s_,
    1.9779984951f * l_ - 2.4285922050f * m_ + 0.4505937099f * s_,
    0.0259040371f * l_ + 0.7827717662f * m_ - 0.8086757660f * s_
  );
}

static inline float3 oklabToSrgb(float3 lab) {
  float l_ = lab.x + 0.3963377774f * lab.y + 0.2158037573f * lab.z;
  float m_ = lab.x - 0.1055613458f * lab.y - 0.0638541728f * lab.z;
  float s_ = lab.x - 0.0894841775f * lab.y - 1.2914855480f * lab.z;

  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;

  float r = +4.0767416621f * l - 3.3077115913f * m + 0.2309699292f * s;
  float g = -1.2684380046f * l + 2.6097574011f * m - 0.3413193965f * s;
  float b = -0.0041960863f * l - 0.7034186147f * m + 1.7076147010f * s;

  return float3(linearToSrgb(r), linearToSrgb(g), linearToSrgb(b));
}

/// Exact Web Icon.svelte mean-preserving OKLCH contrast gain:
/// lifts alpha first, then OKLCH lightness away from surfaceL without washing out semantic chroma.
[[ stitchable ]] half4 contextIconGain(float2 position, half4 color, float gain, float surfaceL) {
  (void)position;
  float alpha = float(color.a);
  if (alpha <= 1e-5f) {
    return half4(0.0h);
  }
  float3 rgb = clamp(float3(color.rgb) / alpha, 0.0f, 1.0f);
  float3 lab = srgbToOklab(rgb);
  float L = lab.x;
  float C = length(lab.yz);

  float lBoost = surfaceL + (L - surfaceL) * max(1.0f, alpha * gain);
  float lOut = clamp(lBoost, min(L, C), max(L, 1.0f - 1.15f * C));
  float aOut = min(1.0f, alpha * gain);

  float3 outRgb = oklabToSrgb(float3(lOut, lab.y, lab.z));
  return half4(half3(outRgb * aOut), half(aOut));
}
