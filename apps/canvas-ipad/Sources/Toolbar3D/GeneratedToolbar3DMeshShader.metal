// GENERATED FILE — DO NOT EDIT. Run `cargo run -p canvas-shaders` to regenerate.
// Source: crates/canvas-shaders/wgsl/toolbar_3d_mesh.wgsl
// language: metal2.4
#include <metal_stdlib>
#include <simd/simd.h>

using metal::uint;

struct _mslBufferSizes {
    uint size0;
    uint size4;
};

struct MeshVert {
    metal::float4 pos_z;
    metal::float4 norm_r;
    metal::float4 cross_info;
};
struct IconInst {
    metal::float4 rect;
    metal::float4 rot_lift_press;
    metal::float4 info;
    metal::float4 light;
    metal::float4 shadow_light;
    metal::float4 mat_fx;
};
struct Globals {
    metal::float4 flags;
    metal::float4 shadow;
};
typedef IconInst type_2[1];
typedef MeshVert type_5[1];
struct QuadVSOut {
    metal::float4 pos;
    metal::float2 uv;
    uint instIdx;
    char _pad3[4];
};
struct MeshVSOut {
    metal::float4 pos;
    metal::float3 norm;
    metal::float3 viewDir;
    metal::float4 z_cross;
    uint instIdx;
    float tubeR;
    char _pad6[8];
    metal::float3 lightDir;
    metal::float3 fillDir;
    metal::float2 lightXy;
    char _pad9[8];
};
struct type_10 {
    metal::float2 inner[6];
};

static metal::float3 rot_xy(
    metal::float3 v,
    float rx,
    float ry
) {
    float cy = metal::cos(ry);
    float sy = metal::sin(ry);
    float vx = (v.x * cy) + (v.z * sy);
    float vz = (-(v.x) * sy) + (v.z * cy);
    float cx = metal::cos(rx);
    float sx = metal::sin(rx);
    return metal::float3(vx, (v.y * cx) - (vz * sx), (v.y * sx) + (vz * cx));
}

static metal::float3 inv_rot_xy(
    metal::float3 v_1,
    float rx_1,
    float ry_1
) {
    float cx_1 = metal::cos(rx_1);
    float sx_1 = metal::sin(rx_1);
    float vy = (v_1.y * cx_1) + (v_1.z * sx_1);
    float vz_1 = (-(v_1.y) * sx_1) + (v_1.z * cx_1);
    float cy_1 = metal::cos(ry_1);
    float sy_1 = metal::sin(ry_1);
    return metal::float3((v_1.x * cy_1) - (vz_1 * sy_1), vy, (v_1.x * sy_1) + (vz_1 * cy_1));
}

static metal::float3 tile_uv(
    metal::float2 uv_icon,
    metal::float2 tile
) {
    bool local = {};
    bool local_1 = {};
    bool local_2 = {};
    metal::float2 t = (uv_icon + metal::float2(0.14)) / metal::float2(1.28);
    if (t.x >= 0.0) {
        local = t.x <= 1.0;
    } else {
        local = false;
    }
    bool _e17 = local;
    if (_e17) {
        local_1 = t.y >= 0.0;
    } else {
        local_1 = false;
    }
    bool _e24 = local_1;
    if (_e24) {
        local_2 = t.y <= 1.0;
    } else {
        local_2 = false;
    }
    bool _e31 = local_2;
    float inside = _e31 ? 1.0 : 0.0;
    metal::float2 tc = metal::clamp(t, metal::float2(0.003), metal::float2(0.997));
    metal::float2 auv = (tile + tc) / metal::float2(4.0);
    return metal::float3(auv.x, auv.y, inside);
}

struct vs_toolbar_shadowInput {
};
struct vs_toolbar_shadowOutput {
    metal::float4 pos [[position]];
    metal::float2 uv [[user(loc0), center_perspective]];
    uint instIdx [[user(loc1), flat]];
};
vertex vs_toolbar_shadowOutput vs_toolbar_shadow(
  uint vid [[vertex_id]]
, uint iid [[instance_id]]
, device type_2 const& instances [[buffer(0)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(30)]]
) {
    type_10 corners = type_10 {{metal::float2(0.0, 0.0), metal::float2(1.0, 0.0), metal::float2(0.0, 1.0), metal::float2(1.0, 0.0), metal::float2(1.0, 1.0), metal::float2(0.0, 1.0)}};
    QuadVSOut out = {};
    metal::float2 c = corners.inner[vid];
    IconInst inst = instances[iid];
    float px = inst.rect.x + (c.x * inst.rect.z);
    float py = inst.rect.y + (c.y * inst.rect.w);
    out.pos = metal::float4((px * 2.0) - 1.0, 1.0 - (py * 2.0), 0.999, 1.0);
    out.uv = metal::mix(metal::float2(-0.14), metal::float2(1.14), c);
    out.instIdx = iid;
    QuadVSOut _e61 = out;
    const auto _tmp = _e61;
    return vs_toolbar_shadowOutput { _tmp.pos, _tmp.uv, _tmp.instIdx };
}

static uint naga_f2u32(float value) {
    return static_cast<uint>(metal::clamp(value, 0.0, 4294967000.0));
}

static uint naga_mod(uint lhs, uint rhs) {
    return lhs % metal::select(rhs, 1u, rhs == 0u);
}

static uint naga_div(uint lhs, uint rhs) {
    return lhs / metal::select(rhs, 1u, rhs == 0u);
}


struct fs_toolbar_shadowInput {
    metal::float2 uv [[user(loc0), center_perspective]];
    uint instIdx [[user(loc1), flat]];
};
struct fs_toolbar_shadowOutput {
    metal::float4 member_1 [[color(0)]];
};
fragment fs_toolbar_shadowOutput fs_toolbar_shadow(
  fs_toolbar_shadowInput varyings_1 [[stage_in]]
, metal::float4 pos [[position]]
, device type_2 const& instances [[buffer(0)]]
, constant Globals& globals [[buffer(1)]]
, metal::texture2d<float, metal::access::sample> shadowAtlas [[texture(0)]]
, metal::sampler shadowSamp [[sampler(0)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(30)]]
) {
    const QuadVSOut in = { pos, varyings_1.uv, varyings_1.instIdx };
    IconInst inst_1 = instances[in.instIdx];
    float rotX = inst_1.rot_lift_press.x;
    float rotY = inst_1.rot_lift_press.y;
    float lift = inst_1.rot_lift_press.z;
    float press = inst_1.rot_lift_press.w;
    uint iconIdx = naga_f2u32(inst_1.shadow_light.w + 0.5);
    metal::float2 tile_1 = metal::float2(static_cast<float>(naga_mod(iconIdx, 4u)), static_cast<float>(naga_div(iconIdx, 4u)));
    float _e28 = globals.flags.x;
    bool isLightTheme = _e28 > 0.5;
    float sh_op = globals.shadow.x;
    float sh_soft = globals.shadow.y;
    float scale = (1.0 + (lift * 0.065)) - (press * 0.045);
    metal::float2 p2_1 = ((in.uv * 100.0) - metal::float2(50.0)) / metal::float2(scale);
    metal::float3 Ls_world = metal::normalize(inst_1.shadow_light.xyz);
    metal::float3 _e61 = rot_xy(Ls_world, rotX * 0.25, rotY * 0.25);
    metal::float3 Ls = metal::normalize(_e61);
    float fl_h = (9.5 + (lift * 3.8)) - (press * 2.8);
    metal::float3 _e78 = rot_xy(metal::float3(p2_1.x, p2_1.y, -(fl_h)), rotX * 0.2, rotY * 0.2);
    metal::float3 fl_p = _e78 + metal::float3(50.0, 50.0, 0.0);
    float t_fl = fl_h / metal::max(Ls.z, 0.25);
    metal::float2 uv_sh = (fl_p.xy + (Ls.xy * t_fl)) * 0.01;
    metal::float3 _e94 = tile_uv(uv_sh, tile_1);
    metal::float4 _e98 = shadowAtlas.sample(shadowSamp, _e94.xy);
    float s_val = _e98.x;
    if (sh_op <= 0.001) {
        return fs_toolbar_shadowOutput { metal::float4(0.0) };
    }
    float d_fl = (_e94.z > 0.5) ? (s_val * 32.0) : 32.0;
    float sh_spread = metal::max(0.8, (sh_soft + (lift * (sh_soft * 0.42))) - (press * (sh_soft * 0.22)));
    float fl_sh = metal::exp(-(metal::pow(metal::max(0.0, d_fl) / sh_spread, 1.45)));
    float obsMix = metal::mix(isLightTheme ? 1.0 : 0.0, isLightTheme ? 0.0 : 1.0, inst_1.mat_fx.x);
    float sh_base = metal::mix((0.46 - (lift * 0.06)) + (press * 0.08), (0.22 - (lift * 0.03)) + (press * 0.06), obsMix);
    float sh_a = metal::clamp((fl_sh * sh_base) * sh_op, 0.0, 1.0);
    return fs_toolbar_shadowOutput { metal::float4(0.0, 0.0, 0.0, sh_a) };
}


struct vs_toolbar_meshInput {
};
struct vs_toolbar_meshOutput {
    metal::float4 pos [[position]];
    metal::float3 norm [[user(loc0), centroid_perspective]];
    metal::float3 viewDir [[user(loc1), centroid_perspective]];
    metal::float4 z_cross [[user(loc2), centroid_perspective]];
    uint instIdx [[user(loc3), flat]];
    float tubeR [[user(loc4), centroid_perspective]];
    metal::float3 lightDir [[user(loc5), flat]];
    metal::float3 fillDir [[user(loc6), flat]];
    metal::float2 lightXy [[user(loc7), flat]];
};
vertex vs_toolbar_meshOutput vs_toolbar_mesh(
  uint vid_1 [[vertex_id]]
, uint iid_1 [[instance_id]]
, device type_2 const& instances [[buffer(1)]]
, device type_5 const& meshVerts [[buffer(0)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(30)]]
) {
    metal::float2 p2_ = {};
    metal::float3 V_loc = {};
    MeshVSOut out_1 = {};
    MeshVert v_2 = meshVerts[vid_1];
    IconInst inst_2 = instances[iid_1];
    float rotX_1 = inst_2.rot_lift_press.x;
    float rotY_1 = inst_2.rot_lift_press.y;
    float lift_1 = inst_2.rot_lift_press.z;
    float press_1 = inst_2.rot_lift_press.w;
    float persp = inst_2.light.w;
    float pxWorld = inst_2.info.w;
    float scale_1 = (1.0 + (lift_1 * 0.065)) - (press_1 * 0.045);
    metal::float3 P_loc = (v_2.pos_z.xyz - metal::float3(50.0, 50.0, 0.0)) + (v_2.norm_r.xyz * ((v_2.norm_r.w * 0.009) + (pxWorld * 0.45)));
    metal::float3 _e45 = inv_rot_xy(P_loc, rotX_1, rotY_1);
    if (persp > 0.001) {
        float camDist = 52.0 / persp;
        p2_ = _e45.xy * (camDist / metal::max(camDist - _e45.z, 1.0));
        metal::float3 _e62 = rot_xy(metal::float3(0.0, 0.0, camDist), rotX_1, rotY_1);
        V_loc = metal::normalize(_e62 - P_loc);
    } else {
        p2_ = _e45.xy;
        metal::float3 _e70 = rot_xy(metal::float3(0.0, 0.0, 1.0), rotX_1, rotY_1);
        V_loc = metal::normalize(_e70);
    }
    metal::float2 _e72 = p2_;
    metal::float2 uv = ((_e72 * scale_1) + metal::float2(50.0)) * 0.01;
    metal::float2 c_1 = (uv + metal::float2(0.14)) / metal::float2(1.28);
    float px_1 = inst_2.rect.x + (c_1.x * inst_2.rect.z);
    float py_1 = inst_2.rect.y + (c_1.y * inst_2.rect.w);
    float ndc_z = metal::clamp(0.5 - (_e45.z * 0.005), 0.001, 0.999);
    metal::float3 _e110 = rot_xy(metal::normalize(inst_2.light.xyz), rotX_1, rotY_1);
    metal::float3 L = metal::normalize(_e110);
    out_1.pos = metal::float4((px_1 * 2.0) - 1.0, 1.0 - (py_1 * 2.0), ndc_z, 1.0);
    out_1.norm = v_2.norm_r.xyz;
    metal::float3 _e128 = V_loc;
    out_1.viewDir = _e128;
    out_1.z_cross = metal::float4(v_2.pos_z.w, v_2.cross_info.x, v_2.cross_info.y, v_2.cross_info.z);
    out_1.instIdx = iid_1;
    out_1.tubeR = v_2.norm_r.w;
    out_1.lightDir = L;
    out_1.fillDir = metal::normalize(metal::float3(-(L.x), -(L.y), 0.38));
    out_1.lightXy = metal::normalize(L.xy);
    MeshVSOut _e155 = out_1;
    const auto _tmp_1 = _e155;
    return vs_toolbar_meshOutput { _tmp_1.pos, _tmp_1.norm, _tmp_1.viewDir, _tmp_1.z_cross, _tmp_1.instIdx, _tmp_1.tubeR, _tmp_1.lightDir, _tmp_1.fillDir, _tmp_1.lightXy };
}


struct fs_toolbar_meshInput {
    metal::float3 norm [[user(loc0), centroid_perspective]];
    metal::float3 viewDir [[user(loc1), centroid_perspective]];
    metal::float4 z_cross [[user(loc2), centroid_perspective]];
    uint instIdx [[user(loc3), flat]];
    float tubeR [[user(loc4), centroid_perspective]];
    metal::float3 lightDir [[user(loc5), flat]];
    metal::float3 fillDir [[user(loc6), flat]];
    metal::float2 lightXy [[user(loc7), flat]];
};
struct fs_toolbar_meshOutput {
    metal::float4 member_3 [[color(0)]];
};
fragment fs_toolbar_meshOutput fs_toolbar_mesh(
  fs_toolbar_meshInput varyings_3 [[stage_in]]
, metal::float4 pos_1 [[position]]
, device type_2 const& instances [[buffer(0)]]
, constant Globals& globals [[buffer(1)]]
, constant _mslBufferSizes& _buffer_sizes [[buffer(30)]]
) {
    const MeshVSOut in_1 = { pos_1, varyings_3.norm, varyings_3.viewDir, varyings_3.z_cross, varyings_3.instIdx, varyings_3.tubeR, {}, varyings_3.lightDir, varyings_3.fillDir, varyings_3.lightXy };
    IconInst inst_3 = instances[in_1.instIdx];
    metal::float3 L_1 = in_1.lightDir;
    metal::float3 F = in_1.fillDir;
    float _e10 = globals.flags.x;
    bool isLightTheme_1 = _e10 > 0.5;
    metal::float3 N = metal::normalize(in_1.norm);
    metal::float3 V = metal::normalize(in_1.viewDir);
    metal::float3 H = metal::normalize(L_1 + V);
    float z_norm = in_1.z_cross.x;
    float cast_sh = in_1.z_cross.y;
    float crease_sh = in_1.z_cross.z;
    float has_under = in_1.z_cross.w;
    float ndotl = metal::dot(N, L_1);
    float wrap_diff = metal::clamp((ndotl + 0.25) / 1.25, 0.0, 1.0);
    float ndoth = metal::clamp(metal::dot(N, H), 0.0, 1.0);
    float nv = metal::clamp(metal::dot(N, V), 0.0, 1.0);
    float fresnel = metal::pow(metal::max(1.0 - nv, 0.0), 2.4);
    float ndotf = metal::clamp((metal::dot(N, F) * 0.5) + 0.5, 0.0, 1.0);
    float awake = inst_3.mat_fx.y;
    float obsMix_1 = metal::mix(isLightTheme_1 ? 1.0 : 0.0, isLightTheme_1 ? 0.0 : 1.0, inst_3.mat_fx.x);
    float diffuse_w = metal::mix(0.76 + (0.14 * metal::pow(wrap_diff, 1.05)), 0.74 + (0.26 * metal::pow(wrap_diff, 1.15)), awake);
    float spec_w_satin = ((metal::pow(ndoth, 8.0) * 0.05) * (1.0 - awake)) * (1.0 - (0.4 * cast_sh));
    float spec_w_gloss = ((metal::pow(ndoth, 64.0) * 0.62) * awake) * (1.0 - (0.55 * cast_sh));
    float bounce_w = (fresnel * (0.45 + (0.55 * ndotf))) * metal::mix(0.08, 0.52, awake);
    float depth_w = metal::mix(0.86 + (0.14 * z_norm), 0.82 + (0.18 * z_norm), awake);
    float sh_mult_w = metal::clamp((1.0 - (metal::mix(0.28, 0.38, awake) * cast_sh)) - (metal::mix(0.12, 0.16, awake) * crease_sh), 0.36, 1.0);
    float over_rim_w = (metal::smoothstep(0.45, 0.92, 1.0 - nv) * has_under) * metal::mix(0.05, 0.12, awake);
    float sin_t = metal::sqrt(metal::max(0.0, 1.0 - (nv * nv)));
    float r_px = in_1.tubeR / metal::max(inst_3.info.w, 0.0001);
    float edge_px = r_px * (1.0 - sin_t);
    float rim_w_px = metal::max(0.5, metal::min(metal::mix(3.3, 3.8, awake), r_px * 0.44));
    float glass_lip = 1.0 - metal::smoothstep(rim_w_px * 0.1, rim_w_px, edge_px);
    metal::float2 n_xy = N.xy / metal::float2(metal::max(metal::length(N.xy), 0.0001));
    float diag_align = metal::abs(metal::dot(n_xy, in_1.lightXy));
    float rim_dir = 0.52 + (0.48 * metal::pow(diag_align, 1.6));
    float glass_rim = (glass_lip * rim_dir) * metal::mix(0.92, 1.0, awake);
    float spec_w_rest = ((metal::pow(ndoth, 56.0) * 0.18) * (1.0 - awake)) * (1.0 - (0.5 * cast_sh));
    float body_w = metal::clamp(((((((diffuse_w + spec_w_satin) + spec_w_rest) + spec_w_gloss) + bounce_w) * depth_w) * sh_mult_w) + over_rim_w, 0.0, 1.0) * metal::mix(0.76, 1.0, awake);
    float lum_w = metal::clamp(metal::mix(body_w, 1.0, glass_rim * (1.0 - (0.15 * cast_sh))), 0.0, 1.0);
    float under_w = metal::clamp(-(z_norm), 0.0, 1.0);
    float alpha_w = metal::clamp(1.0 - (0.14 * ((0.3 * under_w) + (0.7 * cast_sh))), 0.82, 1.0) * (0.96 + (0.04 * awake));
    float sky_refl = metal::smoothstep(-0.15, 0.95, ndotl);
    float diff_b = metal::mix(0.18 + (0.2 * metal::pow(sky_refl, 1.2)), 0.08 + (0.36 * metal::pow(sky_refl, 1.35)), awake);
    float spec_b_broad = (metal::pow(ndoth, 10.0) * metal::mix(0.04, 0.26, awake)) * (1.0 - (0.92 * cast_sh));
    float spec_b_sharp = ((metal::pow(ndoth, 58.0) * 0.92) * awake) * (1.0 - (0.95 * cast_sh));
    float rim_b = ((metal::pow(metal::max(1.0 - nv, 0.0), 2.3) * (0.35 + (0.65 * ndotf))) * metal::mix(0.1, 0.58, awake)) * (1.0 - (0.88 * cast_sh));
    float depth_b = metal::mix(metal::clamp(0.72 + (0.3 * z_norm), 0.34, 1.04), metal::clamp(0.6 + (0.48 * z_norm), 0.14, 1.08), awake);
    float sh_mult_b = metal::clamp((1.0 - (metal::mix(0.68, 0.86, awake) * cast_sh)) - (metal::mix(0.22, 0.3, awake) * crease_sh), 0.015, 1.0);
    float over_rim_b = (metal::smoothstep(0.42, 0.92, 1.0 - nv) * has_under) * metal::mix(0.18, 0.46, awake);
    float spec_b_rest = ((metal::pow(ndoth, 52.0) * 0.18) * (1.0 - awake)) * (1.0 - (0.85 * cast_sh));
    float body_b = metal::clamp(((((((diff_b + 0.14) + spec_b_broad) + (rim_b * 0.45)) * depth_b) * sh_mult_b) + (((spec_b_sharp + spec_b_rest) * (0.3 + (0.7 * depth_b))) * sh_mult_b)) + (over_rim_b * 0.45), 0.0, 0.88);
    float lum_b = metal::clamp(metal::mix(body_b, 0.0, glass_rim), 0.0, 1.0);
    float lum = metal::mix(lum_w, lum_b, obsMix_1);
    float alpha = metal::mix(alpha_w, 1.0, obsMix_1);
    return fs_toolbar_meshOutput { metal::float4(metal::float3(lum * alpha), alpha) };
}


struct fs_toolbar_depthOutput {
    metal::float4 member_4 [[color(0)]];
};
fragment fs_toolbar_depthOutput fs_toolbar_depth(
) {
    return fs_toolbar_depthOutput { metal::float4(0.0) };
}
