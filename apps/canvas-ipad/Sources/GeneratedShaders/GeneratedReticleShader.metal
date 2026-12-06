// GENERATED FILE — DO NOT EDIT. Run `cargo run -p canvas-shaders` to regenerate.
// Source: crates/canvas-shaders/wgsl/reticle.wgsl
// language: metal2.4
#include <metal_stdlib>
#include <simd/simd.h>

using metal::uint;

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
struct ReticleUniforms {
    metal::float2 pos_px;
    float radius_px;
    float kind;
    metal::float4 color;
};
struct ReticleVsOut {
    metal::float4 pos;
    metal::float2 local_px;
    float radius_px;
    float kind;
    metal::float4 color;
    float is_dark;
    char _pad6[12];
    metal::float3 contrast;
    metal::float3 halo;
};
struct type_6 {
    metal::float2 inner[6];
};

static float linear_channel_to_srgb(
    float v
) {
    float c_2 = metal::clamp(v, 0.0, 1.0);
    if (c_2 <= 0.0031308) {
        return c_2 * 12.92;
    }
    return (1.055 * metal::pow(c_2, 0.41666666)) - 0.055;
}

static metal::float3 linear_to_srgb(
    metal::float3 rgb
) {
    float _e2 = linear_channel_to_srgb(rgb.x);
    float _e4 = linear_channel_to_srgb(rgb.y);
    float _e6 = linear_channel_to_srgb(rgb.z);
    return metal::float3(_e2, _e4, _e6);
}

static float srgb_channel_to_linear(
    float v_1
) {
    float c_3 = metal::clamp(v_1, 0.0, 1.0);
    if (c_3 <= 0.04045) {
        return c_3 / 12.92;
    }
    return metal::pow((c_3 + 0.055) / 1.055, 2.4);
}

static metal::float3 srgb_to_linear(
    metal::float3 rgb_1
) {
    float _e2 = srgb_channel_to_linear(rgb_1.x);
    float _e4 = srgb_channel_to_linear(rgb_1.y);
    float _e6 = srgb_channel_to_linear(rgb_1.z);
    return metal::float3(_e2, _e4, _e6);
}

static float linear_channel_to_extended_srgb(
    float v_2
) {
    float a = metal::abs(v_2);
    float e = (a <= 0.0031308) ? (a * 12.92) : ((1.055 * metal::pow(a, 0.41666666)) - 0.055);
    return (v_2 < 0.0) ? -(e) : e;
}

static metal::float3 linear_to_extended_srgb(
    metal::float3 rgb_2
) {
    float _e2 = linear_channel_to_extended_srgb(rgb_2.x);
    float _e4 = linear_channel_to_extended_srgb(rgb_2.y);
    float _e6 = linear_channel_to_extended_srgb(rgb_2.z);
    return metal::float3(_e2, _e4, _e6);
}

static float extended_srgb_channel_to_linear(
    float v_3
) {
    float a_1 = metal::abs(v_3);
    float l_2 = (a_1 <= 0.04045) ? (a_1 / 12.92) : metal::pow((a_1 + 0.055) / 1.055, 2.4);
    return (v_3 < 0.0) ? -(l_2) : l_2;
}

static metal::float3 extended_srgb_to_linear(
    metal::float3 rgb_3
) {
    float _e2 = extended_srgb_channel_to_linear(rgb_3.x);
    float _e4 = extended_srgb_channel_to_linear(rgb_3.y);
    float _e6 = extended_srgb_channel_to_linear(rgb_3.z);
    return metal::float3(_e2, _e4, _e6);
}

static metal::float3 oklch_to_linear(
    float l,
    float c,
    float h_deg
) {
    float h = h_deg * 0.017453292;
    float a_2 = c * metal::cos(h);
    float b = c * metal::sin(h);
    float l_3 = (l + (0.39633778 * a_2)) + (0.21580376 * b);
    float m = (l - (0.10556135 * a_2)) - (0.06385417 * b);
    float s = (l - (0.08948418 * a_2)) - (1.2914855 * b);
    float l3_ = (l_3 * l_3) * l_3;
    float m3_ = (m * m) * m;
    float s3_ = (s * s) * s;
    return metal::float3(((4.0767417 * l3_) - (3.3077116 * m3_)) + (0.23096994 * s3_), ((-1.268438 * l3_) + (2.6097574 * m3_)) - (0.34131938 * s3_), ((-0.0041960864 * l3_) - (0.7034186 * m3_)) + (1.7076147 * s3_));
}

static metal::float3 linear_srgb_to_linear_p3_(
    metal::float3 rgb_4
) {
    return metal::float3((0.822462 * rgb_4.x) + (0.177538 * rgb_4.y), (0.0331942 * rgb_4.x) + (0.9668058 * rgb_4.y), ((0.0170826 * rgb_4.x) + (0.0723974 * rgb_4.y)) + (0.91052 * rgb_4.z));
}

static metal::float3 encode_surface_rgb(
    metal::float3 lin,
    float surface_mode
) {
    if (surface_mode > 2.5) {
        return lin;
    }
    if (surface_mode > 1.5) {
        metal::float3 _e6 = linear_srgb_to_linear_p3_(lin);
        metal::float3 _e7 = linear_to_srgb(_e6);
        return _e7;
    }
    if (surface_mode > 0.5) {
        metal::float3 _e10 = linear_to_extended_srgb(lin);
        return _e10;
    }
    metal::float3 _e11 = linear_to_srgb(lin);
    return _e11;
}

static metal::float3 encode_srgb_const(
    metal::float3 srgb,
    float surface_mode_1
) {
    if (surface_mode_1 > 2.5) {
        metal::float3 _e4 = srgb_to_linear(srgb);
        return _e4;
    }
    return srgb;
}

static metal::float4 encode_srgb_tex_to_surface(
    metal::float4 premult,
    float surface_mode_2
) {
    bool local = {};
    bool local_1 = {};
    if (!((surface_mode_2 <= 1.5))) {
        local = surface_mode_2 > 2.5;
    } else {
        local = true;
    }
    bool _e10 = local;
    if (!(_e10)) {
        local_1 = premult.w <= 0.0001;
    } else {
        local_1 = true;
    }
    bool _e18 = local_1;
    if (_e18) {
        return premult;
    }
    metal::float3 unpremult = premult.xyz / metal::float3(premult.w);
    metal::float3 _e23 = extended_srgb_to_linear(unpremult);
    metal::float3 _e24 = linear_srgb_to_linear_p3_(_e23);
    metal::float3 _e25 = linear_to_srgb(_e24);
    return metal::float4(_e25 * premult.w, premult.w);
}

static metal::float3 oklch_to_surface(
    float l_1,
    float c_1,
    float h_deg_1,
    float surface_mode_3
) {
    metal::float3 _e4 = oklch_to_linear(l_1, c_1, h_deg_1);
    metal::float3 _e5 = encode_surface_rgb(_e4, surface_mode_3);
    return _e5;
}

struct reticle_vsInput {
};
struct reticle_vsOutput {
    metal::float4 pos [[position]];
    metal::float2 local_px [[user(loc0), center_perspective]];
    float radius_px [[user(loc1), flat]];
    float kind [[user(loc2), flat]];
    metal::float4 color [[user(loc3), flat]];
    float is_dark [[user(loc4), flat]];
    metal::float3 contrast [[user(loc5), flat]];
    metal::float3 halo [[user(loc6), flat]];
};
vertex reticle_vsOutput reticle_vs(
  uint vid [[vertex_id]]
, constant CameraUniforms& cam [[buffer(0)]]
, constant ReticleUniforms& ret [[buffer(1)]]
) {
    type_6 quad_ = type_6 {{metal::float2(-1.0, -1.0), metal::float2(1.0, -1.0), metal::float2(-1.0, 1.0), metal::float2(1.0, -1.0), metal::float2(1.0, 1.0), metal::float2(-1.0, 1.0)}};
    ReticleVsOut out = {};
    float _e23 = ret.radius_px;
    float half_ext = metal::max(_e23, 4.0) + 5.0;
    metal::float2 _e29 = quad_.inner[vid];
    metal::float2 local_2 = _e29 * half_ext;
    metal::float2 _e33 = ret.pos_px;
    metal::float2 screen = _e33 + local_2;
    float _e39 = cam.viewport.x;
    float _e49 = cam.viewport.y;
    metal::float2 ndc = metal::float2(((screen.x / _e39) * 2.0) - 1.0, 1.0 - ((screen.y / _e49) * 2.0));
    float _e58 = cam.is_dark;
    bool dark = _e58 > 0.5;
    out.pos = metal::float4(ndc, 0.0, 1.0);
    out.local_px = local_2;
    float _e70 = ret.radius_px;
    out.radius_px = _e70;
    float _e74 = ret.kind;
    out.kind = _e74;
    metal::float4 _e78 = ret.color;
    float _e82 = cam.is_linear;
    metal::float3 _e83 = encode_surface_rgb(_e78.xyz, _e82);
    float _e87 = ret.color.w;
    out.color = metal::float4(_e83, _e87);
    float _e92 = cam.is_dark;
    out.is_dark = _e92;
    float _e101 = cam.is_linear;
    metal::float3 _e102 = encode_srgb_const(dark ? metal::float3(0.94) : metal::float3(0.14), _e101);
    out.contrast = _e102;
    float _e111 = cam.is_linear;
    metal::float3 _e112 = encode_srgb_const(dark ? metal::float3(0.08) : metal::float3(0.98), _e111);
    out.halo = _e112;
    ReticleVsOut _e113 = out;
    const auto _tmp = _e113;
    return reticle_vsOutput { _tmp.pos, _tmp.local_px, _tmp.radius_px, _tmp.kind, _tmp.color, _tmp.is_dark, _tmp.contrast, _tmp.halo };
}


struct reticle_fsInput {
    metal::float2 local_px [[user(loc0), center_perspective]];
    float radius_px [[user(loc1), flat]];
    float kind [[user(loc2), flat]];
    metal::float4 color [[user(loc3), flat]];
    float is_dark [[user(loc4), flat]];
    metal::float3 contrast [[user(loc5), flat]];
    metal::float3 halo [[user(loc6), flat]];
};
struct reticle_fsOutput {
    metal::float4 member_1 [[color(0)]];
};
fragment reticle_fsOutput reticle_fs(
  reticle_fsInput varyings_1 [[stage_in]]
, metal::float4 pos [[position]]
) {
    const ReticleVsOut in = { pos, varyings_1.local_px, varyings_1.radius_px, varyings_1.kind, varyings_1.color, varyings_1.is_dark, {}, varyings_1.contrast, varyings_1.halo };
    float dist = metal::length(in.local_px);
    bool dark_1 = in.is_dark > 0.5;
    metal::float3 contrast = in.contrast;
    metal::float3 halo = in.halo;
    if (in.kind < 1.5) {
        float r = metal::max(in.radius_px, 1.75);
        float fill_cov = 1.0 - metal::smoothstep(r - 0.85, r + 0.85, dist);
        float ring_cov = (1.0 - metal::smoothstep((r + 1.15) - 0.85, (r + 1.15) + 0.85, dist)) * metal::smoothstep((r - 0.35) - 0.85, (r - 0.35) + 0.85, dist);
        float out_a = metal::max(fill_cov * 0.92, ring_cov * 0.72);
        if (out_a < 0.002) {
            metal::discard_fragment();
        }
        return reticle_fsOutput { metal::float4(metal::mix(contrast, in.color.xyz, fill_cov), out_a) };
    }
    float r_1 = metal::max(in.radius_px, 4.0);
    float ring_dist = metal::abs(dist - r_1);
    float ring_cov_1 = 1.0 - metal::smoothstep(0.9, 0.9 + 0.85, ring_dist);
    float halo_cov = 1.0 - metal::smoothstep(1.9, 1.9 + 0.85, ring_dist);
    float fill_cov_1 = (1.0 - metal::smoothstep(r_1 - 0.85, r_1 + 0.85, dist)) * (dark_1 ? 0.09 : 0.06);
    float out_a_1 = metal::clamp(metal::max(metal::max(fill_cov_1, halo_cov * 0.35), ring_cov_1 * 0.88), 0.0, 1.0);
    if (out_a_1 < 0.002) {
        metal::discard_fragment();
    }
    return reticle_fsOutput { metal::float4(metal::mix(halo, contrast, ring_cov_1), out_a_1) };
}
