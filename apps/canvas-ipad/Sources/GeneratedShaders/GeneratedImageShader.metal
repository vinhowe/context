// GENERATED FILE — DO NOT EDIT. Run `cargo run -p canvas-shaders` to regenerate.
// Source: crates/canvas-shaders/wgsl/image.wgsl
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
struct ImageEdrUniforms {
    float source_headroom;
    float display_headroom;
    float tex_is_linear;
    float _pad;
};
struct ImageQuadInstance {
    metal::float2 origin_rel;
    metal::float2 size;
    metal::float2 uv_min;
    metal::float2 uv_max;
    float rotation_rad;
    float corner_radius;
    uint flags_bits;
    uint texture_id_bits;
    metal::float4 tint;
};
typedef ImageQuadInstance type_6[1];
struct ImageVsOut {
    metal::float4 pos;
    metal::float2 local_px;
    metal::float2 half_size_px;
    metal::float2 uv;
    char _pad4[8];
    metal::float4 tint;
    float radius_px;
    float stroke_px;
    uint flags;
    char _pad8[4];
    metal::float3 border_rgb;
};
struct type_9 {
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
    bool local_2 = {};
    bool local_3 = {};
    if (!((surface_mode_2 <= 1.5))) {
        local_2 = surface_mode_2 > 2.5;
    } else {
        local_2 = true;
    }
    bool _e10 = local_2;
    if (!(_e10)) {
        local_3 = premult.w <= 0.0001;
    } else {
        local_3 = true;
    }
    bool _e18 = local_3;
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
    bool local_4 = {};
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
        local_4 = q.y <= 0.0;
    } else {
        local_4 = true;
    }
    bool _e49 = local_4;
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

static metal::float4 over_premult(
    metal::float4 dst,
    metal::float3 src_col,
    float src_a
) {
    float inv = 1.0 - src_a;
    return metal::float4((src_col * src_a) + (dst.xyz * inv), src_a + (dst.w * inv));
}

static metal::float3 tonemap_edr(
    metal::float3 rgb_5,
    float src_headroom,
    float dst_headroom
) {
    float dst_h = metal::max(dst_headroom, 1.0);
    float src_h = metal::max(src_headroom, 1.0);
    if (src_h <= (dst_h + 0.005)) {
        return rgb_5;
    }
    metal::float3 _e10 = linear_srgb_to_linear_p3_(rgb_5);
    float peak = metal::max(_e10.x, metal::max(_e10.y, _e10.z));
    float knee = metal::mix(0.55, 1.0, metal::clamp(dst_h - 1.0, 0.0, 1.0));
    if (peak <= knee) {
        return rgb_5;
    }
    float a_3 = metal::max(dst_h - knee, 0.001);
    float b_5 = metal::max(src_h - knee, a_3 + 0.001);
    float u_1 = metal::min(peak - knee, b_5);
    float mapped = knee + ((a_3 * u_1) / (a_3 + (u_1 * (1.0 - (a_3 / b_5)))));
    return rgb_5 * (mapped / peak);
}

static metal::float4 eval_fallback_card(
    uint state,
    metal::float2 local_px,
    metal::float2 half_px,
    float fill_cov,
    float border_cov,
    bool dark,
    float alpha,
    float is_linear
) {
    metal::float3 fill_col = {};
    metal::float3 border_col = {};
    float cue_cov = 0.0;
    metal::float3 cue_col = {};
    metal::float4 out_2 = {};
    metal::float3 _e13 = oklch_to_surface(dark ? 0.25 : 0.92, 0.0, 0.0, is_linear);
    fill_col = _e13;
    metal::float3 _e20 = oklch_to_surface(dark ? 0.36 : 0.8, 0.0, 0.0, is_linear);
    border_col = _e20;
    metal::float3 _e24 = border_col;
    cue_col = _e24;
    if (state == 2u) {
        metal::float3 _e33 = oklch_to_surface(dark ? 0.26 : 0.93, 0.03, 75.0, is_linear);
        fill_col = _e33;
        metal::float3 _e39 = oklch_to_surface(dark ? 0.62 : 0.68, 0.14, 70.0, is_linear);
        border_col = _e39;
        metal::float3 _e40 = border_col;
        cue_col = _e40;
        float stripe = metal::abs((local_px.x + local_px.y) - (metal::rint((local_px.x + local_px.y) / 14.0) * 14.0));
        cue_cov = ((1.0 - metal::smoothstep(0.6, 1.6, stripe)) * 0.22) * fill_cov;
    } else {
        if (state == 3u) {
            metal::float3 _e69 = oklch_to_surface(dark ? 0.26 : 0.93, 0.035, 25.0, is_linear);
            fill_col = _e69;
            metal::float3 _e75 = oklch_to_surface(dark ? 0.62 : 0.6, 0.19, 25.0, is_linear);
            border_col = _e75;
            metal::float3 _e76 = border_col;
            cue_col = _e76;
            float arm = metal::min(half_px.x, half_px.y) * 0.28;
            float in_box = metal::step(metal::max(metal::abs(local_px.x), metal::abs(local_px.y)), arm);
            float d_diag = metal::min(metal::abs(local_px.x - local_px.y), metal::abs(local_px.x + local_px.y));
            cue_cov = (((1.0 - metal::smoothstep(1.0, 2.2, d_diag)) * in_box) * 0.65) * fill_cov;
        }
    }
    metal::float3 _e106 = fill_col;
    out_2 = metal::float4(_e106 * (fill_cov * alpha), fill_cov * alpha);
    metal::float4 _e112 = out_2;
    metal::float3 _e113 = cue_col;
    float _e114 = cue_cov;
    metal::float4 _e116 = over_premult(_e112, _e113, _e114 * alpha);
    out_2 = _e116;
    metal::float4 _e117 = out_2;
    metal::float3 _e118 = border_col;
    metal::float4 _e122 = over_premult(_e117, _e118, (border_cov * 0.85) * alpha);
    return _e122;
}

static metal::float4 apply_locked_badge(
    metal::float4 dst_1,
    metal::float2 local_px_1,
    metal::float2 half_px_1,
    bool dark_1,
    float alpha_1,
    float is_linear_1
) {
    if (metal::min(half_px_1.x, half_px_1.y) <= 12.0) {
        return dst_1;
    }
    metal::float2 badge_center = metal::float2(half_px_1.x - 10.0, -(half_px_1.y) + 10.0);
    float dist_1 = metal::length(local_px_1 - badge_center);
    float badge_cov = 1.0 - metal::smoothstep(3.2, 4.4, dist_1);
    metal::float3 _e31 = oklch_to_surface(dark_1 ? 0.72 : 0.55, 0.14, 240.0, is_linear_1);
    metal::float4 _e35 = over_premult(dst_1, _e31, (badge_cov * 0.85) * alpha_1);
    return _e35;
}

struct image_vsInput {
};
struct image_vsOutput {
    metal::float4 pos [[position]];
    metal::float2 local_px [[user(loc0), center_perspective]];
    metal::float2 half_size_px [[user(loc1), flat]];
    metal::float2 uv [[user(loc2), center_perspective]];
    metal::float4 tint [[user(loc3), flat]];
    float radius_px [[user(loc4), flat]];
    float stroke_px [[user(loc5), flat]];
    uint flags [[user(loc6), flat]];
    metal::float3 border_rgb [[user(loc7), flat]];
};
vertex image_vsOutput image_vs(
  uint vid [[vertex_id]]
, uint iid [[instance_id]]
, constant CameraUniforms& cam [[buffer(0)]]
, device type_6 const& quads [[buffer(1)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(30)]]
) {
    type_9 quad_ = type_9 {{metal::float2(0.0, 0.0), metal::float2(1.0, 0.0), metal::float2(0.0, 1.0), metal::float2(1.0, 0.0), metal::float2(1.0, 1.0), metal::float2(0.0, 1.0)}};
    ImageVsOut out = {};
    ImageQuadInstance inst = quads[iid];
    float _e29 = cam.zoom;
    metal::float2 size_px = inst.size * _e29;
    metal::float2 half_px_2 = size_px * 0.5;
    metal::float2 corner = quad_.inner[vid];
    metal::float2 local_5 = (corner - metal::float2(0.5)) * (size_px + metal::float2(4.0 * 2.0));
    float c_4 = metal::cos(inst.rotation_rad);
    float s_2 = metal::sin(inst.rotation_rad);
    metal::float2 rotated = metal::float2((local_5.x * c_4) - (local_5.y * s_2), (local_5.x * s_2) + (local_5.y * c_4));
    metal::float2 _e61 = cam.anchor_offset_rel;
    float _e69 = cam.zoom;
    metal::float2 center_px = ((inst.origin_rel + _e61) + (inst.size * 0.5)) * _e69;
    metal::float2 screen = center_px + rotated;
    float _e76 = cam.viewport.x;
    float _e86 = cam.viewport.y;
    metal::float2 ndc = metal::float2(((screen.x / _e76) * 2.0) - 1.0, 1.0 - ((screen.y / _e86) * 2.0));
    metal::float2 uv_frac = (local_5 / metal::max(size_px, metal::float2(0.0001))) + metal::float2(0.5);
    out.pos = metal::float4(ndc, 0.0, 1.0);
    out.local_px = local_5;
    out.half_size_px = half_px_2;
    out.uv = metal::mix(inst.uv_min, inst.uv_max, uv_frac);
    float _e116 = cam.is_linear;
    metal::float3 _e117 = encode_surface_rgb(inst.tint.xyz, _e116);
    out.tint = metal::float4(_e117, inst.tint.w);
    float _e125 = cam.zoom;
    out.radius_px = metal::min(inst.corner_radius * _e125, metal::min(half_px_2.x, half_px_2.y));
    float _e134 = cam.zoom;
    out.stroke_px = metal::max(1.0, metal::min(_e134, 1.5));
    out.flags = inst.flags_bits;
    float _e144 = cam.is_dark;
    float _e154 = cam.is_linear;
    metal::float3 _e155 = oklch_to_surface((_e144 > 0.5) ? 0.34 : 0.82, 0.0, 0.0, _e154);
    out.border_rgb = _e155;
    ImageVsOut _e156 = out;
    const auto _tmp = _e156;
    return image_vsOutput { _tmp.pos, _tmp.local_px, _tmp.half_size_px, _tmp.uv, _tmp.tint, _tmp.radius_px, _tmp.stroke_px, _tmp.flags, _tmp.border_rgb };
}


struct image_fsInput {
    metal::float2 local_px_2 [[user(loc0), center_perspective]];
    metal::float2 half_size_px [[user(loc1), flat]];
    metal::float2 uv [[user(loc2), center_perspective]];
    metal::float4 tint [[user(loc3), flat]];
    float radius_px [[user(loc4), flat]];
    float stroke_px [[user(loc5), flat]];
    uint flags [[user(loc6), flat]];
    metal::float3 border_rgb [[user(loc7), flat]];
};
struct image_fsOutput {
    metal::float4 member_1 [[color(0)]];
};
fragment image_fsOutput image_fs(
  image_fsInput varyings_1 [[stage_in]]
, metal::float4 pos [[position]]
, constant CameraUniforms& cam [[buffer(0)]]
, constant ImageEdrUniforms& edr [[buffer(1)]]
, metal::texture2d<float, metal::access::sample> img_tex [[texture(0)]]
, metal::sampler img_samp [[sampler(0)]]
) {
    const ImageVsOut in = { pos, varyings_1.local_px_2, varyings_1.half_size_px, varyings_1.uv, {}, varyings_1.tint, varyings_1.radius_px, varyings_1.stroke_px, varyings_1.flags, {}, varyings_1.border_rgb };
    metal::float4 out_1 = metal::float4(0.0);
    metal::float4 surf_tex = {};
    bool local = {};
    bool local_1 = {};
    metal::float4 tex = img_tex.sample(img_samp, in.uv);
    float _e8 = sd_round_box(in.local_px, in.half_size_px, in.radius_px);
    float fill_cov_1 = 1.0 - metal::smoothstep(-(1.0), 1.0, _e8);
    float border_cov_1 = fill_cov_1 * metal::smoothstep(-(in.stroke_px) - 1.0, -(in.stroke_px) + 1.0, _e8);
    uint state_1 = in.flags & 3u;
    bool has_locked = (in.flags & 4u) != 0u;
    bool has_border = (in.flags & 8u) != 0u;
    float _e37 = cam.is_dark;
    bool dark_2 = _e37 > 0.5;
    float alpha_mul = metal::clamp(in.tint.w, 0.0, 1.0);
    if (state_1 == 0u) {
        surf_tex = tex;
        float _e53 = cam.is_linear;
        if (_e53 > 2.5) {
            if (tex.w > 0.0005) {
                float _e63 = edr.source_headroom;
                float _e66 = edr.display_headroom;
                local = _e63 > (_e66 + 0.005);
            } else {
                local = false;
            }
            bool _e71 = local;
            if (_e71) {
                metal::float3 straight = tex.xyz / metal::float3(tex.w);
                float _e78 = edr.source_headroom;
                float _e81 = edr.display_headroom;
                metal::float3 _e82 = tonemap_edr(straight, _e78, _e81);
                surf_tex = metal::float4(_e82 * tex.w, tex.w);
            }
        } else {
            float _e89 = cam.is_linear;
            if (_e89 <= 2.5) {
                float _e96 = edr.tex_is_linear;
                local_1 = _e96 > 0.5;
            } else {
                local_1 = false;
            }
            bool _e100 = local_1;
            if (_e100) {
                if (tex.w > 0.0005) {
                    float _e110 = edr.source_headroom;
                    metal::float3 _e112 = tonemap_edr(tex.xyz / metal::float3(tex.w), _e110, 1.0);
                    metal::float3 _e113 = linear_to_srgb(_e112);
                    metal::float3 _e114 = linear_srgb_to_linear_p3_(_e112);
                    metal::float3 _e115 = linear_to_srgb(_e114);
                    float _e118 = cam.is_linear;
                    metal::float3 mapped_1 = (_e118 > 1.5) ? _e115 : _e113;
                    surf_tex = metal::float4(mapped_1 * tex.w, tex.w);
                }
            } else {
                float _e128 = cam.is_linear;
                metal::float4 _e129 = encode_srgb_tex_to_surface(tex, _e128);
                surf_tex = _e129;
            }
        }
        float mask = alpha_mul * fill_cov_1;
        metal::float4 _e131 = surf_tex;
        float _e138 = surf_tex.w;
        out_1 = metal::float4((_e131.xyz * in.tint.xyz) * mask, _e138 * mask);
        if (has_border) {
            metal::float4 _e141 = out_1;
            metal::float4 _e146 = over_premult(_e141, in.border_rgb, (border_cov_1 * 0.65) * alpha_mul);
            out_1 = _e146;
        }
    } else {
        float _e151 = cam.is_linear;
        metal::float4 _e152 = eval_fallback_card(state_1, in.local_px, in.half_size_px, fill_cov_1, border_cov_1, dark_2, alpha_mul, _e151);
        out_1 = _e152;
    }
    if (has_locked) {
        metal::float4 _e153 = out_1;
        float _e158 = cam.is_linear;
        metal::float4 _e159 = apply_locked_badge(_e153, in.local_px, in.half_size_px, dark_2, alpha_mul, _e158);
        out_1 = _e159;
    }
    float _e161 = out_1.w;
    if (_e161 < 0.002) {
        metal::discard_fragment();
    }
    metal::float4 _e164 = out_1;
    return image_fsOutput { _e164 };
}
