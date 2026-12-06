// GENERATED FILE — DO NOT EDIT. Run `cargo run -p canvas-shaders` to regenerate.
// Source: crates/canvas-shaders/wgsl/rect.wgsl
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
struct RectInstance {
    metal::float2 origin_rel;
    metal::float2 size;
    metal::float4 color;
    metal::float4 params;
};
typedef RectInstance type_5[1];
struct RectVsOut {
    metal::float4 pos;
    metal::float2 local_px;
    metal::float2 half_size_px;
    metal::float4 fill_color;
    metal::packed_float3 border_rgb;
    float radius_px;
    float stroke_px;
    float stroke_mode;
    char _pad8[8];
};
struct type_7 {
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
    float b_4 = c * metal::sin(h);
    float l_3 = (l + (0.39633778 * a_2)) + (0.21580376 * b_4);
    float m = (l - (0.10556135 * a_2)) - (0.06385417 * b_4);
    float s = (l - (0.08948418 * a_2)) - (1.2914855 * b_4);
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
    bool local_1 = {};
    bool local_2 = {};
    if (!((surface_mode_2 <= 1.5))) {
        local_1 = surface_mode_2 > 2.5;
    } else {
        local_1 = true;
    }
    bool _e10 = local_1;
    if (!(_e10)) {
        local_2 = premult.w <= 0.0001;
    } else {
        local_2 = true;
    }
    bool _e18 = local_2;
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

static float sd_round_box(
    metal::float2 p,
    metal::float2 b,
    float r
) {
    bool local_3 = {};
    float m_1 = metal::min(b.x, b.y);
    float rc = metal::min(r, m_1);
    if (rc <= 0.001) {
        metal::float2 q0_ = metal::abs(p) - b;
        return metal::length(metal::max(q0_, metal::float2(0.0))) + metal::min(metal::max(q0_.x, q0_.y), 0.0);
    }
    float lead = metal::min(rc * 1.5, m_1);
    float t = metal::clamp(((lead / rc) - 1.0) * 2.0, 0.0, 1.0);
    float exp_p = metal::mix(2.0, 3.2490096, t);
    metal::float2 q = (metal::abs(p) - b) + metal::float2(lead);
    if (!((q.x <= 0.0))) {
        local_3 = q.y <= 0.0;
    } else {
        local_3 = true;
    }
    bool _e49 = local_3;
    if (_e49) {
        return metal::max(q.x, q.y) - lead;
    }
    float u = q.x / lead;
    float v_4 = q.y / lead;
    float up = metal::pow(u, exp_p);
    float vp = metal::pow(v_4, exp_p);
    float sp = up + vp;
    float s_1 = metal::pow(sp, 1.0 / exp_p);
    float grad = metal::max((s_1 / metal::max(sp, 0.000000000001)) * metal::length(metal::float2(up / u, vp / v_4)), 0.001);
    return ((s_1 - 1.0) * lead) / grad;
}

static float sd_ellipse(
    metal::float2 p_1,
    metal::float2 b_1
) {
    metal::float2 sb = metal::max(b_1, metal::float2(0.001));
    float k0_ = metal::length(p_1 / sb);
    if (k0_ < 0.00001) {
        return -(metal::min(sb.x, sb.y));
    }
    float k1_ = metal::length(p_1 / (sb * sb));
    return (k0_ * (k0_ - 1.0)) / metal::max(k1_, 0.000001);
}

static float sd_diamond(
    metal::float2 p_2,
    metal::float2 b_2,
    float r_1
) {
    metal::float2 sb_1 = metal::max(b_2, metal::float2(0.001));
    float edge_len = metal::length(sb_1);
    float area = metal::max(sb_1.x * sb_1.y, 0.0001);
    float rc_1 = metal::min(metal::max(r_1, 0.0), (0.25 * area) / metal::max(edge_len, 0.0001));
    float scale = metal::max(0.05, 1.0 - ((rc_1 * edge_len) / area));
    metal::float2 bs = sb_1 * scale;
    metal::float2 q_1 = metal::abs(p_2);
    metal::float2 pa = q_1 - metal::float2(bs.x, 0.0);
    metal::float2 ba = metal::float2(-(bs.x), bs.y);
    float h_1 = metal::clamp(metal::dot(pa, ba) / metal::max(metal::dot(ba, ba), 0.000001), 0.0, 1.0);
    float dist = metal::length(pa - (ba * h_1));
    bool inside = ((q_1.x * bs.y) + (q_1.y * bs.x)) < (bs.x * bs.y);
    return (inside ? -(dist) : dist) - rc_1;
}

static float sd_card_shape(
    float shape_kind,
    metal::float2 p_3,
    metal::float2 b_3,
    float r_2
) {
    if (shape_kind >= 1.5) {
        float _e6 = sd_diamond(p_3, b_3, r_2);
        return _e6;
    }
    if (shape_kind >= 0.5) {
        float _e9 = sd_ellipse(p_3, b_3);
        return _e9;
    }
    float _e10 = sd_round_box(p_3, b_3, r_2);
    return _e10;
}

struct rect_vsInput {
};
struct rect_vsOutput {
    metal::float4 pos [[position]];
    metal::float2 local_px [[user(loc0), center_perspective]];
    metal::float2 half_size_px [[user(loc1), flat]];
    metal::float4 fill_color [[user(loc2), flat]];
    metal::float3 border_rgb [[user(loc3), flat]];
    float radius_px [[user(loc4), flat]];
    float stroke_px [[user(loc5), flat]];
    float stroke_mode [[user(loc6), flat]];
};
vertex rect_vsOutput rect_vs(
  uint vid [[vertex_id]]
, uint iid [[instance_id]]
, constant CameraUniforms& cam [[buffer(0)]]
, device type_5 const& rects [[buffer(1)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(30)]]
) {
    type_7 quad_ = type_7 {{metal::float2(0.0, 0.0), metal::float2(1.0, 0.0), metal::float2(0.0, 1.0), metal::float2(1.0, 0.0), metal::float2(1.0, 1.0), metal::float2(0.0, 1.0)}};
    RectVsOut out = {};
    bool local = {};
    RectInstance inst = rects[iid];
    float _e29 = cam.zoom;
    metal::float2 size_px = inst.size * _e29;
    metal::float2 half_px = size_px * 0.5;
    metal::float2 corner = quad_.inner[vid];
    metal::float2 local_4 = (corner - metal::float2(0.5)) * (size_px + metal::float2(4.0 * 2.0));
    float c_4 = metal::cos(inst.params.y);
    float s_2 = metal::sin(inst.params.y);
    metal::float2 rotated = metal::float2((local_4.x * c_4) - (local_4.y * s_2), (local_4.x * s_2) + (local_4.y * c_4));
    metal::float2 _e63 = cam.anchor_offset_rel;
    float _e71 = cam.zoom;
    metal::float2 center_px = ((inst.origin_rel + _e63) + (inst.size * 0.5)) * _e71;
    metal::float2 screen = center_px + rotated;
    float _e78 = cam.viewport.x;
    float _e88 = cam.viewport.y;
    metal::float2 ndc = metal::float2(((screen.x / _e78) * 2.0) - 1.0, 1.0 - ((screen.y / _e88) * 2.0));
    float _e99 = cam.is_linear;
    metal::float3 _e100 = encode_surface_rgb(inst.color.xyz, _e99);
    metal::float3 _e103 = linear_to_srgb(inst.color.xyz);
    float _e119 = cam.is_dark;
    metal::float3 border_srgb = (_e119 > 0.5) ? metal::min((_e103 * 1.18) + metal::float3(0.08), metal::float3(1.0)) : metal::max(_e103 * 0.86, metal::float3(0.0));
    metal::float3 _e123 = srgb_to_linear(border_srgb);
    float _e126 = cam.is_linear;
    metal::float3 _e127 = encode_surface_rgb(_e123, _e126);
    out.pos = metal::float4(ndc, 0.0, 1.0);
    out.local_px = local_4;
    out.half_size_px = half_px;
    out.fill_color = metal::float4(_e100, inst.color.w);
    out.border_rgb = _e127;
    float _e145 = cam.zoom;
    out.radius_px = metal::min(inst.params.x * _e145, metal::min(half_px.x, half_px.y));
    float mode_raw = metal::max(inst.params.w, 0.0);
    float shape_kind_1 = metal::floor((mode_raw + 0.25) * 0.5);
    float hollow_flag = mode_raw - (shape_kind_1 * 2.0);
    if (inst.params.z > 0.0) {
        local = hollow_flag >= 0.5;
    } else {
        local = false;
    }
    bool is_hollow = local;
    out.stroke_mode = (shape_kind_1 * 2.0) + (is_hollow ? 1.0 : 0.0);
    if (inst.params.z <= 0.0) {
        out.stroke_px = 0.0;
    } else {
        if (is_hollow) {
            float _e191 = cam.zoom;
            out.stroke_px = metal::max(0.5, inst.params.z * _e191);
        } else {
            float _e200 = cam.zoom;
            out.stroke_px = metal::max(1.0, inst.params.z * metal::min(_e200, 1.5));
        }
    }
    RectVsOut _e206 = out;
    const auto _tmp = _e206;
    return rect_vsOutput { _tmp.pos, _tmp.local_px, _tmp.half_size_px, _tmp.fill_color, _tmp.border_rgb, _tmp.radius_px, _tmp.stroke_px, _tmp.stroke_mode };
}


struct rect_fsInput {
    metal::float2 local_px [[user(loc0), center_perspective]];
    metal::float2 half_size_px [[user(loc1), flat]];
    metal::float4 fill_color [[user(loc2), flat]];
    metal::float3 border_rgb [[user(loc3), flat]];
    float radius_px [[user(loc4), flat]];
    float stroke_px [[user(loc5), flat]];
    float stroke_mode [[user(loc6), flat]];
};
struct rect_fsOutput {
    metal::float4 member_1 [[color(0)]];
};
fragment rect_fsOutput rect_fs(
  rect_fsInput varyings_1 [[stage_in]]
, metal::float4 pos [[position]]
) {
    const RectVsOut in = { pos, varyings_1.local_px, varyings_1.half_size_px, varyings_1.fill_color, varyings_1.border_rgb, varyings_1.radius_px, varyings_1.stroke_px, varyings_1.stroke_mode };
    float shape_kind_2 = metal::floor((in.stroke_mode + 0.25) * 0.5);
    bool is_hollow_1 = (in.stroke_mode - (shape_kind_2 * 2.0)) >= 0.5;
    float _e16 = sd_card_shape(shape_kind_2, in.local_px, in.half_size_px, in.radius_px);
    float fill_cov = 1.0 - metal::smoothstep(-(1.0), 1.0, _e16);
    if (in.stroke_px <= 0.0) {
        float out_a = metal::clamp(in.fill_color.w * fill_cov, 0.0, 1.0);
        if (out_a < 0.002) {
            metal::discard_fragment();
        }
        return rect_fsOutput { metal::float4(in.fill_color.xyz, out_a) };
    }
    float border_cov = fill_cov * metal::smoothstep(-(in.stroke_px) - 1.0, -(in.stroke_px) + 1.0, _e16);
    if (is_hollow_1) {
        float out_a_1 = metal::clamp(in.fill_color.w * border_cov, 0.0, 1.0);
        if (out_a_1 < 0.002) {
            metal::discard_fragment();
        }
        return rect_fsOutput { metal::float4(in.fill_color.xyz, out_a_1) };
    }
    float fill_a = in.fill_color.w * fill_cov;
    float out_a_2 = metal::clamp(metal::max(fill_a, border_cov * 0.85), 0.0, 1.0);
    if (out_a_2 < 0.002) {
        metal::discard_fragment();
    }
    metal::float3 rgb_5 = metal::mix(in.fill_color.xyz, in.border_rgb, border_cov);
    return rect_fsOutput { metal::float4(rgb_5, out_a_2) };
}
