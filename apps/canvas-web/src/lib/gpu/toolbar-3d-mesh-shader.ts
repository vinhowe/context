/**
 * Runtime 4x MSAA WGSL shaders for the 3D sculptural bent-glass toolbar icons:
 *  - `vs_shadow` / `fs_shadow`: 1-tap bilinear lookup into the baked shadow SDF atlas.
 *  - `vs_mesh` / `fs_mesh`: hardware 3D tube rasterization with centroid interpolation
 *    and depth-equal color pass (zero loops, zero overdraw, exact 3D intersections).
 */
export const WGSL_TOOLBAR_MESH = /* wgsl */ `
struct IconInst {
  rect: vec4<f32>,           // x, y, w, h in normalized canvas [0..1]
  rot_lift_press: vec4<f32>, // rotX, rotY, lift, press
  info: vec4<f32>,           // chunkStart, chunkCount, rEst, pxWorld
  light: vec4<f32>,          // L.xyz, perspFactor (tan(fov/2))
  shadow_light: vec4<f32>,   // Ls.xyz, iconIndex (0..8)
  mat_fx: vec4<f32>,         // invMix (0..1), awake (0..1), pad, pad
};

struct Globals {
  flags: vec4<f32>,  // isLight (0=dark glass, 1=light obsidian), pad, pad, pad
  shadow: vec4<f32>, // opacity, softness, pad, pad
};

@group(0) @binding(0) var<storage, read> instances: array<IconInst>;
@group(0) @binding(1) var<uniform> globals: Globals;
@group(0) @binding(2) var shadowAtlas: texture_2d<f32>;
@group(0) @binding(3) var shadowSamp: sampler;

struct QuadVSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) instIdx: u32,
};

struct MeshVSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) @interpolate(perspective, centroid) norm: vec3<f32>,
  @location(1) @interpolate(perspective, centroid) viewDir: vec3<f32>,
  @location(2) @interpolate(perspective, centroid) z_cross: vec4<f32>, // z_norm, cast_sh, crease_sh, has_under
  @location(3) @interpolate(flat) instIdx: u32,
  @location(4) @interpolate(perspective, centroid) tubeR: f32,
};

fn rot_xy(v: vec3<f32>, rx: f32, ry: f32) -> vec3<f32> {
  let cy = cos(ry); let sy = sin(ry);
  let vx = v.x * cy + v.z * sy;
  let vz = -v.x * sy + v.z * cy;
  let cx = cos(rx); let sx = sin(rx);
  return vec3<f32>(vx, v.y * cx - vz * sx, v.y * sx + vz * cx);
}

fn inv_rot_xy(v: vec3<f32>, rx: f32, ry: f32) -> vec3<f32> {
  let cx = cos(rx); let sx = sin(rx);
  let vy = v.y * cx + v.z * sx;
  let vz = -v.y * sx + v.z * cx;
  let cy = cos(ry); let sy = sin(ry);
  return vec3<f32>(v.x * cy - vz * sy, vy, v.x * sy + vz * cy);
}

fn tile_uv(uv_icon: vec2<f32>, tile: vec2<f32>) -> vec3<f32> {
  let t = (uv_icon + vec2<f32>(0.14)) / 1.28;
  let inside = select(0.0, 1.0, t.x >= 0.0 && t.x <= 1.0 && t.y >= 0.0 && t.y <= 1.0);
  let tc = clamp(t, vec2<f32>(0.003), vec2<f32>(0.997));
  let auv = (tile + tc) / 4.0;
  return vec3<f32>(auv.x, auv.y, inside);
}

@vertex
fn vs_shadow(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> QuadVSOut {
  let corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0)
  );
  let c = corners[vid];
  let inst = instances[iid];
  let px = inst.rect.x + c.x * inst.rect.z;
  let py = inst.rect.y + c.y * inst.rect.w;
  var out: QuadVSOut;
  out.pos = vec4<f32>(px * 2.0 - 1.0, 1.0 - py * 2.0, 0.999, 1.0);
  out.uv = mix(vec2<f32>(-0.14), vec2<f32>(1.14), c);
  out.instIdx = iid;
  return out;
}

@fragment
fn fs_shadow(in: QuadVSOut) -> @location(0) vec4<f32> {
  let inst = instances[in.instIdx];
  let rotX = inst.rot_lift_press.x;
  let rotY = inst.rot_lift_press.y;
  let lift = inst.rot_lift_press.z;
  let press = inst.rot_lift_press.w;
  let iconIdx = u32(inst.shadow_light.w + 0.5);
  let tile = vec2<f32>(f32(iconIdx % 4u), f32(iconIdx / 4u));
  let isLightTheme = globals.flags.x > 0.5;
  let sh_op = globals.shadow.x;
  let sh_soft = globals.shadow.y;

  let scale = 1.0 + lift * 0.065 - press * 0.045;
  let p2 = (in.uv * 100.0 - vec2<f32>(50.0)) / scale;
  let Ls_world = normalize(inst.shadow_light.xyz);
  let Ls = normalize(rot_xy(Ls_world, rotX * 0.25, rotY * 0.25));
  let fl_h = 9.5 + lift * 3.8 - press * 2.8;
  let fl_p = rot_xy(vec3<f32>(p2.x, p2.y, -fl_h), rotX * 0.20, rotY * 0.20) + vec3<f32>(50.0, 50.0, 0.0);
  let t_fl = fl_h / max(Ls.z, 0.25);
  let uv_sh = (fl_p.xy + Ls.xy * t_fl) * 0.01;
  let tu_sh = tile_uv(uv_sh, tile);
  let s_val = textureSample(shadowAtlas, shadowSamp, tu_sh.xy).r;

  if (sh_op <= 0.001) { return vec4<f32>(0.0); }
  let d_fl = select(32.0, s_val * 32.0, tu_sh.z > 0.5);
  let sh_spread = max(0.8, sh_soft + lift * (sh_soft * 0.42) - press * (sh_soft * 0.22));
  let fl_sh = exp(-pow(max(0.0, d_fl) / sh_spread, 1.45));
  let obsMix = mix(select(0.0, 1.0, isLightTheme), select(1.0, 0.0, isLightTheme), inst.mat_fx.x);
  let sh_base = mix(0.46 - lift * 0.06 + press * 0.08, 0.22 - lift * 0.03 + press * 0.06, obsMix);
  let sh_a = clamp(fl_sh * sh_base * sh_op, 0.0, 1.0);
  return vec4<f32>(0.0, 0.0, 0.0, sh_a);
}

@vertex
fn vs_mesh(
  @location(0) pos_z: vec4<f32>,
  @location(1) norm_r: vec4<f32>,
  @location(2) cross_info: vec4<f32>,
  @builtin(instance_index) iid: u32
) -> MeshVSOut {
  let inst = instances[iid];
  let rotX = inst.rot_lift_press.x;
  let rotY = inst.rot_lift_press.y;
  let lift = inst.rot_lift_press.z;
  let press = inst.rot_lift_press.w;
  let persp = inst.light.w;
  let pxWorld = inst.info.w;
  let scale = 1.0 + lift * 0.065 - press * 0.045;

  let P_loc = (pos_z.xyz - vec3<f32>(50.0, 50.0, 0.0)) + norm_r.xyz * (norm_r.w * 0.009 + pxWorld * 0.45);
  let P_cam = inv_rot_xy(P_loc, rotX, rotY);

  var p2: vec2<f32>;
  var V_loc: vec3<f32>;
  if (persp > 0.001) {
    let camDist = 52.0 / persp;
    p2 = P_cam.xy * (camDist / max(camDist - P_cam.z, 1.0));
    let ro_loc = rot_xy(vec3<f32>(0.0, 0.0, camDist), rotX, rotY);
    V_loc = normalize(ro_loc - P_loc);
  } else {
    p2 = P_cam.xy;
    V_loc = normalize(rot_xy(vec3<f32>(0.0, 0.0, 1.0), rotX, rotY));
  }

  let uv = (p2 * scale + vec2<f32>(50.0)) * 0.01;
  let c = (uv + vec2<f32>(0.14)) / 1.28;
  let px = inst.rect.x + c.x * inst.rect.z;
  let py = inst.rect.y + c.y * inst.rect.w;
  let ndc_z = clamp(0.5 - P_cam.z * 0.005, 0.001, 0.999);

  var out: MeshVSOut;
  out.pos = vec4<f32>(px * 2.0 - 1.0, 1.0 - py * 2.0, ndc_z, 1.0);
  out.norm = norm_r.xyz;
  out.viewDir = V_loc;
  out.z_cross = vec4<f32>(pos_z.w, cross_info.x, cross_info.y, cross_info.z);
  out.instIdx = iid;
  out.tubeR = norm_r.w;
  return out;
}

@fragment
fn fs_mesh(in: MeshVSOut) -> @location(0) vec4<f32> {
  let inst = instances[in.instIdx];
  let rotX = inst.rot_lift_press.x;
  let rotY = inst.rot_lift_press.y;
  let L_world = normalize(inst.light.xyz);
  let L = normalize(rot_xy(L_world, rotX, rotY));
  let F = normalize(vec3<f32>(-L.x, -L.y, 0.38));
  let isLightTheme = globals.flags.x > 0.5;

  let N = normalize(in.norm);
  let V = normalize(in.viewDir);
  let H = normalize(L + V);
  let z_norm = in.z_cross.x;
  let cast_sh = in.z_cross.y;
  let crease_sh = in.z_cross.z;
  let has_under = in.z_cross.w;

  let ndotl = dot(N, L);
  let wrap_diff = clamp((ndotl + 0.25) / 1.25, 0.0, 1.0);
  let ndoth = clamp(dot(N, H), 0.0, 1.0);
  let nv = clamp(dot(N, V), 0.0, 1.0);
  let fresnel = pow(max(1.0 - nv, 0.0), 2.4);
  let ndotf = clamp(dot(N, F) * 0.5 + 0.5, 0.0, 1.0);

  let awake = inst.mat_fx.y;
  let obsMix = mix(select(0.0, 1.0, isLightTheme), select(1.0, 0.0, isLightTheme), inst.mat_fx.x);

  let diffuse_w = mix(0.76 + 0.14 * pow(wrap_diff, 1.05), 0.74 + 0.26 * pow(wrap_diff, 1.15), awake);
  let spec_w_satin = pow(ndoth, 8.0) * 0.05 * (1.0 - awake) * (1.0 - 0.40 * cast_sh);
  let spec_w_gloss = pow(ndoth, 64.0) * 0.62 * awake * (1.0 - 0.55 * cast_sh);
  let bounce_w = fresnel * (0.45 + 0.55 * ndotf) * mix(0.08, 0.52, awake);
  let depth_w = mix(0.86 + 0.14 * z_norm, 0.82 + 0.18 * z_norm, awake);
  let sh_mult_w = clamp(1.0 - mix(0.28, 0.38, awake) * cast_sh - mix(0.12, 0.16, awake) * crease_sh, 0.36, 1.0);
  let over_rim_w = smoothstep(0.45, 0.92, 1.0 - nv) * has_under * mix(0.05, 0.12, awake);
  // Analytic screen-pixel distance inward from the 3D cylinder silhouette edge (Liquid Glass rim).
  let sin_t = sqrt(max(0.0, 1.0 - nv * nv));
  let r_px = in.tubeR / max(inst.info.w, 1e-4);
  let edge_px = r_px * (1.0 - sin_t);
  let rim_w_px = max(0.5, min(mix(3.30, 3.80, awake), r_px * 0.44));
  let glass_lip_w = 1.0 - smoothstep(rim_w_px * 0.10, rim_w_px, edge_px);
  let n_xy = N.xy / max(length(N.xy), 1e-4);
  let l_xy = normalize(L.xy);
  let diag_align = abs(dot(n_xy, l_xy));
  let rim_dir_w = 0.52 + 0.48 * pow(diag_align, 1.6);
  let glass_rim_w = glass_lip_w * rim_dir_w * mix(0.92, 1.00, awake);
  let spec_w_rest = pow(ndoth, 56.0) * 0.18 * (1.0 - awake) * (1.0 - 0.50 * cast_sh);
  let body_w = clamp((diffuse_w + spec_w_satin + spec_w_rest + spec_w_gloss + bounce_w) * depth_w * sh_mult_w + over_rim_w, 0.0, 1.0) * mix(0.76, 1.0, awake);
  let lum_w = clamp(mix(body_w, 1.0, glass_rim_w * (1.0 - 0.15 * cast_sh)), 0.0, 1.0);
  let under_w = clamp(-z_norm, 0.0, 1.0);
  let alpha_w = clamp(1.0 - 0.14 * (0.30 * under_w + 0.70 * cast_sh), 0.82, 1.0) * (0.96 + 0.04 * awake);

  let sky_refl = smoothstep(-0.15, 0.95, ndotl);
  let diff_b = mix(0.18 + 0.20 * pow(sky_refl, 1.20), 0.08 + 0.36 * pow(sky_refl, 1.35), awake);
  let spec_b_broad = pow(ndoth, 10.0) * mix(0.04, 0.26, awake) * (1.0 - 0.92 * cast_sh);
  let spec_b_sharp = pow(ndoth, 58.0) * 0.92 * awake * (1.0 - 0.95 * cast_sh);
  let rim_b = pow(max(1.0 - nv, 0.0), 2.3) * (0.35 + 0.65 * ndotf) * mix(0.10, 0.58, awake) * (1.0 - 0.88 * cast_sh);
  let depth_b = mix(clamp(0.72 + 0.30 * z_norm, 0.34, 1.04), clamp(0.60 + 0.48 * z_norm, 0.14, 1.08), awake);
  let sh_mult_b = clamp(1.0 - mix(0.68, 0.86, awake) * cast_sh - mix(0.22, 0.30, awake) * crease_sh, 0.015, 1.0);
  let over_rim_b = smoothstep(0.42, 0.92, 1.0 - nv) * has_under * mix(0.18, 0.46, awake);
  let obs_outer_px = max(0.3, min(1.1, r_px * 0.18));
  let obs_inner_px = max(obs_outer_px + 0.5, min(mix(4.785, 5.51, awake), r_px * 0.58));
  let obs_mid_px = obs_outer_px + (obs_inner_px - obs_outer_px) * 0.30;
  let obs_bevel = (1.0 - smoothstep(obs_mid_px, obs_inner_px, edge_px))
                * smoothstep(0.0, obs_outer_px, edge_px);
  let obs_rim_dir = 0.35 + 0.65 * pow(diag_align, 1.5);
  let glass_rim_b = obs_bevel * obs_rim_dir * mix(0.60, 0.76, awake) * (1.0 - 0.35 * cast_sh);
  let spec_b_rest = pow(ndoth, 52.0) * 0.22 * (1.0 - awake) * (1.0 - 0.85 * cast_sh);
  let lum_b = clamp((diff_b + spec_b_broad + rim_b) * depth_b * sh_mult_b
                    + (spec_b_sharp + spec_b_rest) * (0.30 + 0.70 * depth_b) * sh_mult_b
                    + over_rim_b + glass_rim_b, 0.0, 0.90);

  let lum = mix(lum_w, lum_b, obsMix);
  let alpha = mix(alpha_w, 1.0, obsMix);
  return vec4<f32>(vec3<f32>(lum * alpha), alpha);
}
`;
