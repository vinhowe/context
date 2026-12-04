export type SvgPoint = readonly [number, number];

export interface SvgSubpath {
  readonly pts: SvgPoint[];
  closed: boolean;
}

export interface ParseSvgPathOptions {
  readonly minPointDist?: number;
  readonly strict?: boolean;
}

interface PathState {
  readonly tokens: readonly string[];
  readonly minPointDist: number;
  readonly strict: boolean;
  idx: number;
  x: number;
  y: number;
  sx: number;
  sy: number;
  cpx: number;
  cpy: number;
  prevCmd: string;
  current: SvgSubpath | null;
  readonly subpaths: SvgSubpath[];
}

function tokenizeSvgPath(d: string): string[] {
  const tokens: string[] = [];
  const re = /([a-zA-Z])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  for (const match of d.matchAll(re)) tokens.push(match[0]);
  return tokens;
}

function pushPoint(s: PathState, pt: SvgPoint): void {
  if (!s.current) {
    s.current = { pts: [pt], closed: false };
    s.subpaths.push(s.current);
    return;
  }
  const last = s.current.pts[s.current.pts.length - 1];
  if (last && s.minPointDist > 0 && Math.hypot(pt[0] - last[0], pt[1] - last[1]) < s.minPointDist) return;
  s.current.pts.push(pt);
}

function appendCubic(s: PathState, pts: readonly [SvgPoint, SvgPoint, SvgPoint, SvgPoint]): void {
  const [p0, p1, p2, p3] = pts;
  const steps = 10;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    pushPoint(s, [
      mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0],
      mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
}

function appendQuad(s: PathState, pts: readonly [SvgPoint, SvgPoint, SvgPoint]): void {
  const [p0, p1, p2] = pts;
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    pushPoint(s, [
      mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0],
      mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1],
    ]);
  }
}

function vectorAngle(u: SvgPoint, v: SvgPoint): number {
  const sign = u[0] * v[1] - u[1] * v[0] < 0 ? -1 : 1;
  const dot = (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1]) || 1);
  return sign * Math.acos(Math.max(-1, Math.min(1, dot)));
}

function scaleRadii(rx: number, ry: number, x1p: number, y1p: number): SvgPoint {
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda <= 1) return [rx, ry];
  const sc = Math.sqrt(lambda);
  return [rx * sc, ry * sc];
}

function normalizeArcDelta(dTheta: number, sweep: number): number {
  if (sweep === 0 && dTheta > 0) return dTheta - Math.PI * 2;
  if (sweep === 1 && dTheta < 0) return dTheta + Math.PI * 2;
  return dTheta;
}

function computeArcCenter(
  endpoints: readonly [SvgPoint, SvgPoint],
  radii: SvgPoint,
  flags: readonly [number, number, number],
): { cx: number; cy: number; rx: number; ry: number; theta1: number; dTheta: number; phi: number } | null {
  const [from, to] = endpoints;
  const rawRx = Math.abs(radii[0]);
  const rawRy = Math.abs(radii[1]);
  if (rawRx < 1e-6 || rawRy < 1e-6 || Math.hypot(from[0] - to[0], from[1] - to[1]) < 1e-6) return null;
  const phi = (flags[0] * Math.PI) / 180;
  const [cosP, sinP] = [Math.cos(phi), Math.sin(phi)];
  const [dx2, dy2] = [(from[0] - to[0]) * 0.5, (from[1] - to[1]) * 0.5];
  const x1p = cosP * dx2 + sinP * dy2;
  const y1p = -sinP * dx2 + cosP * dy2;
  const [rx, ry] = scaleRadii(rawRx, rawRy, x1p, y1p);
  const num = Math.max(0, rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p);
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p || 1;
  const coef = (flags[1] === flags[2] ? -1 : 1) * Math.sqrt(num / den);
  const [cxp, cyp] = [(coef * rx * y1p) / ry, (-coef * ry * x1p) / rx];
  const cx = cosP * cxp - sinP * cyp + (from[0] + to[0]) * 0.5;
  const cy = sinP * cxp + cosP * cyp + (from[1] + to[1]) * 0.5;
  const u: SvgPoint = [(x1p - cxp) / rx, (y1p - cyp) / ry];
  const v: SvgPoint = [(-x1p - cxp) / rx, (-y1p - cyp) / ry];
  return {
    cx,
    cy,
    rx,
    ry,
    theta1: vectorAngle([1, 0], u),
    dTheta: normalizeArcDelta(vectorAngle(u, v), flags[2]),
    phi,
  };
}

function appendArc(
  s: PathState,
  endpoints: readonly [SvgPoint, SvgPoint],
  radii: SvgPoint,
  flags: readonly [number, number, number],
): void {
  const arc = computeArcCenter(endpoints, radii, flags);
  if (!arc) {
    pushPoint(s, endpoints[1]);
    return;
  }
  const steps = Math.max(4, Math.ceil(Math.abs(arc.dTheta) / (Math.PI / 12)));
  const [cosP, sinP] = [Math.cos(arc.phi), Math.sin(arc.phi)];
  for (let i = 1; i <= steps; i++) {
    const theta = arc.theta1 + (arc.dTheta * i) / steps;
    const [ex, ey] = [arc.rx * Math.cos(theta), arc.ry * Math.sin(theta)];
    pushPoint(s, [cosP * ex - sinP * ey + arc.cx, sinP * ex + cosP * ey + arc.cy]);
  }
}

function readNum(s: PathState): number {
  const raw = s.tokens[s.idx++];
  if (raw === undefined) {
    if (s.strict) throw new Error("Unexpected end of SVG path");
    return 0;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    if (s.strict) throw new Error(`Invalid SVG number token: ${raw}`);
    return 0;
  }
  return n;
}

function reflectedControl(s: PathState): SvgPoint {
  return /[CcSs]/.test(s.prevCmd) ? [2 * s.x - s.cpx, 2 * s.y - s.cpy] : [s.x, s.y];
}

function stepCubic(s: PathState, origin: SvgPoint, smooth: boolean): void {
  const [ox, oy] = origin;
  const p1: SvgPoint = smooth ? reflectedControl(s) : [ox + readNum(s), oy + readNum(s)];
  const p2: SvgPoint = [ox + readNum(s), oy + readNum(s)];
  const p3: SvgPoint = [ox + readNum(s), oy + readNum(s)];
  appendCubic(s, [[s.x, s.y], p1, p2, p3]);
  [s.cpx, s.cpy] = p2;
  [s.x, s.y] = p3;
}

type PathStepFn = (s: PathState, origin: SvgPoint) => void;

const PATH_STEPS: Readonly<Record<string, PathStepFn>> = {
  M(s, [ox, oy]) {
    s.x = ox + readNum(s);
    s.y = oy + readNum(s);
    s.sx = s.x;
    s.sy = s.y;
    s.current = { pts: [[s.x, s.y]], closed: false };
    s.subpaths.push(s.current);
  },
  L(s, [ox, oy]) {
    const to: SvgPoint = [ox + readNum(s), oy + readNum(s)];
    pushPoint(s, to);
    [s.x, s.y] = to;
  },
  H(s, [ox]) {
    s.x = ox + readNum(s);
    pushPoint(s, [s.x, s.y]);
  },
  V(s, [, oy]) {
    s.y = oy + readNum(s);
    pushPoint(s, [s.x, s.y]);
  },
  C(s, origin) {
    stepCubic(s, origin, false);
  },
  S(s, origin) {
    stepCubic(s, origin, true);
  },
  Q(s, [ox, oy]) {
    const p1: SvgPoint = [ox + readNum(s), oy + readNum(s)];
    const p2: SvgPoint = [ox + readNum(s), oy + readNum(s)];
    appendQuad(s, [[s.x, s.y], p1, p2]);
    [s.cpx, s.cpy] = p1;
    [s.x, s.y] = p2;
  },
  A(s, [ox, oy]) {
    const radii: SvgPoint = [readNum(s), readNum(s)];
    const flags: [number, number, number] = [readNum(s), readNum(s), readNum(s)];
    const to: SvgPoint = [ox + readNum(s), oy + readNum(s)];
    appendArc(s, [[s.x, s.y], to], radii, flags);
    [s.x, s.y] = to;
  },
  Z(s) {
    if (s.current) s.current.closed = true;
    [s.x, s.y] = [s.sx, s.sy];
  },
};

function stepPathCommand(cmd: string, s: PathState): boolean {
  const step = PATH_STEPS[cmd.toUpperCase()];
  if (!step) {
    if (s.strict) throw new Error(`Unsupported SVG path command: ${cmd}`);
    s.idx++;
    return false;
  }
  step(s, cmd === cmd.toLowerCase() ? [s.x, s.y] : [0, 0]);
  s.prevCmd = cmd;
  return true;
}

const IMPLICIT_FOLLOWUP: Readonly<Record<string, string>> = { M: "L", m: "l" };

function createPathState(d: string, opts: ParseSvgPathOptions): PathState {
  return {
    tokens: tokenizeSvgPath(d),
    minPointDist: opts.minPointDist ?? 0.05,
    strict: opts.strict ?? true,
    idx: 0,
    x: 0,
    y: 0,
    sx: 0,
    sy: 0,
    cpx: 0,
    cpy: 0,
    prevCmd: "",
    current: null,
    subpaths: [],
  };
}

/** Parse and tessellate an SVG path `d` string into sampled polylines per subpath. */
export function parseSvgSubpaths(d: string, opts: ParseSvgPathOptions = {}): SvgSubpath[] {
  const s = createPathState(d, opts);
  let cmd = "";
  while (s.idx < s.tokens.length) {
    const tok = s.tokens[s.idx] ?? "";
    if (/^[a-zA-Z]$/.test(tok)) {
      cmd = tok;
      s.idx++;
      if (cmd.toUpperCase() === "Z") stepPathCommand(cmd, s);
      continue;
    }
    if (stepPathCommand(cmd, s)) cmd = IMPLICIT_FOLLOWUP[cmd] ?? cmd;
  }
  return s.subpaths;
}
