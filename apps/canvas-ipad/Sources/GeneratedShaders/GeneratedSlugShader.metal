// GENERATED FILE — DO NOT EDIT. Run `cargo run -p canvas-shaders` to regenerate.
// Source: crates/canvas-shaders/wgsl/slug.wgsl
// language: metal2.4
#include <metal_stdlib>
#include <simd/simd.h>

using metal::uint;

struct _mslBufferSizes {
    uint size1;
    uint size2;
    uint size3;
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
struct GlyphInstance {
    metal::float2 origin_rel;
    metal::float2 m_row0_;
    metal::float2 m_row1_;
    metal::float2 color_rg;
    metal::float2 color_ba;
    metal::float2 em_min;
    metal::float2 em_max;
    uint band_offset_bits;
    uint band_meta_bits;
};
struct SlugCurve {
    metal::float2 p0_;
    metal::float2 p1_;
    metal::float2 p2_;
    metal::float2 _pad;
};
typedef GlyphInstance type_6[1];
typedef SlugCurve type_7[1];
typedef uint type_8[1];
struct SlugVsOut {
    metal::float4 pos;
    metal::float2 em_pos;
    char _pad2[8];
    metal::float4 color;
    metal::float2 em_min;
    metal::float2 inv_em_extent;
    metal::float2 ppe;
    uint band_offset_bits;
    uint band_meta_bits;
    float edr_percep_l;
    char _pad9[12];
};
struct type_9 {
    metal::float2 inner[6];
};

static float linear_channel_to_srgb(
    float v
) {
    float c_3 = metal::clamp(v, 0.0, 1.0);
    if (c_3 <= 0.0031308) {
        return c_3 * 12.92;
    }
    return (1.055 * metal::pow(c_3, 0.41666666)) - 0.055;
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
    float c_4 = metal::clamp(v_1, 0.0, 1.0);
    if (c_4 <= 0.04045) {
        return c_4 / 12.92;
    }
    return metal::pow((c_4 + 0.055) / 1.055, 2.4);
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
    float a_1 = metal::abs(v_2);
    float e = (a_1 <= 0.0031308) ? (a_1 * 12.92) : ((1.055 * metal::pow(a_1, 0.41666666)) - 0.055);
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
    float a_2 = metal::abs(v_3);
    float l_2 = (a_2 <= 0.04045) ? (a_2 / 12.92) : metal::pow((a_2 + 0.055) / 1.055, 2.4);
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
    float a_3 = c * metal::cos(h);
    float b_1 = c * metal::sin(h);
    float l_3 = (l + (0.39633778 * a_3)) + (0.21580376 * b_1);
    float m = (l - (0.10556135 * a_3)) - (0.06385417 * b_1);
    float s = (l - (0.08948418 * a_3)) - (1.2914855 * b_1);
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
    bool local_3 = {};
    bool local_4 = {};
    if (!((surface_mode_2 <= 1.5))) {
        local_3 = surface_mode_2 > 2.5;
    } else {
        local_3 = true;
    }
    bool _e10 = local_3;
    if (!(_e10)) {
        local_4 = premult.w <= 0.0001;
    } else {
        local_4 = true;
    }
    bool _e18 = local_4;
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

static uint calc_root_code(
    float y0_,
    float y1_,
    float y2_
) {
    uint shift = (((y0_ > 0.0) ? 2u : 0u) | ((y1_ > 0.0) ? 4u : 0u)) | ((y2_ > 0.0) ? 8u : 0u);
    return (11892u >> shift) & 3u;
}

static metal::float2 solve_roots(
    float a,
    float b,
    float c_2
) {
    if (metal::abs(a) < 0.00001) {
        if (metal::abs(b) > 0.00000001) {
            float t_lin = c_2 / (2.0 * b);
            return metal::float2(t_lin, t_lin);
        }
        if (metal::abs(a) <= 0.000000000001) {
            return metal::float2(0.0, 0.0);
        }
    }
    float disc = (b * b) - (a * c_2);
    if (disc < 0.0) {
        float t_tan = (metal::abs(a) > 0.000000000001) ? (b / a) : 0.0;
        return metal::float2(t_tan, t_tan);
    }
    float d = metal::sqrt(disc);
    if (b >= 0.0) {
        float s_1 = b + d;
        if (s_1 == 0.0) {
            return metal::float2(0.0, 0.0);
        }
        return metal::float2(c_2 / s_1, s_1 / a);
    }
    float s_2 = b - d;
    return metal::float2(s_2 / a, c_2 / s_2);
}

static metal::float2 eval_h_band(
    metal::float2 em,
    float ppe_x,
    uint list_offset,
    uint count,
    device type_7 const& curves,
    device type_8 const& bands,
    constant _mslBufferSizes& _buffer_sizes
) {
    float xcov = 0.0;
    float xwgt = 0.0;
    uint i = 0u;
    bool loop_init = true;
    while(true) {
        if (!loop_init) {
            uint _e116 = i;
            i = _e116 + 1u;
        }
        loop_init = false;
        uint _e10 = i;
        if (_e10 < count) {
        } else {
            break;
        }
        {
            uint _e14 = i;
            uint _e17 = bands[list_offset + _e14];
            SlugCurve curve = curves[_e17];
            metal::float2 q0_ = curve.p0_ - em;
            metal::float2 q1_ = curve.p1_ - em;
            metal::float2 q2_ = curve.p2_ - em;
            if ((metal::max(metal::max(q0_.x, q1_.x), q2_.x) * ppe_x) < -0.5) {
                break;
            }
            uint _e37 = calc_root_code(q0_.y, q1_.y, q2_.y);
            if (_e37 == 0u) {
                continue;
            }
            metal::float2 a_4 = (q0_ - (2.0 * q1_)) + q2_;
            metal::float2 b_2 = q0_ - q1_;
            metal::float2 _e48 = solve_roots(a_4.y, b_2.y, q0_.y);
            if ((_e37 & 1u) != 0u) {
                float rx = ((((a_4.x * _e48.x) - (2.0 * b_2.x)) * _e48.x) + q0_.x) * ppe_x;
                float _e65 = xcov;
                xcov = _e65 - metal::clamp(rx + 0.5, 0.0, 1.0);
                float _e72 = xwgt;
                xwgt = metal::max(_e72, metal::clamp(1.0 - (metal::abs(rx) * 2.0), 0.0, 1.0));
            }
            if ((_e37 & 2u) != 0u) {
                float rx_1 = ((((a_4.x * _e48.y) - (2.0 * b_2.x)) * _e48.y) + q0_.x) * ppe_x;
                float _e98 = xcov;
                xcov = _e98 + metal::clamp(rx_1 + 0.5, 0.0, 1.0);
                float _e105 = xwgt;
                xwgt = metal::max(_e105, metal::clamp(1.0 - (metal::abs(rx_1) * 2.0), 0.0, 1.0));
            }
        }
    }
    float _e118 = xcov;
    float _e119 = xwgt;
    return metal::float2(_e118, _e119);
}

static metal::float2 eval_v_band(
    metal::float2 em_1,
    float ppe_y,
    uint list_offset_1,
    uint count_1,
    device type_7 const& curves,
    device type_8 const& bands,
    constant _mslBufferSizes& _buffer_sizes
) {
    float ycov = 0.0;
    float ywgt = 0.0;
    uint i_1 = 0u;
    bool loop_init_1 = true;
    while(true) {
        if (!loop_init_1) {
            uint _e116 = i_1;
            i_1 = _e116 + 1u;
        }
        loop_init_1 = false;
        uint _e10 = i_1;
        if (_e10 < count_1) {
        } else {
            break;
        }
        {
            uint _e14 = i_1;
            uint _e17 = bands[list_offset_1 + _e14];
            SlugCurve curve_1 = curves[_e17];
            metal::float2 q0_1 = curve_1.p0_ - em_1;
            metal::float2 q1_1 = curve_1.p1_ - em_1;
            metal::float2 q2_1 = curve_1.p2_ - em_1;
            if ((metal::max(metal::max(q0_1.y, q1_1.y), q2_1.y) * ppe_y) < -0.5) {
                break;
            }
            uint _e37 = calc_root_code(q0_1.x, q1_1.x, q2_1.x);
            if (_e37 == 0u) {
                continue;
            }
            metal::float2 a_5 = (q0_1 - (2.0 * q1_1)) + q2_1;
            metal::float2 b_3 = q0_1 - q1_1;
            metal::float2 _e48 = solve_roots(a_5.x, b_3.x, q0_1.x);
            if ((_e37 & 1u) != 0u) {
                float ry = ((((a_5.y * _e48.x) - (2.0 * b_3.y)) * _e48.x) + q0_1.y) * ppe_y;
                float _e65 = ycov;
                ycov = _e65 + metal::clamp(ry + 0.5, 0.0, 1.0);
                float _e72 = ywgt;
                ywgt = metal::max(_e72, metal::clamp(1.0 - (metal::abs(ry) * 2.0), 0.0, 1.0));
            }
            if ((_e37 & 2u) != 0u) {
                float ry_1 = ((((a_5.y * _e48.y) - (2.0 * b_3.y)) * _e48.y) + q0_1.y) * ppe_y;
                float _e98 = ycov;
                ycov = _e98 - metal::clamp(ry_1 + 0.5, 0.0, 1.0);
                float _e105 = ywgt;
                ywgt = metal::max(_e105, metal::clamp(1.0 - (metal::abs(ry_1) * 2.0), 0.0, 1.0));
            }
        }
    }
    float _e118 = ycov;
    float _e119 = ywgt;
    return metal::float2(_e118, _e119);
}

struct slug_vsInput {
};
struct slug_vsOutput {
    metal::float4 pos [[position]];
    metal::float2 em_pos [[user(loc0), center_perspective]];
    metal::float4 color [[user(loc1), flat]];
    metal::float2 em_min [[user(loc2), flat]];
    metal::float2 inv_em_extent [[user(loc3), flat]];
    metal::float2 ppe [[user(loc4), flat]];
    uint band_offset_bits [[user(loc5), flat]];
    uint band_meta_bits [[user(loc6), flat]];
    float edr_percep_l [[user(loc7), flat]];
};
vertex slug_vsOutput slug_vs(
  uint vid [[vertex_id]]
, uint iid [[instance_id]]
, constant CameraUniforms& cam [[buffer(0)]]
, device type_6 const& glyphs [[buffer(1)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(30)]]
) {
    type_9 quad_ = type_9 {{metal::float2(0.0, 0.0), metal::float2(1.0, 0.0), metal::float2(0.0, 1.0), metal::float2(1.0, 0.0), metal::float2(1.0, 1.0), metal::float2(0.0, 1.0)}};
    bool local = {};
    bool local_1 = {};
    SlugVsOut empty_out = {};
    SlugVsOut out = {};
    GlyphInstance inst = glyphs[iid];
    float _e27 = cam.zoom;
    float _e30 = cam.zoom;
    float det_px = (_e27 * _e30) * ((inst.m_row0_.x * inst.m_row1_.y) - (inst.m_row0_.y * inst.m_row1_.x));
    if (!((metal::abs(det_px) < 0.000000000001))) {
        local = inst.em_max.x <= inst.em_min.x;
    } else {
        local = true;
    }
    bool _e56 = local;
    if (!(_e56)) {
        local_1 = inst.em_max.y <= inst.em_min.y;
    } else {
        local_1 = true;
    }
    bool _e66 = local_1;
    if (_e66) {
        empty_out.pos = metal::float4(0.0, 0.0, 0.0, 1.0);
        empty_out.band_meta_bits = 0u;
        SlugVsOut _e76 = empty_out;
        const auto _tmp = _e76;
        return slug_vsOutput { _tmp.pos, _tmp.em_pos, _tmp.color, _tmp.em_min, _tmp.inv_em_extent, _tmp.ppe, _tmp.band_offset_bits, _tmp.band_meta_bits, _tmp.edr_percep_l };
    }
    float _e79 = cam.zoom;
    metal::float2 inv_row_x = _e79 * metal::float2(inst.m_row1_.y, -(inst.m_row0_.y));
    float _e89 = cam.zoom;
    metal::float2 inv_row_y = _e89 * metal::float2(-(inst.m_row1_.x), inst.m_row0_.x);
    float _e99 = cam.dpr;
    float dpr = metal::max(_e99, 1.0);
    metal::float2 ppe = metal::float2(metal::abs(det_px) / metal::max(metal::length(inv_row_x), 0.000000000001), metal::abs(det_px) / metal::max(metal::length(inv_row_y), 0.000000000001)) * dpr;
    metal::float2 pad_em = metal::float2(0.75) / metal::max(ppe, metal::float2(0.0001));
    metal::float2 _e125 = quad_.inner[vid];
    metal::float2 em_2 = metal::mix(inst.em_min - pad_em, inst.em_max + pad_em, _e125);
    metal::float2 _e130 = cam.anchor_offset_rel;
    metal::float2 world_rel = (inst.origin_rel + _e130) + metal::float2(metal::dot(inst.m_row0_, em_2), metal::dot(inst.m_row1_, em_2));
    float _e140 = cam.zoom;
    metal::float2 screen = world_rel * _e140;
    float _e146 = cam.viewport.x;
    float _e156 = cam.viewport.y;
    metal::float2 ndc = metal::float2(((screen.x / _e146) * 2.0) - 1.0, 1.0 - ((screen.y / _e156) * 2.0));
    float _e169 = cam.is_linear;
    metal::float3 _e170 = encode_surface_rgb(metal::float3(inst.color_rg, inst.color_ba.x), _e169);
    float lum = metal::clamp(metal::dot(metal::max(_e170, metal::float3(0.0)), metal::float3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    out.pos = metal::float4(ndc, 0.0, 1.0);
    out.em_pos = em_2;
    out.color = metal::float4(_e170, inst.color_ba.y);
    out.em_min = inst.em_min;
    out.inv_em_extent = metal::float2(1.0) / metal::max(inst.em_max - inst.em_min, metal::float2(0.000001));
    out.ppe = ppe;
    out.band_offset_bits = inst.band_offset_bits;
    out.band_meta_bits = inst.band_meta_bits;
    float _e214 = cam.is_linear;
    out.edr_percep_l = (_e214 > 2.5) ? metal::pow(lum, 0.45454547) : -1.0;
    SlugVsOut _e219 = out;
    const auto _tmp_1 = _e219;
    return slug_vsOutput { _tmp_1.pos, _tmp_1.em_pos, _tmp_1.color, _tmp_1.em_min, _tmp_1.inv_em_extent, _tmp_1.ppe, _tmp_1.band_offset_bits, _tmp_1.band_meta_bits, _tmp_1.edr_percep_l };
}

static uint naga_f2u32(float value) {
    return static_cast<uint>(metal::clamp(value, 0.0, 4294967000.0));
}


struct slug_fsInput {
    metal::float2 em_pos [[user(loc0), center_perspective]];
    metal::float4 color [[user(loc1), flat]];
    metal::float2 em_min [[user(loc2), flat]];
    metal::float2 inv_em_extent [[user(loc3), flat]];
    metal::float2 ppe [[user(loc4), flat]];
    uint band_offset_bits [[user(loc5), flat]];
    uint band_meta_bits [[user(loc6), flat]];
    float edr_percep_l [[user(loc7), flat]];
};
struct slug_fsOutput {
    metal::float4 member_1 [[color(0)]];
};
fragment slug_fsOutput slug_fs(
  slug_fsInput varyings_1 [[stage_in]]
, metal::float4 pos [[position]]
, device type_7 const& curves [[buffer(1)]]
, device type_8 const& bands [[buffer(2)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(30)]]
) {
    const SlugVsOut in = { pos, varyings_1.em_pos, {}, varyings_1.color, varyings_1.em_min, varyings_1.inv_em_extent, varyings_1.ppe, varyings_1.band_offset_bits, varyings_1.band_meta_bits, varyings_1.edr_percep_l };
    bool local_2 = {};
    float cov = {};
    if (in.band_meta_bits == 0u) {
        metal::discard_fragment();
    }
    uint band_offset = in.band_offset_bits & 8388607u;
    uint h_bands = in.band_meta_bits & 255u;
    uint v_bands = (in.band_meta_bits >> 8u) & 255u;
    if (!((h_bands == 0u))) {
        local_2 = v_bands == 0u;
    } else {
        local_2 = true;
    }
    bool _e23 = local_2;
    if (_e23) {
        metal::discard_fragment();
    }
    metal::float2 em_norm = metal::clamp((in.em_pos - in.em_min) * in.inv_em_extent, metal::float2(0.0), metal::float2(0.999999));
    uint h_idx = metal::min(naga_f2u32(metal::floor(em_norm.y * static_cast<float>(h_bands))), h_bands - 1u);
    uint v_idx = metal::min(naga_f2u32(metal::floor(em_norm.x * static_cast<float>(v_bands))), v_bands - 1u);
    uint h_hdr = band_offset + (h_idx * 2u);
    uint v_hdr = band_offset + ((h_bands + v_idx) * 2u);
    uint _e62 = bands[h_hdr];
    uint _e67 = bands[h_hdr + 1u];
    metal::float2 _e68 = eval_h_band(in.em_pos, in.ppe.x, _e62, _e67, curves, bands, _buffer_sizes);
    uint _e74 = bands[v_hdr];
    uint _e79 = bands[v_hdr + 1u];
    metal::float2 _e80 = eval_v_band(in.em_pos, in.ppe.y, _e74, _e79, curves, bands, _buffer_sizes);
    float weighted = metal::abs((_e68.x * _e68.y) + (_e80.x * _e80.y)) / metal::max(_e68.y + _e80.y, 0.000015258789);
    float raw_cov = metal::clamp(metal::max(weighted, metal::min(metal::abs(_e68.x), metal::abs(_e80.x))), 0.0, 1.0);
    cov = raw_cov;
    if (in.edr_percep_l >= 0.0) {
        float percep_l = in.edr_percep_l;
        float cov_dark = 1.0 - metal::pow(metal::max(1.0 - raw_cov, 0.0), 2.2);
        float cov_light = metal::pow(raw_cov, 2.2);
        cov = metal::mix(cov_dark, cov_light, percep_l);
    }
    float _e122 = cov;
    float out_a = metal::clamp(in.color.w * _e122, 0.0, 1.0);
    if (out_a < 0.002) {
        metal::discard_fragment();
    }
    return slug_fsOutput { metal::float4(in.color.xyz, out_a) };
}
