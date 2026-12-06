// Instanced SDF Variable-Width Quadratic Bezier Ink Capsules
// @include color_math
// @include ink_bezier

// @include camera

struct InkSegment {
  p0: vec2<f32>,
  p1: vec2<f32>,
  color: vec4<f32>,
  radii: vec4<f32>, // x = r0 (neg = clipped start join), y = r1 (neg = clipped end join), zw = quadratic control offset
};

@group(0) @binding(0) var<uniform> cam: CameraUniforms;
@group(0) @binding(1) var<storage, read> segs: array<InkSegment>;

struct InkVsOut {
// @include ink_common#vs_out_fields
};

@vertex
fn ink_vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> InkVsOut {
// @include ink_common#quad_verts
// @include ink_common#vs_quad_bounds
  let q = quad[vid];
  let screen = a + dir * mix(min_u, max_u, q.x) + nrm * mix(min_v, max_v, q.y);

  let ndc = vec2<f32>(
    (screen.x / cam.viewport.x) * 2.0 - 1.0,
    1.0 - (screen.y / cam.viewport.y) * 2.0,
  );

  var out: InkVsOut;
// @include ink_common#vs_return
}

@fragment
fn ink_fs(in: InkVsOut) -> @location(0) vec4<f32> {
// @include ink_common#fs_body
}
