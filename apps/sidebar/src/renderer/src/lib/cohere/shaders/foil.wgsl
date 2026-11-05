// The foil, as the physics has it, in high dynamic range (bloomed and tone-mapped after: the other
// passes in this folder). Each point of foil is metal embossed with a diffraction grating: light
// from direction L leaves toward the eye V, in order m, at the wavelength the grating equation
// allows, (V + L) along the grating's vector = m * wavelength / pitch, and nothing along its
// grooves. So for each wavelength it solves for the one direction its light must come from, and
// asks the room how bright it is there; the zero order is the plain mirror. The room is fixed (an
// overhead softbox, a smaller light to the left, dim walls): only the card turns. The frame is
// one of five patterns; over the picture, a faint grating and the site's icon, embossed; with no
// picture, the icon tiled on plain foil, three layers at different offsets each seen from its own
// angles. Every card's foil is its own (quirks.ts): its pattern and how it's cut, its metal, how
// much goes into colour, where it's centred, its glitter, a scratch or two, its bow, its grain (as
// the blur it gives the lights), and
// its laminate's film. The laminate is orange-peeled, and its gloss coloured by that thin film.
struct U {
  size: vec2f, inset: f32, dpr: f32,
  art: vec4f,
  tilt: vec2f, margin: f32, norm: f32,
  artMode: f32, pattern: f32, cell: f32, tipAmt: f32,
  bias: f32, spread: f32, pitchLo: f32, pitchHi: f32,
  tint: vec3f, eta: f32,
  center: vec2f, mirror: f32, scratches: f32,
  offset: vec2f, artAngle: f32, tile: f32,
  sparkle: f32, mat: f32, filmNm: f32, filmAmount: f32,
  bow: vec2f, grain: f32, pad3: f32,
  paper: vec4f,
  ink: vec4f,
  dye: array<vec4f, 4>,
  metal: array<vec4f, 4>,
  cells: vec4f,
};
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> spec: array<vec4f, 16>;
@group(0) @binding(2) var icon: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;
@group(0) @binding(4) var words: texture_2d<f32>;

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
  let k = max(q, vec2f(0.0));
  let k2 = k * k;
  return sqrt(sqrt(k2.x * k2.x + k2.y * k2.y)) + min(max(q.x, q.y), 0.0) - r;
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
// The point being drawn, in the room (CSS pixels, the card's centre at the origin), and how far
// the lights are along their directions: the softbox about 45 cm off, the other light 33 cm.
var<private> at: vec3f;
const FAR1 = 2400.0;
const FAR2 = 1800.0;
fn panel(L: vec3f, c: vec3f, right: vec3f, up: vec3f, hw: f32, hh: f32, power: f32, rough: f32, far: f32) -> f32 {
  let d = dot(L, c);
  if (d <= 0.0) { return 0.0; }
  let p = (at + L * ((far - dot(at, c)) / d)) / far - c;
  let ex = 1.0 - smoothstep(hw - rough, hw + rough, abs(dot(p, right)));
  let ey = 1.0 - smoothstep(hh - rough, hh + rough, abs(dot(p, up)));
  return power * ex * ey;
}

// Smooth value noise in [0, 1].
fn noise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let w = f * f * (3.0 - 2.0 * f);
  let a = hash2(i).x;
  let b = hash2(i + vec2f(1.0, 0.0)).x;
  let c = hash2(i + vec2f(0.0, 1.0)).x;
  let d = hash2(i + vec2f(1.0, 1.0)).x;
  return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

// The laminate's orange peel: a faint, irregular ripple in its height.
fn peel(p: vec2f) -> f32 { return noise(p / 3.2) * 0.65 + noise(p / 1.3 + 17.0) * 0.35; }

// The card's surface at px, as its normal: its bow (no card lies quite flat; u.bow, its slope at
// the edges, a curve through the middle), and, `ripple` deep, the laminate's orange peel on it.
fn surface(px: vec2f, ripple: f32) -> vec3f {
  let q = (px - u.size * 0.5) / (u.size * 0.5);
  var n = vec3f(u.bow * q, 1.0);
  if (ripple > 0.0) {
    let h = peel(px);
    n += vec3f(h - peel(px + vec2f(1.0, 0.0)), h - peel(px + vec2f(0.0, 1.0)), 0.0) * ripple;
  }
  return normalize(n);
}


// Thin-film interference in the laminate's coating (u.filmNm thick, varying a little across the
// card; index 1.5): light reflected off its top and off its bottom meets out of step by the path
// through it, so each wavelength is reflected as much as cos of that phase says; summed over the
// spectrum, white on average, coloured where the thickness and the angle favour some wavelengths.
fn film(V: vec3f, n: vec3f, px: vec2f) -> vec3f {
  let cosi = clamp(dot(V, n), 0.0, 1.0);
  let cost = sqrt(1.0 - (1.0 - cosi * cosi) / 2.25);
  let d = u.filmNm * (1.0 + 0.18 * (noise(px / 70.0) - 0.5));
  var c = vec3f(0.0);
  for (var k = 0; k < 16; k++) {
    let lam = 400.0 + 18.75 * (f32(k) + 0.5);
    c += spec[k].rgb * (0.5 + 0.5 * cos(12.566371 * 1.5 * d * cost / lam));
  }
  return c * u.norm * 2.0;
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
  return walls + panel(L, c1, r1, u1, 0.3, 0.14, 7.0, rough, FAR1) + panel(L, c2, r2, u2, 0.12, 0.3, 3.0, rough, FAR2);
}

// One point of foil, in the card's frame: its normal n, its grating's vector t, pitch d (nm),
// how much goes into the first order (eta) and how much is mirror (base). M turns it into the room.
var<private> jit: f32;
fn besselJ(m: i32, x: f32) -> f32 {
  let x2 = x * x;
  if (m == 0) { return 1.0 - x2 / 4.0 + x2 * x2 / 64.0 - x2 * x2 * x2 / 2304.0; }
  if (m == 1) { return x / 2.0 - x * x2 / 16.0 + x * x2 * x2 / 384.0; }
  return x2 / 8.0 - x2 * x2 / 96.0 + x2 * x2 * x2 / 3072.0;
}
// The share of wavelength k going into order m, against the first order's at 550 nm.
fn orderAt(m: i32, k: i32) -> f32 {
  let lam = 400.0 + 18.75 * (f32(k) + 0.5);
  let j = besselJ(m, 6.2831853 * u.ink.w / lam);
  let r = besselJ(select(1, 0, m == 0), 6.2831853 * u.ink.w / 550.0);
  return j * j / (r * r);
}

// How far light goes through the lacquer, in its thicknesses, entering or leaving at cos c.
fn across(c: f32) -> f32 { return 1.0 / sqrt(1.0 - (1.0 - c * c) / 2.25); }
fn dyeAt(k: i32, path: f32) -> f32 { return pow(u.dye[k / 4][k % 4], path); }
// The metal under the lacquer, as metals reflect: each wavelength its own share head on (u.metal:
// silver, aluminium, gold or copper, as measured), going to all of it toward grazing (Schlick), at
// cos c inside the lacquer.
fn metalAt(k: i32, c: f32) -> f32 {
  let f0 = u.metal[k / 4][k % 4];
  return f0 + (1.0 - f0) * pow(1.0 - clamp(c, 0.0, 1.0), 5.0);
}
// White light off the metal, through `path` thicknesses of the lacquer, at cos c: its colour.
fn through(path: f32, c: f32, order: i32) -> vec3f {
  var col = vec3f(0.0);
  for (var k = 0; k < 16; k++) {
    let share = select(1.0, orderAt(0, k), order == 0);
    col += spec[k].rgb * dyeAt(k, path) * metalAt(k, c) * share;
  }
  return col * u.norm;
}

fn shade(M: mat3x3f, V: vec3f, n: vec3f, t0: vec3f, d: f32, eta: f32, base: f32) -> vec3f {
  let t = normalize(t0 - n * dot(t0, n));
  let g = cross(n, t);
  let vt = dot(V, t);
  let vg = dot(V, g);
  // The foil's grain, far finer than a pixel, as what it does at this distance: it blurs the
  // room's lights a little in the foil, each card's foil by its own (u.grain).
  let out = across(clamp(dot(V, n), 0.0, 1.0));
  var col = roomRough(M * reflect(-V, n), u.grain) * base * through(2.0 * out, 1.0 / out, 0);
  for (var m = 1; m <= 2; m++) {
    let em = eta * u.norm;
    for (var side = 0; side < 2; side++) {
      let sg = select(-1.0, 1.0, side == 1);
      for (var k = 0; k < 16; k++) {
        let lam = 400.0 + 18.75 * (f32(k) + jit);
        let lt = sg * f32(m) * lam / d - vt;
        let s = 1.0 - lt * lt - vg * vg;
        if (s > 0.0) {
          let L = lt * t - vg * g + sqrt(s) * n;
          col += spec[k].rgb * (roomRough(M * L, u.grain) * em * dyeAt(k, out + across(sqrt(s))) * metalAt(k, 1.0 / out) * orderAt(m, k));
        }
      }
    }
  }
  return col;
}

// The icon hologram: three layers of tiles, each showing from its own band of viewing angles. Over
// a picture (onPicture) only the icons, fainter; on its own, on a ground of plain foil.
fn iconHolo(M: mat3x3f, V: vec3f, px: vec2f, lp: vec2f, onPicture: bool) -> vec3f {
  let up = surface(px, 0.0);
  let tile = u.tile;
  var offs = array<vec2f, 3>(vec2f(0.0, 0.0), vec2f(0.5, 0.18), vec2f(0.22, 0.55));
  var aims = array<vec2f, 3>(vec2f(-0.11, -0.03), vec2f(0.0, 0.05), vec2f(0.11, -0.02));
  var grooves = array<f32, 3>(0.2, 1.25, 2.3);
  var col = vec3f(0.0);
  // With no picture, the ground is the card's own pattern (its rays, its glitter), a little dimmer.
  if (!onPicture) { col = frameFoil(M, V, px) * 0.6; }
  let eta = select(0.6, 0.35, onPicture);
  var wsum = 0.0;
  var w = array<f32, 3>(0.0, 0.0, 0.0);
  for (var k = 0; k < 3; k++) {
    let dv = V.xy - aims[k];
    w[k] = exp(-dot(dv, dv) / (2.0 * 0.055 * 0.055));
    wsum += w[k];
  }
  for (var k = 0; k < 3; k++) {
    let q = fract((lp + u.offset) / tile + offs[k]);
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

// The frame's foil, by the card's pattern: 0 cracked ice (facets, each its own way, meeting with no
// line between: a facet's edge is only where the light it sends changes), 1 a linear rainbow
// (grooves one way, slowly wandering), 2 rings (grooves round a centre), 3 a starburst
// (grooves out from it), 4 cosmos (a plain grating under thick glitter).
fn frameFoil(M: mat3x3f, V: vec3f, px: vec2f) -> vec3f {
  let q = px + u.offset;
  let r = px - u.center;
  let p = i32(u.pattern + 0.5);
  var n = surface(px, 0.0);
  var th = u.bias;
  var pitch = mix(u.pitchLo, u.pitchHi, 0.5);
  var seam = 1.0;
  if (p == 0) {
    let vc = voronoi(q / u.cell);
    let h = hash2(vc.xy);
    th = u.bias + (h.x - 0.5) * 3.14159265 * u.spread;
    pitch = mix(u.pitchLo, u.pitchHi, h.y);
    n = normalize(surface(px, 0.0) + vec3f((hash2(vc.xy + 3.7) - 0.5) * u.tipAmt, 0.0));
  } else if (p == 1) {
    th = u.bias + 0.5 * u.spread * sin(q.x * 0.013 + q.y * 0.009);
    pitch = mix(u.pitchLo, u.pitchHi, 0.5 + 0.5 * sin(q.y * 0.021));
  } else if (p == 2) {
    th = atan2(r.y, r.x);
    pitch = mix(u.pitchLo, u.pitchHi, 0.5 + 0.5 * sin(length(r) * 0.08));
  } else if (p == 3) {
    // Rays: the circle cut into wedges, each its own groove angle and pitch, dark between.
    let rays = 18.0 + floor(u.spread * 30.0);
    let a = atan2(r.y, r.x) / 6.2831853 * rays + u.offset.x;
    let k = floor(a);
    let h = hash2(vec2f(k, u.offset.y));
    th = atan2(r.y, r.x) + 1.5707963 + (h.x - 0.5) * 0.9;
    pitch = mix(u.pitchLo, u.pitchHi, h.y);
    seam = mix(0.15, 1.0, smoothstep(0.0, 0.12, min(fract(a), 1.0 - fract(a))));
  } else if (p == 4) {
    // Cosmos: a dark mirror under the glitter, its grating faint.
    seam = 0.35;
  }
  let dots = voronoi(q / u.cells.x);
  let cell = dots.xy;
  let hc = hash2(cell + 71.0);
  let hd = hash2(cell + 13.0);
  th += (hc.x - 0.5) * u.cells.y;
  pitch *= 1.0 + (hc.y - 0.5) * u.cells.z;
  n = normalize(n + vec3f((hd - 0.5) * u.cells.w, 0.0));
  let t0 = vec3f(cos(th), sin(th), 0.0);
  let t = normalize(t0 - n * dot(t0, n));
  return shade(M, V, n, t, pitch, u.eta, u.mirror) * seam * u.tint + glitter(M, V, q, u.sparkle) + speck(M, V, px, dots);
}

// SHINE: polished, and smaller than a pixel, so as bright as its mirror is, packed into a point.
const SPECKS = 0.05;
const SHINE = 30.0;
fn speck(M: mat3x3f, V: vec3f, px: vec2f, dots: vec4f) -> vec3f {
  let h = hash2(dots.xy + 29.0);
  if (h.x > SPECKS || dots.z > 0.5) { return vec3f(0.0); }
  let nf = normalize(surface(px, 0.0) + vec3f((hash2(dots.xy + 41.0) - 0.5) * 1.0, 0.0));
  let s = roomRough(M * reflect(-V, nf), 0.015) * SHINE;
  let c = clamp(dot(V, nf), 0.0, 1.0);
  return s * through(2.0 * across(c), 1.0 / across(c), -1) * (1.0 - smoothstep(0.3, 0.5, dots.z));
}

// Glitter: flakes (a share of them lit, `amount`), each tipped its own way, flashing a colour of
// the spectrum when it mirrors one of the room's lights to the eye; and, where there's a lot (cosmos),
// a sparser scatter of bigger ones, the stars.
fn flakes(M: mat3x3f, V: vec3f, q: vec2f, size: f32, amount: f32, sharp: f32) -> vec3f {
  let fl = voronoi(q / size);
  let h = hash2(fl.xy + 9.1);
  if (h.x < 1.0 - amount || fl.z > 0.42) { return vec3f(0.0); }
  let nf = normalize(surface(q - u.offset, 0.0) + vec3f((hash2(fl.xy + 17.0) - 0.5) * 0.9, 0.0));
  let Mt = transpose(M);
  let s = pow(max(dot(reflect(-(Mt * normalize(c1 * FAR1 - at)), nf), V), 0.0), sharp) * 6.0 + pow(max(dot(reflect(-(Mt * normalize(c2 * FAR2 - at)), nf), V), 0.0), sharp) * 3.0;
  let c = spec[u32(h.y * 15.99)].rgb;
  return s * mix(vec3f(1.0), c / max(max(c.r, c.g), max(c.b, 1e-3)), 0.65) * through(2.0 * across(clamp(dot(V, nf), 0.0, 1.0)), 1.0 / across(clamp(dot(V, nf), 0.0, 1.0)), -1);
}

fn glitter(M: mat3x3f, V: vec3f, q: vec2f, amount: f32) -> vec3f {
  if (amount <= 0.0) { return vec3f(0.0); }
  var g = flakes(M, V, q, 3.4, amount, 160.0);
  if (amount > 0.3) { g += flakes(M, V, q + vec2f(37.0, 11.0), 8.0, 0.28, 90.0) * 1.6; }
  return g;
}

// A scratch or two in the laminate: thin lines whose walls face across them, so each glints along
// its length when one wall mirrors a light to the eye, and is dark otherwise.
fn scratches(M: mat3x3f, V: vec3f, px: vec2f) -> vec3f {
  var col = vec3f(0.0);
  for (var i = 0; i < 3; i++) {
    if (f32(i) >= u.scratches) { break; }
    let h = hash2(vec2f(f32(i) * 7.3 + 1.0, u.offset.x));
    let g = hash2(vec2f(f32(i) * 3.1 + 2.0, u.offset.y));
    let a = h * u.size;
    let dir = vec2f(cos(g.x * 6.2831853), sin(g.x * 6.2831853));
    let len = 40.0 + 140.0 * g.y;
    let rel = px - a;
    let d = length(rel - dir * clamp(dot(rel, dir), 0.0, len));
    if (d < 0.9) {
      let across = vec2f(-dir.y, dir.x) * 0.95;
      let n = surface(px, 0.0);
      let w1 = room(M * reflect(-V, normalize(n + vec3f(across, 0.0))));
      let w2 = room(M * reflect(-V, normalize(n + vec3f(-across, 0.0))));
      col += vec3f(max(w1, w2) * 0.22 * (1.0 - d / 0.9));
    }
  }
  return col;
}

// The ink as printed on a can: it swells as it's laid, evenly all round, so the strokes are a
// little fatter, the corners rounded and the counters a little smaller, its edge still clean. From
// the words' coverage (white on black), blurred over a small disc and cut lower than half.
fn inkAt(px: vec2f) -> f32 {
  let uv = px / u.size;
  var soft = textureSampleLevel(words, samp, uv, 0.0).r;
  for (var k = 0; k < 12; k++) {
    let a = f32(k) * 0.5235988;
    let d = vec2f(cos(a), sin(a)) / u.size;
    soft += textureSampleLevel(words, samp, uv + d * 0.7, 0.0).r;
    soft += textureSampleLevel(words, samp, uv + d * 1.4, 0.0).r * 0.6;
  }
  soft /= 1.0 + 12.0 * 1.6;
  return smoothstep(0.2, 0.38, soft);
}

// How much light reaches a point facing nw, from the room: each light by its power and size, as far
// as it is from this point (nearer, brighter, and from its own direction), and the walls all round.
fn lit(nw: vec3f) -> f32 {
  let t1 = c1 * FAR1 - at;
  let t2 = c2 * FAR2 - at;
  let d1 = length(t1);
  let d2 = length(t2);
  let e1 = 1.18 * max(dot(nw, t1 / d1), 0.0) * dot(t1 / d1, c1) * (FAR1 * FAR1) / (d1 * d1);
  let e2 = 0.43 * max(dot(nw, t2 / d2), 0.0) * dot(t2 / d2, c2) * (FAR2 * FAR2) / (d2 * d2);
  return (e1 + e2 + 0.11) * 0.3183099;
}

// The face, as Context's cards are inside their foil: all the card's dark body colour (u.paper),
// matte; and on it the words in metallic ink, a light tint of that colour (u.ink): raised a little
// (its height the ink's coverage, so its edges slope and catch the light, and it shades the board
// just below it, the lamp being above), its flakes partly a matte light colour and partly a
// coloured mirror (Schlick), the mirror as deep as the foil's (u.pad3). The print is exposed as
// Context shows its card's colours under the foil (u.paper.w), the light it reflects as Context's.
fn printed(M: mat3x3f, V: vec3f, px: vec2f, n: vec3f) -> vec3f {
  let ink = inkAt(px);
  let e = 0.6;
  let slope = vec2f(inkAt(px + vec2f(e, 0.0)) - inkAt(px - vec2f(e, 0.0)), inkAt(px + vec2f(0.0, e)) - inkAt(px - vec2f(0.0, e)));
  let raised = normalize(n - vec3f(slope * 0.7, 0.0));
  let below = 1.0 - 0.45 * inkAt(px - vec2f(0.4, 1.1)) * (1.0 - ink);
  let board = u.paper.rgb * lit(M * n) * below * u.paper.w;
  let f = u.ink.rgb + (1.0 - u.ink.rgb) * pow(1.0 - clamp(dot(V, raised), 0.0, 1.0), 5.0);
  let sheen = roomRough(M * reflect(-V, raised), 0.14) * f * u.pad3;
  let face = u.ink.rgb * 0.55 * lit(M * raised) * u.paper.w + sheen * 0.6;
  return mix(board, face, ink);
}

// The foil pass's two targets: the light Context's foil and laminate send (bloomed and spiked
// after, as Context has it) and the print under them (not).
struct Out { @location(0) scene: vec4f, @location(1) print: vec4f };

@fragment fn fs(@builtin(position) fc: vec4f) -> Out {
  let px = fc.xy / u.dpr - vec2f(u.margin);
  let c = u.size * 0.5;
  let card = sdBox(px - c, c, 28.0);
  if (card > 0.5) { return Out(vec4f(0.0, 0.0, 0.0, 1.0), vec4f(0.0)); }
  let M = turn(u.tilt);
  let Mt = transpose(M);
  let Pw = M * vec3f(px - c, 0.0);
  at = Pw;
  jit = hash2(fc.xy).x;
  let V = normalize(Mt * (vec3f(0.0, 0.0, 900.0) - Pw));

  let frame = smoothstep(-0.75, 0.75, sdBox(px - c, c - vec2f(u.inset), 18.0));
  let ac = u.art.xy + u.art.zw * 0.5;
  let art = (1.0 - smoothstep(-0.75, 0.75, sdBox(px - ac, u.art.zw * 0.5, 6.0))) * (1.0 - frame);
  let up = surface(px, 0.0);
  var col = vec3f(0.0);

  if (frame > 0.0) { col += frameFoil(M, V, px) * frame * u.pad3; }
  if (art > 0.0) {
    var f = vec3f(0.0);
    if (u.artMode > 0.5) {
      f = iconHolo(M, V, px, px - u.art.xy, false);
    } else {
      // Over a picture: one even grating, faint (the plastic's gloss is below, over the whole face).
      // With a mat (u.mat wide), the picture is inset, the band round it the card's own foil. And
      // over all of it, picture and mat, the site's icon, tiled, embossed.
      f = shade(M, V, up, vec3f(cos(u.artAngle), sin(u.artAngle), 0.0), 1150.0, 0.1, 0.0);
      if (u.mat > 0.0) {
        let band = smoothstep(-0.75, 0.75, sdBox(px - ac, u.art.zw * 0.5 - vec2f(u.mat), 2.0));
        f = mix(f, frameFoil(M, V, px), band);
      }
      f += iconHolo(M, V, px, px - u.art.xy, true);
    }
    col += f * mix(vec3f(1.0), u.tint, 0.6) * art;
  }
  let print = printed(M, V, px, up) * (1.0 - frame);
  // The laminate over the face: a soft mirror, faint head on and stronger toward grazing (Schlick).
  // Its surface bowed and orange-peeled, its gloss coloured by the coating's thin film.
  let skin = surface(px, 0.015);
  let cosv = clamp(dot(V, skin), 0.0, 1.0);
  let fres = 0.04 + 0.96 * pow(1.0 - cosv, 5.0);
  let sheen = mix(vec3f(1.0), film(V, skin, px), u.filmAmount * 0.35);
  col += roomRough(M * reflect(-V, skin), 0.035) * fres * sheen * (1.0 - frame);
  col += scratches(M, V, px);
  return Out(vec4f(max(col, vec3f(0.0)), 1.0), vec4f(max(print, vec3f(0.0)), 1.0));
}
