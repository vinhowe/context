// GENERATED FILE — DO NOT EDIT. Run `cargo run -p canvas-shaders` to regenerate.

export const WGSL_TOOLBAR_BAKE = /* wgsl */ `
// One-time startup GPU bake WGSL shaders for the 3D sculptural toolbar & logo icons:
//  - \`vs_toolbar_bake\` / \`fs_toolbar_bake_shadow\`: bakes z=0 SDF distances into a 512x512 r8unorm atlas.
//  - \`cs_toolbar_bake_verts\`: computes exact Bezier crossing shadows per mesh vertex once on launch.

struct Bezier {
  A_r: vec4<f32>,   // A.xyz, r
  a_bb: vec4<f32>,  // (B - A).xyz, dot(b, b)
  b_kk: vec4<f32>,  // if bb >= 1e-4: (A - 2B + C).xyz, 1/bb ; else: (C - A).xyz, 1/dot(C-A,C-A)
};

struct Chunk {
  bmin_start: vec4<f32>, // bmin.xyz, f32(start)
  bmax_count: vec4<f32>, // bmax.xyz, f32(count)
};

struct BakeTile {
  rect: vec4<f32>, // x, y, w, h in [0..1]
  info: vec4<f32>, // chunkStart, chunkCount, rEst, pad
};

struct MeshVert {
  pos_z: vec4<f32>,      // pos.xyz, z_norm
  norm_r: vec4<f32>,     // norm.xyz, r_local
  cross_info: vec4<f32>, // in: chStart, chCount, z_here, 0 -> out: cast_sh, crease_sh, has_under, 0
};

struct BakeParams {
  vert_count: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
};

@group(0) @binding(0) var<storage, read> beziers: array<Bezier>;
@group(0) @binding(1) var<storage, read> chunks: array<Chunk>;
@group(0) @binding(2) var<storage, read> tiles: array<BakeTile>;
@group(1) @binding(0) var<storage, read_write> meshVerts: array<MeshVert>;
@group(1) @binding(1) var<uniform> bakeParams: BakeParams;

struct BakeVSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) tileIdx: u32,
};

@vertex
fn vs_toolbar_bake(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> BakeVSOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0),
  );
  let c = corners[vid];
  let tile = tiles[iid];
  let px = tile.rect.x + c.x * tile.rect.z;
  let py = tile.rect.y + c.y * tile.rect.w;
  var out: BakeVSOut;
  out.pos = vec4<f32>(px * 2.0 - 1.0, 1.0 - py * 2.0, 0.0, 1.0);
  out.uv = mix(vec2<f32>(-0.14), vec2<f32>(1.14), c);
  out.tileIdx = iid;
  return out;
}

fn cbrtf(x: f32) -> f32 {
  return sign(x) * pow(max(abs(x), 1e-12), 0.33333334);
}

fn box_dist2(p: vec3<f32>, bmin: vec3<f32>, bmax: vec3<f32>) -> f32 {
  let d = max(max(bmin - p, vec3<f32>(0.0)), p - bmax);
  return dot(d, d);
}

fn sd_bezier_3d(P: vec3<f32>, bz: Bezier) -> f32 {
  let A = bz.A_r.xyz;
  let r = bz.A_r.w;
  let bb = bz.a_bb.w;
  if (bb < 1e-4) {
    let ba = bz.b_kk.xyz;
    let h = clamp(dot(P - A, ba) * bz.b_kk.w, 0.0, 1.0);
    return length((P - A) - ba * h) - r;
  }
  let a = bz.a_bb.xyz;
  let b = bz.b_kk.xyz;
  let kk = bz.b_kk.w;
  let d = A - P;
  let kx = kk * dot(a, b);
  let ky = kk * (2.0 * dot(a, a) + dot(d, b)) * 0.33333334;
  let kz = kk * dot(d, a);
  let p = ky - kx * kx;
  let q = kx * (2.0 * kx * kx - 3.0 * ky) + kz;
  let h = q * q + 4.0 * p * p * p;

  if (h >= 0.0) {
    let s = sqrt(h);
    let u = cbrtf((s - q) * 0.5) + cbrtf((-s - q) * 0.5);
    let t = clamp(u - kx, 0.0, 1.0);
    return length(d + (2.0 * a + b * t) * t) - r;
  } else {
    let z = sqrt(max(-p, 1e-12));
    let v = acos(clamp(q / (2.0 * p * z), -1.0, 1.0)) * 0.33333334;
    let m = cos(v);
    let n = sin(v) * 1.7320508;
    let t1 = clamp((m + m) * z - kx, 0.0, 1.0);
    let t2 = clamp((-n - m) * z - kx, 0.0, 1.0);
    let d1 = length(d + (2.0 * a + b * t1) * t1);
    let d2 = length(d + (2.0 * a + b * t2) * t2);
    return min(d1, d2) - r;
  }
}

fn closest_bezier_xy(px: f32, py: f32, bz: Bezier) -> vec2<f32> {
  let A = bz.A_r.xyz;
  let bb3 = bz.a_bb.w;
  if (bb3 < 1e-4) {
    let ba = bz.b_kk.xyz;
    let len2 = ba.x * ba.x + ba.y * ba.y + 1e-9;
    let h = clamp(((px - A.x) * ba.x + (py - A.y) * ba.y) / len2, 0.0, 1.0);
    let dx = (px - A.x) - ba.x * h;
    let dy = (py - A.y) - ba.y * h;
    return vec2<f32>(sqrt(dx * dx + dy * dy + 1e-9), A.z + ba.z * h);
  }
  let a = bz.a_bb.xyz;
  let b = bz.b_kk.xyz;
  let bb2 = b.x * b.x + b.y * b.y;
  if (bb2 < 1e-4) {
    let cxy = 2.0 * a.xy + b.xy;
    let len2 = dot(cxy, cxy) + 1e-9;
    let h = clamp(dot(vec2<f32>(px - A.x, py - A.y), cxy) / len2, 0.0, 1.0);
    let q = vec2<f32>(A.x - px, A.y - py) + (2.0 * a.xy + b.xy * h) * h;
    return vec2<f32>(length(q), A.z + (2.0 * a.z + b.z * h) * h);
  }
  let kk = 1.0 / bb2;
  let d2 = vec2<f32>(A.x - px, A.y - py);
  let kx = kk * dot(a.xy, b.xy);
  let ky = kk * (2.0 * dot(a.xy, a.xy) + dot(d2, b.xy)) * 0.33333334;
  let kz = kk * dot(d2, a.xy);
  let p = ky - kx * kx;
  let q = kx * (2.0 * kx * kx - 3.0 * ky) + kz;
  let h = q * q + 4.0 * p * p * p;

  var t: f32;
  var dist: f32;
  if (h >= 0.0) {
    let s = sqrt(h);
    let u = cbrtf((s - q) * 0.5) + cbrtf((-s - q) * 0.5);
    t = clamp(u - kx, 0.0, 1.0);
    dist = length(d2 + (2.0 * a.xy + b.xy * t) * t);
  } else {
    let z = sqrt(max(-p, 1e-12));
    let v = acos(clamp(q / (2.0 * p * z), -1.0, 1.0)) * 0.33333334;
    let m = cos(v);
    let n = sin(v) * 1.7320508;
    let t1 = clamp((m + m) * z - kx, 0.0, 1.0);
    let t2 = clamp((-n - m) * z - kx, 0.0, 1.0);
    let dd1 = length(d2 + (2.0 * a.xy + b.xy * t1) * t1);
    let dd2 = length(d2 + (2.0 * a.xy + b.xy * t2) * t2);
    if (dd1 <= dd2) { t = t1; dist = dd1; } else { t = t2; dist = dd2; }
  }
  return vec2<f32>(dist, A.z + (2.0 * a.z + b.z * t) * t);
}

fn map_sdf(p: vec3<f32>, chStart: u32, chCount: u32) -> f32 {
  var best: f32 = 1e9;
  let endCh = chStart + chCount;
  for (var c: u32 = chStart; c < endCh; c = c + 1u) {
    let ch = chunks[c];
    if (best < 1e8) {
      let bd2 = box_dist2(p, ch.bmin_start.xyz, ch.bmax_count.xyz);
      if (bd2 > best * best) { continue; }
    }
    let s = u32(ch.bmin_start.w);
    let cnt = u32(ch.bmax_count.w);
    let endBz = s + cnt;
    for (var i: u32 = s; i < endBz; i = i + 1u) {
      best = min(best, sd_bezier_3d(p, beziers[i]));
    }
  }
  return best;
}

fn calc_crossing(P: vec3<f32>, z_here: f32, chStart: u32, chCount: u32) -> vec3<f32> {
  var cast_sh: f32 = 0.0;
  var crease_sh: f32 = 0.0;
  var has_under: f32 = 0.0;
  let sh_off_y: f32 = 0.45;
  let endCh = chStart + chCount;

  for (var c: u32 = chStart; c < endCh; c = c + 1u) {
    let ch = chunks[c];
    if (P.x < ch.bmin_start.x - 24.0 || P.x > ch.bmax_count.x + 24.0 ||
        P.y < ch.bmin_start.y - 24.0 || P.y > ch.bmax_count.y + 24.0) {
      continue;
    }
    let s = u32(ch.bmin_start.w);
    let cnt = u32(ch.bmax_count.w);
    let endBz = s + cnt;
    for (var i: u32 = s; i < endBz; i = i + 1u) {
      let bz = beziers[i];
      let r = bz.A_r.w;
      let res = closest_bezier_xy(P.x, P.y, bz);
      let d_xy = res.x;
      let z_other = res.y;
      let dz = z_other - z_here;

      if (dz > 1.8) {
        let h_gate = smoothstep(1.8, 5.2, dz);
        let dist_c = max(0.0, d_xy - r);
        let cr = exp(-pow(dist_c / 3.2, 1.35)) * h_gate;
        crease_sh = max(crease_sh, cr);

        let res_s = closest_bezier_xy(P.x, P.y - sh_off_y, bz);
        let h_gate_s = smoothstep(1.8, 5.2, res_s.y - z_here);
        let dist_s = max(0.0, res_s.x - r);
        let cs = exp(-pow(dist_s / 9.2, 1.15)) * h_gate_s;
        cast_sh = max(cast_sh, cs);
      } else if (dz < -2.2 && d_xy < r + 1.0) {
        let u_w = smoothstep(r + 0.8, r - 0.3, d_xy) * smoothstep(2.2, 5.0, -dz);
        has_under = max(has_under, u_w);
      }
    }
  }
  return vec3<f32>(cast_sh, crease_sh, has_under);
}

@fragment
fn fs_toolbar_bake_shadow(in: BakeVSOut) -> @location(0) vec4<f32> {
  let tile = tiles[in.tileIdx];
  let chStart = u32(tile.info.x);
  let chCount = u32(tile.info.y);
  let p_fl = vec3<f32>(in.uv.x * 100.0, in.uv.y * 100.0, 0.0);
  let d_fl = map_sdf(p_fl, chStart, chCount);
  let enc = clamp(max(d_fl, 0.0) / 32.0, 0.0, 1.0);
  return vec4<f32>(enc, 0.0, 0.0, 1.0);
}

@compute @workgroup_size(64)
fn cs_toolbar_bake_verts(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= bakeParams.vert_count) { return; }
  let v = meshVerts[idx];
  let chStart = u32(v.cross_info.x);
  let chCount = u32(v.cross_info.y);
  let z_here = v.cross_info.z;
  let cr = calc_crossing(v.pos_z.xyz, z_here, chStart, chCount);
  meshVerts[idx].cross_info = vec4<f32>(cr.x, cr.y, cr.z, 0.0);
}
`;
