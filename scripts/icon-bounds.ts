import type { IconDef } from "../packages/ui/src/icons/types.ts";

interface Point {
  readonly x: number;
  readonly y: number;
}

interface ArcParams {
  readonly start: Point;
  readonly end: Point;
  readonly rx: number;
  readonly ry: number;
  readonly phiDeg: number;
  readonly largeArc: number;
  readonly sweep: number;
}

interface PathState {
  readonly tokens: readonly string[];
  readonly pts: Point[];
  index: number;
  x: number;
  y: number;
  sx: number;
  sy: number;
  cpx: number;
  cpy: number;
  prevCmd: string;
}

interface IconBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly width: number;
  readonly height: number;
  readonly maxDim: number;
  readonly cx: number;
  readonly cy: number;
}

// Canonical half-stroke width in the 256x256 viewBox (strokeWidth=2 on 24px grid -> 21.3px / 2).
const HALF_STROKE = 10.65;

// Intentionally compact glyphs whose strokes span 58%..68% of the 256x256 box.
const COMPACT_ICONS = new Set([
  "arrow-up-right",
  "check",
  "corner-down-left",
  "corner-up-right",
  "ellipsis",
  "type",
  "x",
]);

// Right-pointing triangles intentionally shift their bounding box right for optical weight balance.
const MAX_CENTER_DRIFT_X: Readonly<Record<string, number>> = {
  play: 25,
};

function vectorAngle(u: Point, v: Point): number {
  const len = Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y);
  const ratio = len > 0 ? Math.max(-1, Math.min(1, (u.x * v.x + u.y * v.y) / len)) : 1;
  const angle = Math.acos(ratio);
  return u.x * v.y - u.y * v.x < 0 ? -angle : angle;
}

interface ArcBasis {
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
  readonly cosP: number;
  readonly sinP: number;
  readonly t1: number;
  readonly dt: number;
}

function buildArcBasis(p: ArcParams): ArcBasis {
  const phi = (p.phiDeg * Math.PI) / 180;
  const cosP = Math.cos(phi);
  const sinP = Math.sin(phi);
  const dx = (p.start.x - p.end.x) / 2;
  const dy = (p.start.y - p.end.y) / 2;
  const x1p = cosP * dx + sinP * dy;
  const y1p = -sinP * dx + cosP * dy;
  let rx = Math.abs(p.rx);
  let ry = Math.abs(p.ry);
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) {
    const scale = Math.sqrt(lam);
    rx *= scale;
    ry *= scale;
  }
  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const num = Math.max(0, rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p);
  const den = rx2 * y1p * y1p + ry2 * x1p * x1p;
  const coef = (p.largeArc === p.sweep ? -1 : 1) * Math.sqrt(den > 0 ? num / den : 0);
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const u = { x: (x1p - cxp) / rx, y: (y1p - cyp) / ry };
  const v = { x: (-x1p - cxp) / rx, y: (-y1p - cyp) / ry };
  let dt = vectorAngle(u, v);
  if (!p.sweep && dt > 0) dt -= 2 * Math.PI;
  if (p.sweep && dt < 0) dt += 2 * Math.PI;
  return {
    cx: cosP * cxp - sinP * cyp + (p.start.x + p.end.x) / 2,
    cy: sinP * cxp + cosP * cyp + (p.start.y + p.end.y) / 2,
    rx,
    ry,
    cosP,
    sinP,
    t1: vectorAngle({ x: 1, y: 0 }, u),
    dt,
  };
}

function sampleArc(p: ArcParams, out: Point[]): void {
  const degenerate = Math.abs(p.rx) < 1e-6 || Math.abs(p.ry) < 1e-6;
  const sameEnd = Math.abs(p.start.x - p.end.x) < 1e-6 && Math.abs(p.start.y - p.end.y) < 1e-6;
  if (degenerate || sameEnd) {
    out.push(p.end);
    return;
  }
  const b = buildArcBasis(p);
  for (let s = 1; s <= 16; s++) {
    const th = b.t1 + (b.dt * s) / 16;
    const ex = b.rx * Math.cos(th);
    const ey = b.ry * Math.sin(th);
    out.push({ x: b.cx + b.cosP * ex - b.sinP * ey, y: b.cy + b.sinP * ex + b.cosP * ey });
  }
}

function sampleCubic(pts: readonly [Point, Point, Point, Point], out: Point[]): void {
  const [p0, p1, p2, p3] = pts;
  for (let s = 1; s <= 12; s++) {
    const t = s / 12;
    const u = 1 - t;
    out.push({
      x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
    });
  }
}

function sampleQuad(pts: readonly [Point, Point, Point], out: Point[]): void {
  const [p0, p1, p2] = pts;
  for (let s = 1; s <= 10; s++) {
    const t = s / 10;
    const u = 1 - t;
    out.push({
      x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
      y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
    });
  }
}

function nextNum(s: PathState): number {
  return Number(s.tokens[s.index++] ?? 0);
}

function readPoint(s: PathState, rel: boolean): Point {
  const dx = nextNum(s);
  const dy = nextNum(s);
  return rel ? { x: s.x + dx, y: s.y + dy } : { x: dx, y: dy };
}

function moveOrLine(s: PathState, rel: boolean, setStart: boolean): void {
  const pt = readPoint(s, rel);
  s.x = pt.x;
  s.y = pt.y;
  if (setStart) {
    s.sx = pt.x;
    s.sy = pt.y;
  }
  s.pts.push(pt);
}

function reflectedControl(s: PathState): Point {
  return /[CcSs]/.test(s.prevCmd) ? { x: 2 * s.x - s.cpx, y: 2 * s.y - s.cpy } : { x: s.x, y: s.y };
}

function stepCubic(s: PathState, rel: boolean, smooth: boolean): void {
  const p1 = smooth ? reflectedControl(s) : readPoint(s, rel);
  const p2 = readPoint(s, rel);
  const p3 = readPoint(s, rel);
  sampleCubic([{ x: s.x, y: s.y }, p1, p2, p3], s.pts);
  s.cpx = p2.x;
  s.cpy = p2.y;
  s.x = p3.x;
  s.y = p3.y;
}

function stepQuad(s: PathState, rel: boolean): void {
  const p1 = readPoint(s, rel);
  const p2 = readPoint(s, rel);
  sampleQuad([{ x: s.x, y: s.y }, p1, p2], s.pts);
  s.cpx = p1.x;
  s.cpy = p1.y;
  s.x = p2.x;
  s.y = p2.y;
}

function stepArc(s: PathState, rel: boolean): void {
  const rx = nextNum(s);
  const ry = nextNum(s);
  const phiDeg = nextNum(s);
  const largeArc = nextNum(s);
  const sweep = nextNum(s);
  const end = readPoint(s, rel);
  sampleArc({ start: { x: s.x, y: s.y }, end, rx, ry, phiDeg, largeArc, sweep }, s.pts);
  s.x = end.x;
  s.y = end.y;
}

const COMMANDS: Readonly<Record<string, (s: PathState) => string>> = {
  M: (s) => (moveOrLine(s, false, true), "L"),
  m: (s) => (moveOrLine(s, true, true), "l"),
  L: (s) => (moveOrLine(s, false, false), "L"),
  l: (s) => (moveOrLine(s, true, false), "l"),
  H: (s) => ((s.x = nextNum(s)), s.pts.push({ x: s.x, y: s.y }), "H"),
  h: (s) => ((s.x += nextNum(s)), s.pts.push({ x: s.x, y: s.y }), "h"),
  V: (s) => ((s.y = nextNum(s)), s.pts.push({ x: s.x, y: s.y }), "V"),
  v: (s) => ((s.y += nextNum(s)), s.pts.push({ x: s.x, y: s.y }), "v"),
  C: (s) => (stepCubic(s, false, false), "C"),
  c: (s) => (stepCubic(s, true, false), "c"),
  S: (s) => (stepCubic(s, false, true), "S"),
  s: (s) => (stepCubic(s, true, true), "s"),
  Q: (s) => (stepQuad(s, false), "Q"),
  q: (s) => (stepQuad(s, true), "q"),
  A: (s) => (stepArc(s, false), "A"),
  a: (s) => (stepArc(s, true), "a"),
  Z: (s) => ((s.x = s.sx), (s.y = s.sy), "Z"),
  z: (s) => ((s.x = s.sx), (s.y = s.sy), "z"),
};

function samplePath(d: string): Point[] {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
  const state: PathState = { tokens, pts: [], index: 0, x: 0, y: 0, sx: 0, sy: 0, cpx: 0, cpy: 0, prevCmd: "" };
  let cmd = "";
  while (state.index < tokens.length) {
    const tok = tokens[state.index] ?? "";
    if (/^[a-zA-Z]$/.test(tok)) {
      cmd = tok;
      state.index++;
    }
    const handler = COMMANDS[cmd];
    if (!handler) {
      state.index++;
      continue;
    }
    const nextCmd = handler(state);
    state.prevCmd = cmd;
    cmd = nextCmd;
  }
  return state.pts;
}

function measureIconBounds(def: IconDef): IconBounds {
  let minX = 256;
  let maxX = 0;
  let minY = 256;
  let maxY = 0;
  const expand = (x: number, y: number, pad: number): void => {
    minX = Math.min(minX, x - pad);
    maxX = Math.max(maxX, x + pad);
    minY = Math.min(minY, y - pad);
    maxY = Math.max(maxY, y + pad);
  };
  for (const [d] of [...(def.strokes ?? []), ...(def.ribbons ?? [])]) {
    for (const pt of samplePath(d)) expand(pt.x, pt.y, HALF_STROKE);
  }
  for (const [cx, cy, r] of def.dots ?? []) expand(cx, cy, r);
  const width = Math.max(0, maxX - minX);
  const height = Math.max(0, maxY - minY);
  return {
    minX,
    maxX,
    minY,
    maxY,
    width,
    height,
    maxDim: Math.max(width, height),
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

function clipsViewBox(b: IconBounds): boolean {
  return b.minX < -4 || b.maxX > 260 || b.minY < -4 || b.maxY > 260;
}

function auditSingleIcon(name: string, def: IconDef): string[] {
  const b = measureIconBounds(def);
  if (b.maxDim <= 0) return [`${name}: empty geometry`];
  const out: string[] = [];
  if (clipsViewBox(b)) {
    out.push(
      `${name}: clips viewBox [${b.minX.toFixed(0)}..${b.maxX.toFixed(0)}, ${b.minY.toFixed(0)}..${b.maxY.toFixed(0)}]`,
    );
  }
  const minSpan = COMPACT_ICONS.has(name) ? 148 : 176;
  if (b.maxDim < minSpan) {
    out.push(`${name}: ink span ${b.maxDim.toFixed(0)}/256 (${Math.round(b.maxDim / 2.56)}%) below ${minSpan}px floor`);
  }
  const maxDx = MAX_CENTER_DRIFT_X[name] ?? 16;
  if (Math.abs(b.cx - 128) > maxDx || Math.abs(b.cy - 128) > 16) {
    out.push(`${name}: ink center (${b.cx.toFixed(1)}, ${b.cy.toFixed(1)}) drifts from (128, 128)`);
  }
  return out;
}

export function auditIconRegistry(icons: Readonly<Record<string, IconDef>>): string[] {
  const issues: string[] = [];
  for (const [name, def] of Object.entries(icons)) {
    issues.push(...auditSingleIcon(name, def));
  }
  return issues;
}
