// @section vs_out_fields
  @builtin(position) pos: vec4<f32>,
  @location(0) screen_px: vec2<f32>,
  @location(1) @interpolate(flat) a_px: vec2<f32>,
  @location(2) @interpolate(flat) ctrl_px: vec2<f32>,
  @location(3) @interpolate(flat) b_px: vec2<f32>,
  @location(4) @interpolate(flat) radii_aa: vec4<f32>,
  @location(5) @interpolate(flat) color: vec4<f32>,
// @section quad_verts
  var quad = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0),
  );
// @section vs_quad_bounds
  let seg = segs[iid];
  let a = (seg.p0 + cam.anchor_offset_rel) * cam.zoom;
  let b = (seg.p1 + cam.anchor_offset_rel) * cam.zoom;
  let ctrl = (a + b) * 0.5 + seg.radii.zw * cam.zoom;
  let r0 = max(abs(seg.radii.x) * cam.zoom, 0.6);
  let r1 = max(abs(seg.radii.y) * cam.zoom, 0.6);
  let clip_flags = select(0.0, 1.0, seg.radii.x < 0.0) + select(0.0, 2.0, seg.radii.y < 0.0);
  let aa = 0.65 / max(cam.dpr, 1.0);
  let pad = max(r0, r1) + aa + 2.0;

  let chord = b - a;
  let chord_len = length(chord);
  let dir = select(vec2<f32>(1.0, 0.0), chord / max(chord_len, 1e-4), chord_len > 1e-4);
  let nrm = vec2<f32>(-dir.y, dir.x);
  let dc = ctrl - a;
  let c_u = dot(dc, dir);
  let c_v = dot(dc, nrm);
  let min_u = min(0.0, min(chord_len, c_u)) - pad;
  let max_u = max(0.0, max(chord_len, c_u)) + pad;
  let min_v = min(0.0, c_v) - pad;
  let max_v = max(0.0, c_v) + pad;
// @section vs_return
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.screen_px = screen;
  out.a_px = a;
  out.ctrl_px = ctrl;
  out.b_px = b;
  out.radii_aa = vec4<f32>(r0, r1, aa, clip_flags);
  out.color = vec4<f32>(encode_surface_rgb(seg.color.rgb, cam.is_linear), seg.color.a);
  return out;
// @section fs_body
  let hit = sd_quad_bezier(in.screen_px, in.a_px, in.ctrl_px, in.b_px);
  if (ink_join_clipped(in.screen_px, in.a_px, in.ctrl_px, in.b_px, hit.y, in.radii_aa.w)) {
    discard;
  }
  let radius = mix(in.radii_aa.x, in.radii_aa.y, hit.y);
  let aa = in.radii_aa.z;
  let alpha = (1.0 - smoothstep(radius - aa, radius + aa, hit.x)) * in.color.a;
  if (alpha < 0.002) {
    discard;
  }
  return vec4<f32>(in.color.rgb, alpha);
