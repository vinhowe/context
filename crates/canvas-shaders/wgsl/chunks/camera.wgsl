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
