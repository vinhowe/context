// The foil, as the physics has it, in high dynamic range (bloomed and tone-mapped after: the other
// passes in this folder). Each point of foil is metal embossed with a diffraction grating: light
// from direction L leaves toward the eye V, in order m, at the wavelength the grating equation
// allows, (V + L) along the grating's vector = m * wavelength / pitch, and nothing along its
// grooves. So for each wavelength it solves for the one direction its light must come from, and
// asks the room how bright it is there; the zero order is the plain mirror. The room is fixed (an
// overhead softbox, a smaller light to the left, dim walls): only the card turns. The frame is
// cracked ice; over the picture, a faint grating and the site's icon, embossed; with no picture,
// the icon tiled on plain foil, three layers at different offsets each seen from its own angles.
struct U {
  size: vec2f, inset: f32, dpr: f32,
  art: vec4f,
  tilt: vec2f, gold: f32, norm: f32,
  margin: f32, artMode: f32, pad0: f32, pad1: f32,
};
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> spec: array<vec4f, 16>;
@group(0) @binding(2) var icon: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -3.0), vec2f(-1.0, 1.0), vec2f(3.0, 1.0));
  return vec4f(p[i], 0.0, 1.0);
}

fn hash2(p: vec2f) -> vec2f {
  let q = vec2f(dot(p, vec2f(127.1, 311.7)), dot(p, vec2f(269.5, 183.3)));
  return fract(sin(q) * 43758.5453);
}

// The nearest two cells of a jittered grid: the nearest's id, and both distances.
fn voronoi(p: vec2f) -> vec4f {
  let ip = floor(p);
  let fp = fract(p);
  var f1 = 8.0;
  var f2 = 8.0;
  var id = vec2f(0.0);
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let o = vec2f(f32(i), f32(j));
      let r = o + hash2(ip + o) - fp;
      let d = length(r);
      if (d < f1) { f2 = f1; f1 = d; id = ip + o; } else if (d < f2) { f2 = d; }
    }
  }
  return vec4f(id, f1, f2);
}

fn sdBox(p: vec2f, b: vec2f, r: f32) -> f32 {
  let q = abs(p) - b + vec2f(r);
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r;
}

// The card's turn, as CSS does it: rotateX(t.x) then rotateY(t.y); x right, y down, z toward you.
fn turn(t: vec2f) -> mat3x3f {
  let cx = cos(t.x); let sx = sin(t.x);
  let cy = cos(t.y); let sy = sin(t.y);
  let rx = mat3x3f(vec3f(1.0, 0.0, 0.0), vec3f(0.0, cx, sx), vec3f(0.0, -sx, cx));
  let ry = mat3x3f(vec3f(cy, 0.0, -sy), vec3f(0.0, 1.0, 0.0), vec3f(sy, 0.0, cy));
  return rx * ry;
}

// A rectangular light seen in direction L: soft at its edges.
// A rectangular light seen in direction L, its edge as soft as the surface is rough.
fn panel(L: vec3f, c: vec3f, right: vec3f, up: vec3f, hw: f32, hh: f32, power: f32, rough: f32) -> f32 {
  let d = dot(L, c);
  if (d <= 0.0) { return 0.0; }
  let p = L / d;
  let ex = 1.0 - smoothstep(hw - rough, hw + rough, abs(dot(p, right)));
  let ey = 1.0 - smoothstep(hh - rough, hh + rough, abs(dot(p, up)));
  return power * ex * ey;
}

// The room's lights: an overhead softbox (c1, across r1, up u1) and a smaller one to the left.
const c1 = vec3f(0.000000, -0.600000, 0.800000);
const r1 = vec3f(1.000000, 0.000000, 0.000000);
const u1 = vec3f(-0.000000, 0.800000, 0.600000);
const c2 = vec3f(-0.755689, -0.251896, 0.604551);
const r2 = vec3f(0.624695, -0.000000, 0.780869);
const u2 = vec3f(-0.196698, 0.967754, 0.157358);

// The room, in its own frame: how bright it is in direction L.
fn room(L: vec3f) -> f32 { return roomRough(L, 0.03); }
fn roomRough(L: vec3f, rough: f32) -> f32 {
  let walls = 0.02 + 0.03 * clamp(-L.y, 0.0, 1.0);
  return walls + panel(L, c1, r1, u1, 0.3, 0.14, 7.0, rough) + panel(L, c2, r2, u2, 0.12, 0.3, 3.0, rough);
}

// One point of foil, in the card's frame: its normal n, its grating's vector t, pitch d (nm),
// how much goes into the first order (eta) and how much is mirror (base). M turns it into the room.
fn shade(M: mat3x3f, V: vec3f, n: vec3f, t: vec3f, d: f32, eta: f32, base: f32) -> vec3f {
  let g = cross(n, t);
  let vt = dot(V, t);
  let vg = dot(V, g);
  var col = vec3f(room(M * reflect(-V, n)) * base);
  for (var m = 1; m <= 2; m++) {
    let em = select(eta * 0.2, eta, m == 1) * u.norm;
    for (var side = 0; side < 2; side++) {
      let sg = select(-1.0, 1.0, side == 1);
      for (var k = 0; k < 16; k++) {
        let lam = 400.0 + 18.75 * (f32(k) + 0.5);
        let lt = sg * f32(m) * lam / d - vt;
        let s = 1.0 - lt * lt - vg * vg;
        if (s > 0.0) {
          let L = lt * t - vg * g + sqrt(s) * n;
          col += spec[k].rgb * (room(M * L) * em);
        }
      }
    }
  }
  return col;
}

// The icon hologram: three layers of tiles, each showing from its own band of viewing angles. Over
// a picture (onPicture) only the icons, fainter; on its own, on a ground of plain foil.
fn iconHolo(M: mat3x3f, V: vec3f, lp: vec2f, onPicture: bool) -> vec3f {
  let up = vec3f(0.0, 0.0, 1.0);
  let tile = 34.0;
  var offs = array<vec2f, 3>(vec2f(0.0, 0.0), vec2f(0.5, 0.18), vec2f(0.22, 0.55));
  var aims = array<vec2f, 3>(vec2f(-0.11, -0.03), vec2f(0.0, 0.05), vec2f(0.11, -0.02));
  var grooves = array<f32, 3>(0.2, 1.25, 2.3);
  var col = vec3f(0.0);
  if (!onPicture) { col = shade(M, V, up, vec3f(cos(0.6), sin(0.6), 0.0), 1400.0, 0.08, 0.3); }
  let eta = select(0.6, 0.35, onPicture);
  var wsum = 0.0;
  var w = array<f32, 3>(0.0, 0.0, 0.0);
  for (var k = 0; k < 3; k++) {
    let dv = V.xy - aims[k];
    w[k] = exp(-dot(dv, dv) / (2.0 * 0.055 * 0.055));
    wsum += w[k];
  }
  for (var k = 0; k < 3; k++) {
    let q = fract(lp / tile + offs[k]);
    let uv = (q - 0.5) / 0.6 + 0.5;
    var a = 0.0;
    if (all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0))) {
      a = textureSampleLevel(icon, samp, uv, 0.0).a;
    }
    let seen = w[k] / max(wsum, 0.35);
    // Only where this layer shows (most of a tile is between the icon's lines).
    if (a * seen > 0.002) {
      let t = vec3f(cos(grooves[k]), sin(grooves[k]), 0.0);
      col += shade(M, V, up, t, 1050.0, eta, 0.0) * a * seen;
    }
  }
  return col;
}

@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let px = fc.xy / u.dpr - vec2f(u.margin);
  let c = u.size * 0.5;
  let card = sdBox(px - c, c, 16.0);
  if (card > 0.5) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  let M = turn(u.tilt);
  let Mt = transpose(M);
  let Pw = M * vec3f(px - c, 0.0);
  let V = normalize(Mt * (vec3f(0.0, 0.0, 900.0) - Pw));

  let frame = smoothstep(-0.75, 0.75, sdBox(px - c, c - vec2f(u.inset), 9.0));
  let ac = u.art.xy + u.art.zw * 0.5;
  let art = (1.0 - smoothstep(-0.75, 0.75, sdBox(px - ac, u.art.zw * 0.5, 6.0))) * (1.0 - frame);
  let up = vec3f(0.0, 0.0, 1.0);
  var col = vec3f(0.0);

  if (frame > 0.0) {
    // Cracked ice: facets, each tipped a little, its grooves its own way, its own pitch.
    let vc = voronoi(px / 7.0);
    let h = hash2(vc.xy);
    let tip = (hash2(vc.xy + 3.7) - 0.5) * 0.14;
    let n = normalize(vec3f(tip, 1.0));
    let th = h.x * 3.14159265;
    let t0 = vec3f(cos(th), sin(th), 0.0);
    let t = normalize(t0 - n * dot(t0, n));
    var f = shade(M, V, n, t, 850.0 + 650.0 * h.y, 0.55, 0.35);
    f *= mix(0.3, 1.0, smoothstep(0.0, 0.07, vc.w - vc.z));
    if (u.gold > 0.5) { f *= vec3f(1.0, 0.77, 0.4); }
    col += f * frame;
  }
  if (art > 0.0) {
    var f = vec3f(0.0);
    if (u.artMode > 0.5) {
      f = iconHolo(M, V, px - u.art.xy, false);
    } else {
      // Over a picture: one even grating, faint (the plastic's gloss is below, over the whole face),
      // and the site's icon, embossed in it.
      f = shade(M, V, up, vec3f(cos(0.3), sin(0.3), 0.0), 1150.0, 0.1, 0.0) + iconHolo(M, V, px - u.art.xy, true);
    }
    if (u.gold > 0.5) { f *= vec3f(1.0, 0.85, 0.55); }
    col += f * art;
  }
  // The laminate over the face: a soft mirror, faint head on and stronger toward grazing (Schlick).
  let cosv = clamp(V.z, 0.0, 1.0);
  let fres = 0.04 + 0.96 * pow(1.0 - cosv, 5.0);
  col += vec3f(roomRough(M * reflect(-V, up), 0.22) * fres) * (1.0 - frame);
  return vec4f(col, 1.0);
}
