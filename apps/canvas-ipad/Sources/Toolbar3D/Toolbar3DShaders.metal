#include <metal_stdlib>
using namespace metal;

// MARK: - Shared Structs (1:1 layout with WebGPU toolbar-3d-bake-shader.ts & toolbar-3d-mesh-shader.ts)

struct ToolbarBezier {
  float4 A_r;   // A.xyz, r
  float4 a_bb;  // (B - A).xyz, dot(b, b)
  float4 b_kk;  // if bb >= 1e-4: (A - 2B + C).xyz, 1/bb ; else: (C - A).xyz, 1/dot(C-A,C-A)
};

struct ToolbarChunk {
  float4 bmin_start; // bmin.xyz, float(start)
  float4 bmax_count; // bmax.xyz, float(count)
};

struct ToolbarBakeTile {
  float4 rect; // x, y, w, h in [0..1]
  float4 info; // chunkStart, chunkCount, rEst, pad
};

struct ToolbarMeshVert {
  float4 pos_z;      // pos.xyz, z_norm
  float4 norm_r;     // norm.xyz, r_local
  float4 cross_info; // in: chStart, chCount, z_here, 0 -> out: cast_sh, crease_sh, has_under, 0
};

struct ToolbarIconInst {
  float4 rect;           // x, y, w, h in normalized canvas [0..1]
  float4 rot_lift_press; // rotX, rotY, lift, press
  float4 info;           // chunkStart, chunkCount, rEst, pxWorld
  float4 light;          // L.xyz, perspFactor (tan(fov/2))
  float4 shadow_light;   // Ls.xyz, iconIndex (0..8)
  float4 mat_fx;         // invMix (0..1), awake (0..1), pad, pad
};

struct ToolbarGlobals {
  float4 flags;  // isLight (0=dark glass, 1=light obsidian), pad, pad, pad
  float4 shadow; // opacity, softness, pad, pad
};

// MARK: - One-Time Startup Bake Helpers

static inline float tb_cbrt(float x) {
  return sign(x) * pow(max(abs(x), 1e-12f), 0.33333334f);
}

static inline float tb_box_dist2(float3 p, float3 bmin, float3 bmax) {
  float3 d = max(max(bmin - p, float3(0.0f)), p - bmax);
  return dot(d, d);
}

static float tb_sd_bezier_3d(float3 P, ToolbarBezier bz) {
  float3 A = bz.A_r.xyz;
  float r = bz.A_r.w;
  float bb = bz.a_bb.w;
  if (bb < 1e-4f) {
    float3 ba = bz.b_kk.xyz;
    float h = clamp(dot(P - A, ba) * bz.b_kk.w, 0.0f, 1.0f);
    return length((P - A) - ba * h) - r;
  }
  float3 a = bz.a_bb.xyz;
  float3 b = bz.b_kk.xyz;
  float kk = bz.b_kk.w;
  float3 d = A - P;
  float kx = kk * dot(a, b);
  float ky = kk * (2.0f * dot(a, a) + dot(d, b)) * 0.33333334f;
  float kz = kk * dot(d, a);
  float p = ky - kx * kx;
  float q = kx * (2.0f * kx * kx - 3.0f * ky) + kz;
  float h = q * q + 4.0f * p * p * p;

  if (h >= 0.0f) {
    float s = sqrt(h);
    float u = tb_cbrt((s - q) * 0.5f) + tb_cbrt((-s - q) * 0.5f);
    float t = clamp(u - kx, 0.0f, 1.0f);
    return length(d + (2.0f * a + b * t) * t) - r;
  } else {
    float z = sqrt(max(-p, 1e-12f));
    float v = acos(clamp(q / (2.0f * p * z), -1.0f, 1.0f)) * 0.33333334f;
    float m = cos(v);
    float n = sin(v) * 1.7320508f;
    float t1 = clamp((m + m) * z - kx, 0.0f, 1.0f);
    float t2 = clamp((-n - m) * z - kx, 0.0f, 1.0f);
    float d1 = length(d + (2.0f * a + b * t1) * t1);
    float d2 = length(d + (2.0f * a + b * t2) * t2);
    return min(d1, d2) - r;
  }
}

static float2 tb_closest_bezier_xy(float px, float py, ToolbarBezier bz) {
  float3 A = bz.A_r.xyz;
  float bb3 = bz.a_bb.w;
  if (bb3 < 1e-4f) {
    float3 ba = bz.b_kk.xyz;
    float len2 = ba.x * ba.x + ba.y * ba.y + 1e-9f;
    float h = clamp(((px - A.x) * ba.x + (py - A.y) * ba.y) / len2, 0.0f, 1.0f);
    float dx = (px - A.x) - ba.x * h;
    float dy = (py - A.y) - ba.y * h;
    return float2(sqrt(dx * dx + dy * dy + 1e-9f), A.z + ba.z * h);
  }
  float3 a = bz.a_bb.xyz;
  float3 b = bz.b_kk.xyz;
  float bb2 = b.x * b.x + b.y * b.y;
  if (bb2 < 1e-4f) {
    float2 cxy = 2.0f * a.xy + b.xy;
    float len2 = dot(cxy, cxy) + 1e-9f;
    float h = clamp(dot(float2(px - A.x, py - A.y), cxy) / len2, 0.0f, 1.0f);
    float2 q = float2(A.x - px, A.y - py) + (2.0f * a.xy + b.xy * h) * h;
    return float2(length(q), A.z + (2.0f * a.z + b.z * h) * h);
  }
  float kk = 1.0f / bb2;
  float2 d2 = float2(A.x - px, A.y - py);
  float kx = kk * dot(a.xy, b.xy);
  float ky = kk * (2.0f * dot(a.xy, a.xy) + dot(d2, b.xy)) * 0.33333334f;
  float kz = kk * dot(d2, a.xy);
  float p = ky - kx * kx;
  float q = kx * (2.0f * kx * kx - 3.0f * ky) + kz;
  float h = q * q + 4.0f * p * p * p;

  float t;
  float dist;
  if (h >= 0.0f) {
    float s = sqrt(h);
    float u = tb_cbrt((s - q) * 0.5f) + tb_cbrt((-s - q) * 0.5f);
    t = clamp(u - kx, 0.0f, 1.0f);
    dist = length(d2 + (2.0f * a.xy + b.xy * t) * t);
  } else {
    float z = sqrt(max(-p, 1e-12f));
    float v = acos(clamp(q / (2.0f * p * z), -1.0f, 1.0f)) * 0.33333334f;
    float m = cos(v);
    float n = sin(v) * 1.7320508f;
    float t1 = clamp((m + m) * z - kx, 0.0f, 1.0f);
    float t2 = clamp((-n - m) * z - kx, 0.0f, 1.0f);
    float dd1 = length(d2 + (2.0f * a.xy + b.xy * t1) * t1);
    float dd2 = length(d2 + (2.0f * a.xy + b.xy * t2) * t2);
    if (dd1 <= dd2) { t = t1; dist = dd1; } else { t = t2; dist = dd2; }
  }
  return float2(dist, A.z + (2.0f * a.z + b.z * t) * t);
}

static float tb_map_sdf(
  float3 p,
  uint chStart,
  uint chCount,
  const device ToolbarBezier *beziers,
  const device ToolbarChunk *chunks
) {
  float best = 1e9f;
  uint endCh = chStart + chCount;
  for (uint c = chStart; c < endCh; c++) {
    ToolbarChunk ch = chunks[c];
    if (best < 1e8f) {
      float bd2 = tb_box_dist2(p, ch.bmin_start.xyz, ch.bmax_count.xyz);
      if (bd2 > best * best) { continue; }
    }
    uint s = uint(ch.bmin_start.w);
    uint cnt = uint(ch.bmax_count.w);
    uint endBz = s + cnt;
    for (uint i = s; i < endBz; i++) {
      best = min(best, tb_sd_bezier_3d(p, beziers[i]));
    }
  }
  return best;
}

static float3 tb_calc_crossing(
  float3 P,
  float z_here,
  uint chStart,
  uint chCount,
  const device ToolbarBezier *beziers,
  const device ToolbarChunk *chunks
) {
  float cast_sh = 0.0f;
  float crease_sh = 0.0f;
  float has_under = 0.0f;
  const float sh_off_y = 0.45f;
  uint endCh = chStart + chCount;

  for (uint c = chStart; c < endCh; c++) {
    ToolbarChunk ch = chunks[c];
    if (P.x < ch.bmin_start.x - 24.0f || P.x > ch.bmax_count.x + 24.0f ||
        P.y < ch.bmin_start.y - 24.0f || P.y > ch.bmax_count.y + 24.0f) {
      continue;
    }
    uint s = uint(ch.bmin_start.w);
    uint cnt = uint(ch.bmax_count.w);
    uint endBz = s + cnt;
    for (uint i = s; i < endBz; i++) {
      ToolbarBezier bz = beziers[i];
      float r = bz.A_r.w;
      float2 res = tb_closest_bezier_xy(P.x, P.y, bz);
      float d_xy = res.x;
      float z_other = res.y;
      float dz = z_other - z_here;

      if (dz > 1.8f) {
        float h_gate = smoothstep(1.8f, 5.2f, dz);
        float dist_c = max(0.0f, d_xy - r);
        float cr = exp(-pow(dist_c / 3.2f, 1.35f)) * h_gate;
        crease_sh = max(crease_sh, cr);

        float2 res_s = tb_closest_bezier_xy(P.x, P.y - sh_off_y, bz);
        float h_gate_s = smoothstep(1.8f, 5.2f, res_s.y - z_here);
        float dist_s = max(0.0f, res_s.x - r);
        float cs = exp(-pow(dist_s / 9.2f, 1.15f)) * h_gate_s;
        cast_sh = max(cast_sh, cs);
      } else if (dz < -2.2f && d_xy < r + 1.0f) {
        float u_w = smoothstep(r + 0.8f, r - 0.3f, d_xy) * smoothstep(2.2f, 5.0f, -dz);
        has_under = max(has_under, u_w);
      }
    }
  }
  return float3(cast_sh, crease_sh, has_under);
}

// MARK: - Bake Shaders (Run Once at Startup)

struct ToolbarBakeVSOut {
  float4 pos [[position]];
  float2 uv;
  uint tileIdx [[flat]];
};

vertex ToolbarBakeVSOut vs_toolbar_bake(
  uint vid [[vertex_id]],
  uint iid [[instance_id]],
  const device ToolbarBakeTile *tiles [[buffer(2)]]
) {
  const float2 corners[6] = {
    float2(0.0f, 0.0f), float2(1.0f, 0.0f), float2(0.0f, 1.0f),
    float2(1.0f, 0.0f), float2(1.0f, 1.0f), float2(0.0f, 1.0f)
  };
  float2 c = corners[vid];
  ToolbarBakeTile tile = tiles[iid];
  float px = tile.rect.x + c.x * tile.rect.z;
  float py = tile.rect.y + c.y * tile.rect.w;
  ToolbarBakeVSOut out;
  out.pos = float4(px * 2.0f - 1.0f, 1.0f - py * 2.0f, 0.0f, 1.0f);
  out.uv = mix(float2(-0.14f), float2(1.14f), c);
  out.tileIdx = iid;
  return out;
}

fragment float4 fs_toolbar_bake_shadow(
  ToolbarBakeVSOut in [[stage_in]],
  const device ToolbarBezier *beziers [[buffer(0)]],
  const device ToolbarChunk *chunks [[buffer(1)]],
  const device ToolbarBakeTile *tiles [[buffer(2)]]
) {
  ToolbarBakeTile tile = tiles[in.tileIdx];
  uint chStart = uint(tile.info.x);
  uint chCount = uint(tile.info.y);
  float3 p_fl = float3(in.uv.x * 100.0f, in.uv.y * 100.0f, 0.0f);
  float d_fl = tb_map_sdf(p_fl, chStart, chCount, beziers, chunks);
  float enc = clamp(max(d_fl, 0.0f) / 32.0f, 0.0f, 1.0f);
  return float4(enc, 0.0f, 0.0f, 1.0f);
}

kernel void cs_toolbar_bake_verts(
  uint idx [[thread_position_in_grid]],
  const device ToolbarBezier *beziers [[buffer(0)]],
  const device ToolbarChunk *chunks [[buffer(1)]],
  device ToolbarMeshVert *meshVerts [[buffer(2)]],
  constant uint &vertCount [[buffer(3)]]
) {
  if (idx >= vertCount) { return; }
  ToolbarMeshVert v = meshVerts[idx];
  uint chStart = uint(v.cross_info.x);
  uint chCount = uint(v.cross_info.y);
  float z_here = v.cross_info.z;
  float3 cr = tb_calc_crossing(v.pos_z.xyz, z_here, chStart, chCount, beziers, chunks);
  meshVerts[idx].cross_info = float4(cr.x, cr.y, cr.z, 0.0f);
}

// MARK: - Runtime 4x MSAA Shaders

struct ToolbarQuadVSOut {
  float4 pos [[position]];
  float2 uv;
  uint instIdx [[flat]];
};

struct ToolbarMeshVSOut {
  float4 pos [[position]];
  float3 norm [[centroid_perspective]];
  float3 viewDir [[centroid_perspective]];
  float4 z_cross [[centroid_perspective]]; // z_norm, cast_sh, crease_sh, has_under
  uint instIdx [[flat]];
  float tubeR [[centroid_perspective]];
};

static inline float3 tb_rot_xy(float3 v, float rx, float ry) {
  float cy = cos(ry); float sy = sin(ry);
  float vx = v.x * cy + v.z * sy;
  float vz = -v.x * sy + v.z * cy;
  float cx = cos(rx); float sx = sin(rx);
  return float3(vx, v.y * cx - vz * sx, v.y * sx + vz * cx);
}

static inline float3 tb_inv_rot_xy(float3 v, float rx, float ry) {
  float cx = cos(rx); float sx = sin(rx);
  float vy = v.y * cx + v.z * sx;
  float vz = -v.y * sx + v.z * cx;
  float cy = cos(ry); float sy = sin(ry);
  return float3(v.x * cy - vz * sy, vy, v.x * sy + vz * cy);
}

static inline float3 tb_tile_uv(float2 uv_icon, float2 tile) {
  float2 t = (uv_icon + float2(0.14f)) / 1.28f;
  float inside = (t.x >= 0.0f && t.x <= 1.0f && t.y >= 0.0f && t.y <= 1.0f) ? 1.0f : 0.0f;
  float2 tc = clamp(t, float2(0.003f), float2(0.997f));
  float2 auv = (tile + tc) / 4.0f;
  return float3(auv.x, auv.y, inside);
}

vertex ToolbarQuadVSOut vs_toolbar_shadow(
  uint vid [[vertex_id]],
  uint iid [[instance_id]],
  const device ToolbarIconInst *instances [[buffer(0)]]
) {
  const float2 corners[6] = {
    float2(0.0f, 0.0f), float2(1.0f, 0.0f), float2(0.0f, 1.0f),
    float2(1.0f, 0.0f), float2(1.0f, 1.0f), float2(0.0f, 1.0f)
  };
  float2 c = corners[vid];
  ToolbarIconInst inst = instances[iid];
  float px = inst.rect.x + c.x * inst.rect.z;
  float py = inst.rect.y + c.y * inst.rect.w;
  ToolbarQuadVSOut out;
  out.pos = float4(px * 2.0f - 1.0f, 1.0f - py * 2.0f, 0.999f, 1.0f);
  out.uv = mix(float2(-0.14f), float2(1.14f), c);
  out.instIdx = iid;
  return out;
}

fragment float4 fs_toolbar_shadow(
  ToolbarQuadVSOut in [[stage_in]],
  const device ToolbarIconInst *instances [[buffer(0)]],
  constant ToolbarGlobals &globals [[buffer(1)]],
  texture2d<float> shadowAtlas [[texture(0)]]
) {
  constexpr sampler shadowSamp(filter::linear, address::clamp_to_edge);
  ToolbarIconInst inst = instances[in.instIdx];
  float rotX = inst.rot_lift_press.x;
  float rotY = inst.rot_lift_press.y;
  float lift = inst.rot_lift_press.z;
  float press = inst.rot_lift_press.w;
  uint iconIdx = uint(inst.shadow_light.w + 0.5f);
  float2 tile = float2(float(iconIdx % 4u), float(iconIdx / 4u));
  bool isLightTheme = globals.flags.x > 0.5f;
  float sh_op = globals.shadow.x;
  float sh_soft = globals.shadow.y;

  float scale = 1.0f + lift * 0.065f - press * 0.045f;
  float2 p2 = (in.uv * 100.0f - float2(50.0f)) / scale;
  float3 Ls_world = normalize(inst.shadow_light.xyz);
  float3 Ls = normalize(tb_rot_xy(Ls_world, rotX * 0.25f, rotY * 0.25f));
  float fl_h = 9.5f + lift * 3.8f - press * 2.8f;
  float3 fl_p = tb_rot_xy(float3(p2.x, p2.y, -fl_h), rotX * 0.20f, rotY * 0.20f) + float3(50.0f, 50.0f, 0.0f);
  float t_fl = fl_h / max(Ls.z, 0.25f);
  float2 uv_sh = (fl_p.xy + Ls.xy * t_fl) * 0.01f;
  float3 tu_sh = tb_tile_uv(uv_sh, tile);
  float s_val = shadowAtlas.sample(shadowSamp, tu_sh.xy).r;

  if (sh_op <= 0.001f) { return float4(0.0f); }
  float d_fl = (tu_sh.z > 0.5f) ? (s_val * 32.0f) : 32.0f;
  float sh_spread = max(0.8f, sh_soft + lift * (sh_soft * 0.42f) - press * (sh_soft * 0.22f));
  float fl_sh = exp(-pow(max(0.0f, d_fl) / sh_spread, 1.45f));
  float obsMix = mix(isLightTheme ? 1.0f : 0.0f, isLightTheme ? 0.0f : 1.0f, inst.mat_fx.x);
  float sh_base = mix(0.46f - lift * 0.06f + press * 0.08f, 0.22f - lift * 0.03f + press * 0.06f, obsMix);
  float sh_a = clamp(fl_sh * sh_base * sh_op, 0.0f, 1.0f);
  return float4(0.0f, 0.0f, 0.0f, sh_a);
}

vertex ToolbarMeshVSOut vs_toolbar_mesh(
  uint vid [[vertex_id]],
  uint iid [[instance_id]],
  const device ToolbarMeshVert *meshVerts [[buffer(0)]],
  const device ToolbarIconInst *instances [[buffer(1)]]
) {
  ToolbarMeshVert v = meshVerts[vid];
  ToolbarIconInst inst = instances[iid];
  float rotX = inst.rot_lift_press.x;
  float rotY = inst.rot_lift_press.y;
  float lift = inst.rot_lift_press.z;
  float press = inst.rot_lift_press.w;
  float persp = inst.light.w;
  float pxWorld = inst.info.w;
  float scale = 1.0f + lift * 0.065f - press * 0.045f;

  float3 P_loc = (v.pos_z.xyz - float3(50.0f, 50.0f, 0.0f)) + v.norm_r.xyz * (v.norm_r.w * 0.009f + pxWorld * 0.45f);
  float3 P_cam = tb_inv_rot_xy(P_loc, rotX, rotY);

  float2 p2;
  float3 V_loc;
  if (persp > 0.001f) {
    float camDist = 52.0f / persp;
    p2 = P_cam.xy * (camDist / max(camDist - P_cam.z, 1.0f));
    float3 ro_loc = tb_rot_xy(float3(0.0f, 0.0f, camDist), rotX, rotY);
    V_loc = normalize(ro_loc - P_loc);
  } else {
    p2 = P_cam.xy;
    V_loc = normalize(tb_rot_xy(float3(0.0f, 0.0f, 1.0f), rotX, rotY));
  }

  float2 uv = (p2 * scale + float2(50.0f)) * 0.01f;
  float2 c = (uv + float2(0.14f)) / 1.28f;
  float px = inst.rect.x + c.x * inst.rect.z;
  float py = inst.rect.y + c.y * inst.rect.w;
  float ndc_z = clamp(0.5f - P_cam.z * 0.005f, 0.001f, 0.999f);

  ToolbarMeshVSOut out;
  out.pos = float4(px * 2.0f - 1.0f, 1.0f - py * 2.0f, ndc_z, 1.0f);
  out.norm = v.norm_r.xyz;
  out.viewDir = V_loc;
  out.z_cross = float4(v.pos_z.w, v.cross_info.x, v.cross_info.y, v.cross_info.z);
  out.instIdx = iid;
  out.tubeR = v.norm_r.w;
  return out;
}

fragment float4 fs_toolbar_mesh(
  ToolbarMeshVSOut in [[stage_in]],
  const device ToolbarIconInst *instances [[buffer(0)]],
  constant ToolbarGlobals &globals [[buffer(1)]]
) {
  ToolbarIconInst inst = instances[in.instIdx];
  float rotX = inst.rot_lift_press.x;
  float rotY = inst.rot_lift_press.y;
  float3 L_world = normalize(inst.light.xyz);
  float3 L = normalize(tb_rot_xy(L_world, rotX, rotY));
  float3 F = normalize(float3(-L.x, -L.y, 0.38f));
  bool isLightTheme = globals.flags.x > 0.5f;

  float3 N = normalize(in.norm);
  float3 V = normalize(in.viewDir);
  float3 H = normalize(L + V);
  float z_norm = in.z_cross.x;
  float cast_sh = in.z_cross.y;
  float crease_sh = in.z_cross.z;
  float has_under = in.z_cross.w;

  float ndotl = dot(N, L);
  float wrap_diff = clamp((ndotl + 0.25f) / 1.25f, 0.0f, 1.0f);
  float ndoth = clamp(dot(N, H), 0.0f, 1.0f);
  float nv = clamp(dot(N, V), 0.0f, 1.0f);
  float fresnel = pow(max(1.0f - nv, 0.0f), 2.4f);
  float ndotf = clamp(dot(N, F) * 0.5f + 0.5f, 0.0f, 1.0f);

  float awake = inst.mat_fx.y;
  float obsMix = mix(isLightTheme ? 1.0f : 0.0f, isLightTheme ? 0.0f : 1.0f, inst.mat_fx.x);

  float diffuse_w = mix(0.76f + 0.14f * pow(wrap_diff, 1.05f), 0.74f + 0.26f * pow(wrap_diff, 1.15f), awake);
  float spec_w_satin = pow(ndoth, 8.0f) * 0.05f * (1.0f - awake) * (1.0f - 0.40f * cast_sh);
  float spec_w_gloss = pow(ndoth, 64.0f) * 0.62f * awake * (1.0f - 0.55f * cast_sh);
  float bounce_w = fresnel * (0.45f + 0.55f * ndotf) * mix(0.08f, 0.52f, awake);
  float depth_w = mix(0.86f + 0.14f * z_norm, 0.82f + 0.18f * z_norm, awake);
  float sh_mult_w = clamp(1.0f - mix(0.28f, 0.38f, awake) * cast_sh - mix(0.12f, 0.16f, awake) * crease_sh, 0.36f, 1.0f);
  float over_rim_w = smoothstep(0.45f, 0.92f, 1.0f - nv) * has_under * mix(0.05f, 0.12f, awake);
  float sin_t = sqrt(max(0.0f, 1.0f - nv * nv));
  float r_px = in.tubeR / max(inst.info.w, 1e-4f);
  float edge_px = r_px * (1.0f - sin_t);
  float rim_w_px = max(0.5f, min(mix(3.30f, 3.80f, awake), r_px * 0.44f));
  float glass_lip_w = 1.0f - smoothstep(rim_w_px * 0.10f, rim_w_px, edge_px);
  float2 n_xy = N.xy / max(length(N.xy), 1e-4f);
  float2 l_xy = normalize(L.xy);
  float diag_align = abs(dot(n_xy, l_xy));
  float rim_dir_w = 0.52f + 0.48f * pow(diag_align, 1.6f);
  float glass_rim_w = glass_lip_w * rim_dir_w * mix(0.92f, 1.00f, awake);
  float spec_w_rest = pow(ndoth, 56.0f) * 0.18f * (1.0f - awake) * (1.0f - 0.50f * cast_sh);
  float body_w = clamp((diffuse_w + spec_w_satin + spec_w_rest + spec_w_gloss + bounce_w) * depth_w * sh_mult_w + over_rim_w, 0.0f, 1.0f) * mix(0.76f, 1.0f, awake);
  float lum_w = clamp(mix(body_w, 1.0f, glass_rim_w * (1.0f - 0.15f * cast_sh)), 0.0f, 1.0f);
  float under_w = clamp(-z_norm, 0.0f, 1.0f);
  float alpha_w = clamp(1.0f - 0.14f * (0.30f * under_w + 0.70f * cast_sh), 0.82f, 1.0f) * (0.96f + 0.04f * awake);

  float sky_refl = smoothstep(-0.15f, 0.95f, ndotl);
  float diff_b = mix(0.18f + 0.20f * pow(sky_refl, 1.20f), 0.08f + 0.36f * pow(sky_refl, 1.35f), awake);
  float spec_b_broad = pow(ndoth, 10.0f) * mix(0.04f, 0.26f, awake) * (1.0f - 0.92f * cast_sh);
  float spec_b_sharp = pow(ndoth, 58.0f) * 0.92f * awake * (1.0f - 0.95f * cast_sh);
  float rim_b = pow(max(1.0f - nv, 0.0f), 2.3f) * (0.35f + 0.65f * ndotf) * mix(0.10f, 0.58f, awake) * (1.0f - 0.88f * cast_sh);
  float depth_b = mix(clamp(0.72f + 0.30f * z_norm, 0.34f, 1.04f), clamp(0.60f + 0.48f * z_norm, 0.14f, 1.08f), awake);
  float sh_mult_b = clamp(1.0f - mix(0.68f, 0.86f, awake) * cast_sh - mix(0.22f, 0.30f, awake) * crease_sh, 0.015f, 1.0f);
  float over_rim_b = smoothstep(0.42f, 0.92f, 1.0f - nv) * has_under * mix(0.18f, 0.46f, awake);
  float obs_outer_px = max(0.3f, min(1.1f, r_px * 0.18f));
  float obs_inner_px = max(obs_outer_px + 0.5f, min(mix(4.785f, 5.51f, awake), r_px * 0.58f));
  float obs_mid_px = obs_outer_px + (obs_inner_px - obs_outer_px) * 0.30f;
  float obs_bevel = (1.0f - smoothstep(obs_mid_px, obs_inner_px, edge_px)) * smoothstep(0.0f, obs_outer_px, edge_px);
  float obs_rim_dir = 0.35f + 0.65f * pow(diag_align, 1.5f);
  float glass_rim_b = obs_bevel * obs_rim_dir * mix(0.60f, 0.76f, awake) * (1.0f - 0.35f * cast_sh);
  float spec_b_rest = pow(ndoth, 52.0f) * 0.22f * (1.0f - awake) * (1.0f - 0.85f * cast_sh);
  float lum_b = clamp((diff_b + spec_b_broad + rim_b) * depth_b * sh_mult_b
                      + (spec_b_sharp + spec_b_rest) * (0.30f + 0.70f * depth_b) * sh_mult_b
                      + over_rim_b + glass_rim_b, 0.0f, 0.90f);

  float lum = mix(lum_w, lum_b, obsMix);
  float alpha = mix(alpha_w, 1.0f, obsMix);
  return float4(float3(lum * alpha), alpha);
}
