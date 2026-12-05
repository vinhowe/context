// Unified WGSL color conversion utilities for:
//   surface_mode = 0: clamped 8-bit sRGB gamma (Web 8-bit sRGB & iPad 8-bit sRGB)
//   surface_mode = 1: extended sRGB gamma (WebGPU rgba16float + colorSpace: "srgb")
//   surface_mode = 2: clamped 8-bit Display P3 gamma (WebGPU 8-bit Display P3)
//   surface_mode = 3: extended linear sRGB / scRGB passthrough (iPad Metal rgba16Float EDR)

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

fn srgb_channel_to_linear(v: f32) -> f32 {
  let c = clamp(v, 0.0, 1.0);
  if (c <= 0.04045) {
    return c / 12.92;
  }
  return pow((c + 0.055) / 1.055, 2.4);
}

fn srgb_to_linear(rgb: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    srgb_channel_to_linear(rgb.r),
    srgb_channel_to_linear(rgb.g),
    srgb_channel_to_linear(rgb.b),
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

fn linear_srgb_to_linear_p3(rgb: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    0.8224620 * rgb.r + 0.1775380 * rgb.g,
    0.0331942 * rgb.r + 0.9668058 * rgb.g,
    0.0170826 * rgb.r + 0.0723974 * rgb.g + 0.9105200 * rgb.b,
  );
}

fn encode_surface_rgb(lin: vec3<f32>, surface_mode: f32) -> vec3<f32> {
  if (surface_mode > 2.5) {
    return lin;
  }
  if (surface_mode > 1.5) {
    return linear_to_srgb(linear_srgb_to_linear_p3(lin));
  }
  if (surface_mode > 0.5) {
    return linear_to_extended_srgb(lin);
  }
  return linear_to_srgb(lin);
}

fn encode_srgb_const(srgb: vec3<f32>, surface_mode: f32) -> vec3<f32> {
  if (surface_mode > 2.5) {
    return srgb_to_linear(srgb);
  }
  return srgb;
}

fn encode_srgb_tex_to_surface(premult: vec4<f32>, surface_mode: f32) -> vec4<f32> {
  if (surface_mode <= 1.5 || surface_mode > 2.5 || premult.a <= 0.0001) {
    return premult;
  }
  let unpremult = premult.rgb / premult.a;
  let p3 = linear_to_srgb(linear_srgb_to_linear_p3(extended_srgb_to_linear(unpremult)));
  return vec4<f32>(p3 * premult.a, premult.a);
}

fn oklch_to_surface(l: f32, c: f32, h_deg: f32, surface_mode: f32) -> vec3<f32> {
  return encode_surface_rgb(oklch_to_linear(l, c, h_deg), surface_mode);
}
