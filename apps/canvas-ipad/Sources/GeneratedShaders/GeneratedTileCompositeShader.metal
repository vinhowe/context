// GENERATED FILE — DO NOT EDIT. Run `cargo run -p canvas-shaders` to regenerate.
// Source: crates/canvas-shaders/wgsl/tile_composite.wgsl
// language: metal2.4
#include <metal_stdlib>
#include <simd/simd.h>

using metal::uint;

struct _mslBufferSizes {
    uint size1;
};

struct CameraUniforms {
    metal::float2 origin;
    metal::float2 viewport;
    float zoom;
    float dpr;
    float is_dark;
    float is_linear;
    metal::float2 anchor_offset_rel;
    metal::float2 _pad;
};
struct TileQuad {
    metal::float4 world_rel_size;
    metal::float4 uv_bounds;
    metal::float4 layer_meta;
};
typedef TileQuad type_3[1];
struct TileVsOut {
    metal::float4 pos;
    metal::float2 uv;
    uint layer;
    float opacity;
};
struct type_7 {
    metal::float2 inner[6];
};
static uint naga_f2u32(float value) {
    return static_cast<uint>(metal::clamp(value, 0.0, 4294967000.0));
}


struct tile_composite_vsInput {
};
struct tile_composite_vsOutput {
    metal::float4 pos [[position]];
    metal::float2 uv [[user(loc0), center_perspective]];
    uint layer [[user(loc1), flat]];
    float opacity [[user(loc2), flat]];
};
vertex tile_composite_vsOutput tile_composite_vs(
  uint vid [[vertex_id]]
, uint iid [[instance_id]]
, constant CameraUniforms& cam [[buffer(0)]]
, device type_3 const& quads [[buffer(1)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(30)]]
) {
    type_7 corners = type_7 {{metal::float2(0.0, 0.0), metal::float2(1.0, 0.0), metal::float2(0.0, 1.0), metal::float2(1.0, 0.0), metal::float2(1.0, 1.0), metal::float2(0.0, 1.0)}};
    TileVsOut out = {};
    metal::float2 c = corners.inner[vid];
    TileQuad q = quads[iid];
    float _e29 = cam.zoom;
    float zoom = metal::max(_e29, 0.0001);
    metal::float2 world_pt = q.world_rel_size.xy + (q.world_rel_size.zw * c);
    metal::float2 screen_px = world_pt * zoom;
    float _e43 = cam.viewport.x;
    float _e55 = cam.viewport.y;
    metal::float2 ndc = metal::float2(((screen_px.x / metal::max(_e43, 1.0)) * 2.0) - 1.0, 1.0 - ((screen_px.y / metal::max(_e55, 1.0)) * 2.0));
    out.pos = metal::float4(ndc, 0.0, 1.0);
    out.uv = metal::mix(q.uv_bounds.xy, q.uv_bounds.zw, c);
    out.layer = naga_f2u32(metal::max(metal::rint(q.layer_meta.x), 0.0));
    out.opacity = q.layer_meta.y;
    TileVsOut _e85 = out;
    const auto _tmp = _e85;
    return tile_composite_vsOutput { _tmp.pos, _tmp.uv, _tmp.layer, _tmp.opacity };
}


struct tile_composite_fsInput {
    metal::float2 uv [[user(loc0), center_perspective]];
    uint layer [[user(loc1), flat]];
    float opacity [[user(loc2), flat]];
};
struct tile_composite_fsOutput {
    metal::float4 member_1 [[color(0)]];
};
fragment tile_composite_fsOutput tile_composite_fs(
  tile_composite_fsInput varyings_1 [[stage_in]]
, metal::float4 pos [[position]]
, metal::texture2d_array<float, metal::access::sample> tile_atlas [[texture(0)]]
, metal::sampler tile_samp [[sampler(0)]]
) {
    const TileVsOut in = { pos, varyings_1.uv, varyings_1.layer, varyings_1.opacity };
    metal::float4 _e6 = tile_atlas.sample(tile_samp, in.uv, static_cast<int>(in.layer));
    return tile_composite_fsOutput { _e6 * in.opacity };
}
