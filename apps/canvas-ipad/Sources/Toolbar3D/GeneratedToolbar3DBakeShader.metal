// GENERATED FILE — DO NOT EDIT. Run `cargo run -p canvas-shaders` to regenerate.
// Source: crates/canvas-shaders/wgsl/toolbar_3d_bake.wgsl
// language: metal2.4
#include <metal_stdlib>
#include <simd/simd.h>

using metal::uint;

struct _mslBufferSizes {
    uint size0;
    uint size1;
    uint size2;
    uint size3;
};

struct Bezier {
    metal::float4 A_r;
    metal::float4 a_bb;
    metal::float4 b_kk;
};
struct Chunk {
    metal::float4 bmin_start;
    metal::float4 bmax_count;
};
struct BakeTile {
    metal::float4 rect;
    metal::float4 info;
};
struct MeshVert {
    metal::float4 pos_z;
    metal::float4 norm_r;
    metal::float4 cross_info;
};
struct BakeParams {
    uint vert_count;
    uint _pad0_;
    uint _pad1_;
    uint _pad2_;
};
typedef Bezier type_3[1];
typedef Chunk type_4[1];
typedef BakeTile type_5[1];
typedef MeshVert type_6[1];
struct BakeVSOut {
    metal::float4 pos;
    metal::float2 uv;
    uint tileIdx;
    char _pad3[4];
};
struct type_8 {
    metal::float2 inner[6];
};

static float cbrtf(
    float x
) {
    return metal::sign(x) * metal::pow(metal::max(metal::abs(x), 0.000000000001), 0.33333334);
}

static float box_dist2_(
    metal::float3 p,
    metal::float3 bmin,
    metal::float3 bmax
) {
    metal::float3 d = metal::max(metal::max(bmin - p, metal::float3(0.0)), p - bmax);
    return metal::dot(d, d);
}

static float sd_bezier_3d(
    metal::float3 P,
    Bezier bz
) {
    metal::float3 A = bz.A_r.xyz;
    float r = bz.A_r.w;
    float bb = bz.a_bb.w;
    if (bb < 0.0001) {
        metal::float3 ba = bz.b_kk.xyz;
        float h = metal::clamp(metal::dot(P - A, ba) * bz.b_kk.w, 0.0, 1.0);
        return metal::length((P - A) - (ba * h)) - r;
    }
    metal::float3 a = bz.a_bb.xyz;
    metal::float3 b = bz.b_kk.xyz;
    float kk = bz.b_kk.w;
    metal::float3 d_1 = A - P;
    float kx = kk * metal::dot(a, b);
    float ky = (kk * ((2.0 * metal::dot(a, a)) + metal::dot(d_1, b))) * 0.33333334;
    float kz = kk * metal::dot(d_1, a);
    float p_2 = ky - (kx * kx);
    float q = (kx * (((2.0 * kx) * kx) - (3.0 * ky))) + kz;
    float h_1 = (q * q) + (((4.0 * p_2) * p_2) * p_2);
    if (h_1 >= 0.0) {
        float s = metal::sqrt(h_1);
        float _e66 = cbrtf((s - q) * 0.5);
        float _e71 = cbrtf((-(s) - q) * 0.5);
        float u = _e66 + _e71;
        float t_1 = metal::clamp(u - kx, 0.0, 1.0);
        return metal::length(d_1 + (((2.0 * a) + (b * t_1)) * t_1)) - r;
    } else {
        float z = metal::sqrt(metal::max(-(p_2), 0.000000000001));
        float v = metal::acos(metal::clamp(q / ((2.0 * p_2) * z), -1.0, 1.0)) * 0.33333334;
        float m = metal::cos(v);
        float n = metal::sin(v) * 1.7320508;
        float t1_ = metal::clamp(((m + m) * z) - kx, 0.0, 1.0);
        float t2_ = metal::clamp(((-(n) - m) * z) - kx, 0.0, 1.0);
        float d1_ = metal::length(d_1 + (((2.0 * a) + (b * t1_)) * t1_));
        float d2_ = metal::length(d_1 + (((2.0 * a) + (b * t2_)) * t2_));
        return metal::min(d1_, d2_) - r;
    }
}

static metal::float2 closest_bezier_xy(
    float px,
    float py,
    Bezier bz_1
) {
    float t = {};
    float dist = {};
    metal::float3 A_1 = bz_1.A_r.xyz;
    float bb3_ = bz_1.a_bb.w;
    if (bb3_ < 0.0001) {
        metal::float3 ba_1 = bz_1.b_kk.xyz;
        float len2_ = ((ba_1.x * ba_1.x) + (ba_1.y * ba_1.y)) + 0.000000001;
        float h_2 = metal::clamp((((px - A_1.x) * ba_1.x) + ((py - A_1.y) * ba_1.y)) / len2_, 0.0, 1.0);
        float dx = (px - A_1.x) - (ba_1.x * h_2);
        float dy = (py - A_1.y) - (ba_1.y * h_2);
        return metal::float2(metal::sqrt(((dx * dx) + (dy * dy)) + 0.000000001), A_1.z + (ba_1.z * h_2));
    }
    metal::float3 a_1 = bz_1.a_bb.xyz;
    metal::float3 b_1 = bz_1.b_kk.xyz;
    float bb2_ = (b_1.x * b_1.x) + (b_1.y * b_1.y);
    if (bb2_ < 0.0001) {
        metal::float2 cxy = (2.0 * a_1.xy) + b_1.xy;
        float len2_1 = metal::dot(cxy, cxy) + 0.000000001;
        float h_3 = metal::clamp(metal::dot(metal::float2(px - A_1.x, py - A_1.y), cxy) / len2_1, 0.0, 1.0);
        metal::float2 q_1 = metal::float2(A_1.x - px, A_1.y - py) + (((2.0 * a_1.xy) + (b_1.xy * h_3)) * h_3);
        return metal::float2(metal::length(q_1), A_1.z + (((2.0 * a_1.z) + (b_1.z * h_3)) * h_3));
    }
    float kk_1 = 1.0 / bb2_;
    metal::float2 d2_1 = metal::float2(A_1.x - px, A_1.y - py);
    float kx_1 = kk_1 * metal::dot(a_1.xy, b_1.xy);
    float ky_1 = (kk_1 * ((2.0 * metal::dot(a_1.xy, a_1.xy)) + metal::dot(d2_1, b_1.xy))) * 0.33333334;
    float kz_1 = kk_1 * metal::dot(d2_1, a_1.xy);
    float p_3 = ky_1 - (kx_1 * kx_1);
    float q_2 = (kx_1 * (((2.0 * kx_1) * kx_1) - (3.0 * ky_1))) + kz_1;
    float h_4 = (q_2 * q_2) + (((4.0 * p_3) * p_3) * p_3);
    if (h_4 >= 0.0) {
        float s_1 = metal::sqrt(h_4);
        float _e158 = cbrtf((s_1 - q_2) * 0.5);
        float _e163 = cbrtf((-(s_1) - q_2) * 0.5);
        float u_1 = _e158 + _e163;
        t = metal::clamp(u_1 - kx_1, 0.0, 1.0);
        float _e173 = t;
        float _e176 = t;
        dist = metal::length(d2_1 + (((2.0 * a_1.xy) + (b_1.xy * _e173)) * _e176));
    } else {
        float z_1 = metal::sqrt(metal::max(-(p_3), 0.000000000001));
        float v_1 = metal::acos(metal::clamp(q_2 / ((2.0 * p_3) * z_1), -1.0, 1.0)) * 0.33333334;
        float m_1 = metal::cos(v_1);
        float n_1 = metal::sin(v_1) * 1.7320508;
        float t1_1 = metal::clamp(((m_1 + m_1) * z_1) - kx_1, 0.0, 1.0);
        float t2_1 = metal::clamp(((-(n_1) - m_1) * z_1) - kx_1, 0.0, 1.0);
        float dd1_ = metal::length(d2_1 + (((2.0 * a_1.xy) + (b_1.xy * t1_1)) * t1_1));
        float dd2_ = metal::length(d2_1 + (((2.0 * a_1.xy) + (b_1.xy * t2_1)) * t2_1));
        if (dd1_ <= dd2_) {
            t = t1_1;
            dist = dd1_;
        } else {
            t = t2_1;
            dist = dd2_;
        }
    }
    float _e230 = dist;
    float _e236 = t;
    float _e239 = t;
    return metal::float2(_e230, A_1.z + (((2.0 * a_1.z) + (b_1.z * _e236)) * _e239));
}

static uint naga_f2u32(float value) {
    return static_cast<uint>(metal::clamp(value, 0.0, 4294967000.0));
}

static float map_sdf(
    metal::float3 p_1,
    uint chStart,
    uint chCount,
    device type_3 const& beziers,
    device type_4 const& chunks,
    constant _mslBufferSizes& _buffer_sizes
) {
    float best = 1000000000.0;
    uint c = {};
    uint i = {};
    uint endCh = chStart + chCount;
    c = chStart;
    bool loop_init = true;
    while(true) {
        if (!loop_init) {
            uint _e45 = c;
            c = _e45 + 1u;
        }
        loop_init = false;
        uint _e7 = c;
        if (_e7 < endCh) {
        } else {
            break;
        }
        {
            uint _e10 = c;
            Chunk ch = chunks[_e10];
            float _e13 = best;
            if (_e13 < 100000000.0) {
                float _e20 = box_dist2_(p_1, ch.bmin_start.xyz, ch.bmax_count.xyz);
                float _e21 = best;
                float _e22 = best;
                if (_e20 > (_e21 * _e22)) {
                    continue;
                }
            }
            uint s_2 = naga_f2u32(ch.bmin_start.w);
            uint cnt = naga_f2u32(ch.bmax_count.w);
            uint endBz = s_2 + cnt;
            i = s_2;
            bool loop_init_1 = true;
            while(true) {
                if (!loop_init_1) {
                    uint _e42 = i;
                    i = _e42 + 1u;
                }
                loop_init_1 = false;
                uint _e33 = i;
                if (_e33 < endBz) {
                } else {
                    break;
                }
                {
                    float _e35 = best;
                    uint _e37 = i;
                    Bezier _e39 = beziers[_e37];
                    float _e40 = sd_bezier_3d(p_1, _e39);
                    best = metal::min(_e35, _e40);
                }
            }
        }
    }
    float _e48 = best;
    return _e48;
}

static metal::float3 calc_crossing(
    metal::float3 P_1,
    float z_here,
    uint chStart_1,
    uint chCount_1,
    device type_3 const& beziers,
    device type_4 const& chunks,
    constant _mslBufferSizes& _buffer_sizes
) {
    float cast_sh = 0.0;
    float crease_sh = 0.0;
    float has_under = 0.0;
    uint c_1 = {};
    bool local = {};
    bool local_1 = {};
    bool local_2 = {};
    uint i_1 = {};
    bool local_3 = {};
    uint endCh_1 = chStart_1 + chCount_1;
    c_1 = chStart_1;
    bool loop_init_2 = true;
    while(true) {
        if (!loop_init_2) {
            uint _e143 = c_1;
            c_1 = _e143 + 1u;
        }
        loop_init_2 = false;
        uint _e13 = c_1;
        if (_e13 < endCh_1) {
        } else {
            break;
        }
        {
            uint _e16 = c_1;
            Chunk ch_1 = chunks[_e16];
            if (!((P_1.x < (ch_1.bmin_start.x - 24.0)))) {
                local = P_1.x > (ch_1.bmax_count.x + 24.0);
            } else {
                local = true;
            }
            bool _e35 = local;
            if (!(_e35)) {
                local_1 = P_1.y < (ch_1.bmin_start.y - 24.0);
            } else {
                local_1 = true;
            }
            bool _e46 = local_1;
            if (!(_e46)) {
                local_2 = P_1.y > (ch_1.bmax_count.y + 24.0);
            } else {
                local_2 = true;
            }
            bool _e57 = local_2;
            if (_e57) {
                continue;
            }
            uint s_3 = naga_f2u32(ch_1.bmin_start.w);
            uint cnt_1 = naga_f2u32(ch_1.bmax_count.w);
            uint endBz_1 = s_3 + cnt_1;
            i_1 = s_3;
            bool loop_init_3 = true;
            while(true) {
                if (!loop_init_3) {
                    uint _e140 = i_1;
                    i_1 = _e140 + 1u;
                }
                loop_init_3 = false;
                uint _e66 = i_1;
                if (_e66 < endBz_1) {
                } else {
                    break;
                }
                {
                    uint _e69 = i_1;
                    Bezier bz_2 = beziers[_e69];
                    float r_1 = bz_2.A_r.w;
                    metal::float2 _e76 = closest_bezier_xy(P_1.x, P_1.y, bz_2);
                    float d_xy = _e76.x;
                    float z_other = _e76.y;
                    float dz = z_other - z_here;
                    if (dz > 1.8) {
                        float h_gate = metal::smoothstep(1.8, 5.2, dz);
                        float dist_c = metal::max(0.0, d_xy - r_1);
                        float cr = metal::exp(-(metal::pow(dist_c / 3.2, 1.35))) * h_gate;
                        float _e95 = crease_sh;
                        crease_sh = metal::max(_e95, cr);
                        metal::float2 _e100 = closest_bezier_xy(P_1.x, P_1.y - 0.45, bz_2);
                        float h_gate_s = metal::smoothstep(1.8, 5.2, _e100.y - z_here);
                        float dist_s = metal::max(0.0, _e100.x - r_1);
                        float cs = metal::exp(-(metal::pow(dist_s / 9.2, 1.15))) * h_gate_s;
                        float _e117 = cast_sh;
                        cast_sh = metal::max(_e117, cs);
                    } else {
                        if (dz < -2.2) {
                            local_3 = d_xy < (r_1 + 1.0);
                        } else {
                            local_3 = false;
                        }
                        bool _e127 = local_3;
                        if (_e127) {
                            float u_w = metal::smoothstep(r_1 + 0.8, r_1 - 0.3, d_xy) * metal::smoothstep(2.2, 5.0, -(dz));
                            float _e138 = has_under;
                            has_under = metal::max(_e138, u_w);
                        }
                    }
                }
            }
        }
    }
    float _e146 = cast_sh;
    float _e147 = crease_sh;
    float _e148 = has_under;
    return metal::float3(_e146, _e147, _e148);
}

struct vs_toolbar_bakeInput {
};
struct vs_toolbar_bakeOutput {
    metal::float4 pos [[position]];
    metal::float2 uv [[user(loc0), center_perspective]];
    uint tileIdx [[user(loc1), flat]];
};
vertex vs_toolbar_bakeOutput vs_toolbar_bake(
  uint vid [[vertex_id]]
, uint iid [[instance_id]]
, device type_5 const& tiles [[buffer(2)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(30)]]
) {
    type_8 corners = type_8 {{metal::float2(0.0, 0.0), metal::float2(1.0, 0.0), metal::float2(0.0, 1.0), metal::float2(1.0, 0.0), metal::float2(1.0, 1.0), metal::float2(0.0, 1.0)}};
    BakeVSOut out = {};
    metal::float2 c_2 = corners.inner[vid];
    BakeTile tile = tiles[iid];
    float px_1 = tile.rect.x + (c_2.x * tile.rect.z);
    float py_1 = tile.rect.y + (c_2.y * tile.rect.w);
    out.pos = metal::float4((px_1 * 2.0) - 1.0, 1.0 - (py_1 * 2.0), 0.0, 1.0);
    out.uv = metal::mix(metal::float2(-0.14), metal::float2(1.14), c_2);
    out.tileIdx = iid;
    BakeVSOut _e61 = out;
    const auto _tmp = _e61;
    return vs_toolbar_bakeOutput { _tmp.pos, _tmp.uv, _tmp.tileIdx };
}


struct fs_toolbar_bake_shadowInput {
    metal::float2 uv [[user(loc0), center_perspective]];
    uint tileIdx [[user(loc1), flat]];
};
struct fs_toolbar_bake_shadowOutput {
    metal::float4 member_1 [[color(0)]];
};
fragment fs_toolbar_bake_shadowOutput fs_toolbar_bake_shadow(
  fs_toolbar_bake_shadowInput varyings_1 [[stage_in]]
, metal::float4 pos [[position]]
, device type_3 const& beziers [[buffer(0)]]
, device type_4 const& chunks [[buffer(1)]]
, device type_5 const& tiles [[buffer(2)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(30)]]
) {
    const BakeVSOut in = { pos, varyings_1.uv, varyings_1.tileIdx };
    BakeTile tile_1 = tiles[in.tileIdx];
    uint chStart_2 = naga_f2u32(tile_1.info.x);
    uint chCount_2 = naga_f2u32(tile_1.info.y);
    metal::float3 p_fl = metal::float3(in.uv.x * 100.0, in.uv.y * 100.0, 0.0);
    float _e21 = map_sdf(p_fl, chStart_2, chCount_2, beziers, chunks, _buffer_sizes);
    float enc = metal::clamp(metal::max(_e21, 0.0) / 32.0, 0.0, 1.0);
    return fs_toolbar_bake_shadowOutput { metal::float4(enc, 0.0, 0.0, 1.0) };
}


struct cs_toolbar_bake_vertsInput {
};
[[max_total_threads_per_threadgroup(64)]] kernel void cs_toolbar_bake_verts(
  metal::uint3 gid [[thread_position_in_grid]]
, device type_3 const& beziers [[buffer(0)]]
, device type_4 const& chunks [[buffer(1)]]
, device type_6& meshVerts [[buffer(2)]]
, constant BakeParams& bakeParams [[buffer(3)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(30)]]
) {
    uint idx = gid.x;
    uint _e4 = bakeParams.vert_count;
    if (idx >= _e4) {
        return;
    }
    MeshVert v_2 = meshVerts[idx];
    uint chStart_3 = naga_f2u32(v_2.cross_info.x);
    uint chCount_3 = naga_f2u32(v_2.cross_info.y);
    float z_here_1 = v_2.cross_info.z;
    metal::float3 _e19 = calc_crossing(v_2.pos_z.xyz, z_here_1, chStart_3, chCount_3, beziers, chunks, _buffer_sizes);
    meshVerts[idx].cross_info = metal::float4(_e19.x, _e19.y, _e19.z, 0.0);
    return;
}
