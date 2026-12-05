// GENERATED FILE — DO NOT EDIT. Run `cargo run -p canvas-shaders` to regenerate.
// Source: crates/canvas-shaders/wgsl/composite.wgsl
// language: metal2.4
#include <metal_stdlib>
#include <simd/simd.h>

using metal::uint;

struct _mslBufferSizes {
    uint size0;
};

struct CompositeEntry {
    metal::float2 min_px;
    metal::float2 max_px;
    metal::float2 uv_min;
    metal::float2 uv_max;
    metal::float2 viewport;
    float opacity;
    float _pad;
};
typedef CompositeEntry type_2[1];
struct CompositeVsOut {
    metal::float4 pos;
    metal::float2 uv;
    float opacity;
    char _pad3[4];
};
struct type_7 {
    metal::float2 inner[6];
};

struct composite_vsInput {
};
struct composite_vsOutput {
    metal::float4 pos [[position]];
    metal::float2 uv [[user(loc0), center_perspective]];
    float opacity [[user(loc1), flat]];
};
vertex composite_vsOutput composite_vs(
  uint vid [[vertex_id]]
, uint iid [[instance_id]]
, device type_2 const& entries [[buffer(0)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(30)]]
) {
    type_7 quad_ = type_7 {{metal::float2(0.0, 0.0), metal::float2(1.0, 0.0), metal::float2(0.0, 1.0), metal::float2(1.0, 0.0), metal::float2(1.0, 1.0), metal::float2(0.0, 1.0)}};
    CompositeVsOut out = {};
    CompositeEntry comp = entries[iid];
    metal::float2 c = quad_.inner[vid];
    metal::float2 screen = metal::mix(comp.min_px, comp.max_px, c);
    metal::float2 ndc = metal::float2(((screen.x / comp.viewport.x) * 2.0) - 1.0, 1.0 - ((screen.y / comp.viewport.y) * 2.0));
    out.pos = metal::float4(ndc, 0.0, 1.0);
    out.uv = metal::mix(comp.uv_min, comp.uv_max, c);
    out.opacity = comp.opacity;
    CompositeVsOut _e58 = out;
    const auto _tmp = _e58;
    return composite_vsOutput { _tmp.pos, _tmp.uv, _tmp.opacity };
}


struct composite_fsInput {
    metal::float2 uv [[user(loc0), center_perspective]];
    float opacity [[user(loc1), flat]];
};
struct composite_fsOutput {
    metal::float4 member_1 [[color(0)]];
};
fragment composite_fsOutput composite_fs(
  composite_fsInput varyings_1 [[stage_in]]
, metal::float4 pos [[position]]
, metal::texture2d<float, metal::access::sample> layer_tex [[texture(0)]]
, metal::sampler layer_samp [[sampler(0)]]
) {
    const CompositeVsOut in = { pos, varyings_1.uv, varyings_1.opacity };
    metal::float4 texel = layer_tex.sample(layer_samp, in.uv);
    if (texel.w < 0.002) {
        metal::discard_fragment();
    }
    return composite_fsOutput { texel * in.opacity };
}
