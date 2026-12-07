// GENERATED FILE — DO NOT EDIT. Run `cargo run -p canvas-shaders` to regenerate.
// Source: crates/canvas-shaders/wgsl/grid.wgsl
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
struct GridVsOut {
    metal::float4 pos;
    metal::float2 screen_css;
    char _pad2[8];
    metal::float3 bg_rgb;
    metal::float3 dot_rgb;
    metal::float4 spacing;
    metal::float4 params;
};
struct type_6 {
    metal::float2 inner[3];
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

static float dot_coverage(
    metal::float2 world_pos,
    float spacing,
    float inv_spacing,
    float zoom,
    float radius_px,
    float aa
) {
    metal::float2 cell = world_pos * inv_spacing;
    metal::float2 nearest = (cell - metal::rint(cell)) * (spacing * zoom);
    float dist = metal::length(nearest);
    return 1.0 - metal::smoothstep(radius_px - aa, radius_px + aa, dist);
}

struct grid_vsInput {
};
struct grid_vsOutput {
    metal::float4 pos [[position]];
    metal::float2 screen_css [[user(loc0), center_perspective]];
    metal::float3 bg_rgb [[user(loc1), flat]];
    metal::float3 dot_rgb [[user(loc2), flat]];
    metal::float4 spacing [[user(loc3), flat]];
    metal::float4 params [[user(loc4), flat]];
};
vertex grid_vsOutput grid_vs(
  uint vid [[vertex_id]]
, constant CameraUniforms& cam [[buffer(0)]]
) {
    type_6 corners = type_6 {{metal::float2(-1.0, -1.0), metal::float2(3.0, -1.0), metal::float2(-1.0, 3.0)}};
    GridVsOut out = {};
    metal::float2 ndc = corners.inner[vid];
    metal::float2 uv = metal::float2((ndc.x * 0.5) + 0.5, 0.5 - (ndc.y * 0.5));
    float _e27 = cam.zoom;
    float zoom_1 = metal::max(_e27, 0.0001);
    float log_step = metal::log2(metal::max(24.0 / zoom_1, 0.0001));
    float base_pow = metal::floor(log_step / 2.0) * 2.0;
    float fine = metal::exp2(base_pow) * 4.0;
    float coarse = fine * 4.0;
    float blend = metal::clamp((log_step - base_pow) / 2.0, 0.0, 1.0);
    float _e53 = cam.is_dark;
    bool dark = _e53 > 0.5;
    float bg_l = dark ? 0.165 : 0.985;
    float dot_l = dark ? 0.47 : 0.68;
    out.pos = metal::float4(ndc, 0.0, 1.0);
    metal::float2 _e70 = cam.viewport;
    out.screen_css = uv * _e70;
    float _e77 = cam.is_linear;
    metal::float3 _e78 = oklch_to_surface(bg_l, 0.0, 0.0, _e77);
    out.bg_rgb = _e78;
    float _e84 = cam.is_linear;
    metal::float3 _e85 = oklch_to_surface(dot_l, 0.0, 0.0, _e84);
    out.dot_rgb = _e85;
    out.spacing = metal::float4(fine, 1.0 / fine, coarse, 1.0 / coarse);
    float _e101 = cam.dpr;
    out.params = metal::float4(1.0 / zoom_1, (1.0 - blend) * 0.72, 0.65 / metal::max(_e101, 1.0), zoom_1);
    GridVsOut _e107 = out;
    const auto _tmp = _e107;
    return grid_vsOutput { _tmp.pos, _tmp.screen_css, _tmp.bg_rgb, _tmp.dot_rgb, _tmp.spacing, _tmp.params };
}


struct grid_fsInput {
    metal::float2 screen_css [[user(loc0), center_perspective]];
    metal::float3 bg_rgb [[user(loc1), flat]];
    metal::float3 dot_rgb [[user(loc2), flat]];
    metal::float4 spacing_1 [[user(loc3), flat]];
    metal::float4 params [[user(loc4), flat]];
};
struct grid_fsOutput {
    metal::float4 member_1 [[color(0)]];
};
fragment grid_fsOutput grid_fs(
  grid_fsInput varyings_1 [[stage_in]]
, metal::float4 pos [[position]]
, constant CameraUniforms& cam [[buffer(0)]]
) {
    const GridVsOut in = { pos, varyings_1.screen_css, {}, varyings_1.bg_rgb, varyings_1.dot_rgb, varyings_1.spacing_1, varyings_1.params };
    metal::float2 _e3 = cam.origin;
    metal::float2 world = _e3 + (in.screen_css * in.params.x);
    float _e18 = dot_coverage(world, in.spacing.x, in.spacing.y, in.params.w, 1.3, in.params.z);
    float cov_fine = _e18 * in.params.y;
    float _e31 = dot_coverage(world, in.spacing.z, in.spacing.w, in.params.w, 1.65, in.params.z);
    float strength = metal::max(cov_fine, _e31);
    return grid_fsOutput { metal::float4(metal::mix(in.bg_rgb, in.dot_rgb, strength), 1.0) };
}
