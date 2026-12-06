// GENERATED FILE — DO NOT EDIT. Run `cargo run -p canvas-shaders` to regenerate.
// Source: crates/canvas-shaders/wgsl/ink_atlas.wgsl
// language: metal2.4
#include <metal_stdlib>
#include <simd/simd.h>

using metal::uint;

struct _mslBufferSizes {
    uint size1;
    uint size2;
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
struct InkSegment {
    metal::float2 p0_;
    metal::float2 p1_;
    metal::float4 color;
    metal::float4 radii;
};
struct AtlasTile {
    metal::float2 min_px;
    metal::float2 inv_span_px;
    metal::float2 atlas_origin;
    metal::float2 atlas_scale;
};
typedef InkSegment type_5[1];
typedef AtlasTile type_6[1];
struct InkAtlasVsOut {
    metal::float4 pos;
    metal::float2 screen_px;
    metal::float2 a_px;
    metal::float2 ctrl_px;
    metal::float2 b_px;
    metal::float4 radii_aa;
    metal::float4 color;
};
struct type_8 {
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
    float a_2 = metal::abs(v_2);
    float e = (a_2 <= 0.0031308) ? (a_2 * 12.92) : ((1.055 * metal::pow(a_2, 0.41666666)) - 0.055);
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
    float a_3 = metal::abs(v_3);
    float l_2 = (a_3 <= 0.04045) ? (a_3 / 12.92) : metal::pow((a_3 + 0.055) / 1.055, 2.4);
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
    float a_4 = c * metal::cos(h);
    float b_2 = c * metal::sin(h);
    float l_3 = (l + (0.39633778 * a_4)) + (0.21580376 * b_2);
    float m = (l - (0.10556135 * a_4)) - (0.06385417 * b_2);
    float s = (l - (0.08948418 * a_4)) - (1.2914855 * b_2);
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

static float cbrt_signed(
    float v_4
) {
    return (metal::abs(v_4) < 0.000000000001) ? 0.0 : (metal::sign(v_4) * metal::pow(metal::abs(v_4), 0.33333334));
}

static metal::float2 sd_quad_bezier(
    metal::float2 pos,
    metal::float2 a,
    metal::float2 b,
    metal::float2 c_2
) {
    float best_d = {};
    float best_t = {};
    metal::float2 aa = b - a;
    metal::float2 bb = (a - (2.0 * b)) + c_2;
    float bb_dot = metal::dot(bb, bb);
    if (bb_dot < 0.0016) {
        metal::float2 pa = pos - a;
        metal::float2 ca = c_2 - a;
        float t_1 = metal::clamp(metal::dot(pa, ca) / metal::max(metal::dot(ca, ca), 0.0001), 0.0, 1.0);
        return metal::float2(metal::length(pa - (ca * t_1)), t_1);
    }
    metal::float2 cc = aa * 2.0;
    metal::float2 dd = a - pos;
    float kk = 1.0 / bb_dot;
    float kx = kk * metal::dot(aa, bb);
    float ky = (kk * ((2.0 * metal::dot(aa, aa)) + metal::dot(dd, bb))) / 3.0;
    float kz = kk * metal::dot(dd, aa);
    float p = ky - (kx * kx);
    float p3_ = (p * p) * p;
    float q = (kx * (((2.0 * kx) * kx) - (3.0 * ky))) + kz;
    float h_1 = (q * q) + (4.0 * p3_);
    if (h_1 >= 0.0) {
        float sh = metal::sqrt(h_1);
        metal::float2 x = (metal::float2(sh, -(sh)) - metal::float2(q)) * 0.5;
        float _e69 = cbrt_signed(x.x);
        float _e71 = cbrt_signed(x.y);
        float t_2 = metal::clamp((_e69 + _e71) - kx, 0.0, 1.0);
        metal::float2 q_pt = dd + ((cc + (bb * t_2)) * t_2);
        return metal::float2(metal::length(q_pt), t_2);
    }
    float z = metal::sqrt(metal::max(-(p), 0.000000000001));
    float v_5 = metal::acos(metal::clamp(q / metal::min((p * z) * 2.0, -0.000000000001), -1.0, 1.0)) / 3.0;
    float m_1 = metal::cos(v_5);
    float n = metal::sin(v_5) * 1.7320508;
    metal::float3 roots = metal::clamp((metal::float3(m_1 + m_1, -(n) - m_1, n - m_1) * z) - metal::float3(kx), metal::float3(0.0), metal::float3(1.0));
    metal::float2 q0_ = dd + ((cc + (bb * roots.x)) * roots.x);
    float d0_ = metal::dot(q0_, q0_);
    metal::float2 q1_ = dd + ((cc + (bb * roots.y)) * roots.y);
    float d1_ = metal::dot(q1_, q1_);
    metal::float2 q2_ = dd + ((cc + (bb * roots.z)) * roots.z);
    float d2_ = metal::dot(q2_, q2_);
    best_d = d0_;
    best_t = roots.x;
    float _e140 = best_d;
    if (d1_ < _e140) {
        best_d = d1_;
        best_t = roots.y;
    }
    float _e143 = best_d;
    if (d2_ < _e143) {
        best_d = d2_;
        best_t = roots.z;
    }
    float _e146 = best_d;
    float _e150 = best_t;
    return metal::float2(metal::sqrt(metal::max(_e146, 0.0)), _e150);
}

static bool ink_join_clipped(
    metal::float2 pos_1,
    metal::float2 a_1,
    metal::float2 ctrl,
    metal::float2 b_1,
    float t,
    float clip_flags
) {
    bool local_2 = {};
    bool local_3 = {};
    bool local_4 = {};
    if (clip_flags < 0.5) {
        return false;
    }
    if (!((clip_flags < 1.5))) {
        local_2 = clip_flags >= 2.5;
    } else {
        local_2 = true;
    }
    bool clip_start = local_2;
    bool clip_end = clip_flags >= 1.5;
    if (clip_start) {
        local_3 = t <= 0.0001;
    } else {
        local_3 = false;
    }
    bool _e25 = local_3;
    if (_e25) {
        metal::float2 ts = ctrl - a_1;
        metal::float2 t_start = (metal::dot(ts, ts) > 0.000001) ? ts : (b_1 - a_1);
        if (metal::dot(pos_1 - a_1, t_start) <= 0.0) {
            return true;
        }
    }
    if (clip_end) {
        local_4 = t >= 0.9999;
    } else {
        local_4 = false;
    }
    bool _e42 = local_4;
    if (_e42) {
        metal::float2 te = b_1 - ctrl;
        metal::float2 t_end = (metal::dot(te, te) > 0.000001) ? te : (b_1 - a_1);
        if (metal::dot(pos_1 - b_1, t_end) > 0.0) {
            return true;
        }
    }
    return false;
}
static uint naga_div(uint lhs, uint rhs) {
    return lhs / metal::select(rhs, 1u, rhs == 0u);
}

static uint naga_mod(uint lhs, uint rhs) {
    return lhs % metal::select(rhs, 1u, rhs == 0u);
}


struct ink_atlas_vsInput {
};
struct ink_atlas_vsOutput {
    metal::float4 pos [[position]];
    metal::float2 screen_px [[user(loc0), center_perspective]];
    metal::float2 a_px [[user(loc1), flat]];
    metal::float2 ctrl_px [[user(loc2), flat]];
    metal::float2 b_px [[user(loc3), flat]];
    metal::float4 radii_aa [[user(loc4), flat]];
    metal::float4 color [[user(loc5), flat]];
};
vertex ink_atlas_vsOutput ink_atlas_vs(
  uint vid [[vertex_id]]
, uint iid [[instance_id]]
, constant CameraUniforms& cam [[buffer(0)]]
, device type_5 const& segs [[buffer(1)]]
, device type_6 const& tiles [[buffer(2)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(30)]]
) {
    type_8 quad_ = type_8 {{metal::float2(0.0, 0.0), metal::float2(1.0, 0.0), metal::float2(0.0, 1.0), metal::float2(1.0, 0.0), metal::float2(1.0, 1.0), metal::float2(0.0, 1.0)}};
    InkAtlasVsOut out = {};
    AtlasTile tile = tiles[naga_div(vid, 6u)];
    InkSegment seg = segs[iid];
    metal::float2 _e33 = cam.anchor_offset_rel;
    float _e37 = cam.zoom;
    metal::float2 a_5 = (seg.p0_ + _e33) * _e37;
    metal::float2 _e42 = cam.anchor_offset_rel;
    float _e46 = cam.zoom;
    metal::float2 b_3 = (seg.p1_ + _e42) * _e46;
    float _e55 = cam.zoom;
    metal::float2 ctrl_1 = ((a_5 + b_3) * 0.5) + (seg.radii.zw * _e55);
    float _e63 = cam.zoom;
    float r0_ = metal::max(metal::abs(seg.radii.x) * _e63, 0.6);
    float _e72 = cam.zoom;
    float r1_ = metal::max(metal::abs(seg.radii.y) * _e72, 0.6);
    float clip_flags_1 = ((seg.radii.x < 0.0) ? 1.0 : 0.0) + ((seg.radii.y < 0.0) ? 2.0 : 0.0);
    float _e93 = cam.dpr;
    float aa_1 = 0.65 / metal::max(_e93, 1.0);
    float pad = (metal::max(r0_, r1_) + aa_1) + 2.0;
    metal::float2 chord = b_3 - a_5;
    float chord_len = metal::length(chord);
    metal::float2 dir = (chord_len > 0.0001) ? (chord / metal::float2(metal::max(chord_len, 0.0001))) : metal::float2(1.0, 0.0);
    metal::float2 nrm = metal::float2(-(dir.y), dir.x);
    metal::float2 dc = ctrl_1 - a_5;
    float c_u = metal::dot(dc, dir);
    float c_v = metal::dot(dc, nrm);
    float min_u = metal::min(0.0, metal::min(chord_len, c_u)) - pad;
    float max_u = metal::max(0.0, metal::max(chord_len, c_u)) + pad;
    float min_v = metal::min(0.0, c_v) - pad;
    float max_v = metal::max(0.0, c_v) + pad;
    metal::float2 q_1 = quad_.inner[naga_mod(vid, 6u)];
    metal::float2 screen = (a_5 + (dir * metal::mix(min_u, max_u, q_1.x))) + (nrm * metal::mix(min_v, max_v, q_1.y));
    metal::float2 uv_tile = (screen - tile.min_px) * tile.inv_span_px;
    metal::float2 uv_atlas = tile.atlas_origin + (uv_tile * tile.atlas_scale);
    metal::float2 ndc = metal::float2((uv_atlas.x * 2.0) - 1.0, 1.0 - (uv_atlas.y * 2.0));
    out.pos = metal::float4(ndc, 0.0, 1.0);
    out.screen_px = screen;
    out.a_px = a_5;
    out.ctrl_px = ctrl_1;
    out.b_px = b_3;
    out.radii_aa = metal::float4(r0_, r1_, aa_1, clip_flags_1);
    float _e182 = cam.is_linear;
    metal::float3 _e183 = encode_surface_rgb(seg.color.xyz, _e182);
    out.color = metal::float4(_e183, seg.color.w);
    InkAtlasVsOut _e187 = out;
    const auto _tmp = _e187;
    return ink_atlas_vsOutput { _tmp.pos, _tmp.screen_px, _tmp.a_px, _tmp.ctrl_px, _tmp.b_px, _tmp.radii_aa, _tmp.color };
}


struct ink_atlas_fsInput {
    metal::float2 screen_px [[user(loc0), center_perspective]];
    metal::float2 a_px [[user(loc1), flat]];
    metal::float2 ctrl_px [[user(loc2), flat]];
    metal::float2 b_px [[user(loc3), flat]];
    metal::float4 radii_aa [[user(loc4), flat]];
    metal::float4 color [[user(loc5), flat]];
};
struct ink_atlas_fsOutput {
    metal::float4 member_1 [[color(0)]];
};
fragment ink_atlas_fsOutput ink_atlas_fs(
  ink_atlas_fsInput varyings_1 [[stage_in]]
, metal::float4 pos_2 [[position]]
) {
    const InkAtlasVsOut in = { pos_2, varyings_1.screen_px, varyings_1.a_px, varyings_1.ctrl_px, varyings_1.b_px, varyings_1.radii_aa, varyings_1.color };
    metal::float2 _e5 = sd_quad_bezier(in.screen_px, in.a_px, in.ctrl_px, in.b_px);
    bool _e13 = ink_join_clipped(in.screen_px, in.a_px, in.ctrl_px, in.b_px, _e5.y, in.radii_aa.w);
    if (_e13) {
        metal::discard_fragment();
    }
    float radius = metal::mix(in.radii_aa.x, in.radii_aa.y, _e5.y);
    float aa_2 = in.radii_aa.z;
    float alpha = (1.0 - metal::smoothstep(radius - aa_2, radius + aa_2, _e5.x)) * in.color.w;
    if (alpha < 0.002) {
        metal::discard_fragment();
    }
    return ink_atlas_fsOutput { metal::float4(in.color.xyz, alpha) };
}
