export type SvgPoint = readonly [number, number];

export interface SvgSubpath {
  readonly pts: SvgPoint[];
  closed: boolean;
}

export interface ParseSvgPathOptions {
  readonly minPointDist?: number;
  readonly strict?: boolean;
}

export type SvgPathOp =
  | { readonly op: "M"; readonly x: number; readonly y: number }
  | { readonly op: "L"; readonly x: number; readonly y: number }
  | {
      readonly op: "C";
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
      readonly x: number;
      readonly y: number;
    }
  | { readonly op: "Z" };

interface WalkSink {
  moveTo(pt: SvgPoint): void;
  lineTo(pt: SvgPoint): void;
  cubicTo(pts: readonly [SvgPoint, SvgPoint, SvgPoint, SvgPoint]): void;
  quadTo(pts: readonly [SvgPoint, SvgPoint, SvgPoint]): void;
  arcTo(endpoints: readonly [SvgPoint, SvgPoint], radii: SvgPoint, flags: readonly [number, number, number]): void;
  close(): void;
}

interface WalkState {
  readonly tokens: string[];
  readonly strict: boolean;
  readonly sink: WalkSink;
  idx: number;
  x: number;
  y: number;
  sx: number;
  sy: number;
  cpx: number;
  cpy: number;
  qpx: number;
  qpy: number;
  prevCmd: string;
}

function tokenizeSvgPath(d: string): string[] {
  const tokens: string[] = [];
  const re = /([a-zA-Z])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  for (const match of d.matchAll(re)) tokens.push(match[0]);
  return tokens;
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

function readNum(s: WalkState): number {
  const raw = s.tokens[s.idx++];
  const n = raw === undefined ? Number.NaN : Number(raw);
  if (!Number.isFinite(n)) {
    if (s.strict)
      throw new Error(raw === undefined ? "Unexpected end of SVG path" : `Invalid SVG number token: ${raw}`);
    return 0;
  }
  return n;
}

function readFlag(s: WalkState): number {
  const raw = s.tokens[s.idx++];
  if (raw === "0" || raw === "1") return Number(raw);
  if (raw && /^[01]/.test(raw)) {
    s.tokens.splice(s.idx, 0, raw.slice(1));
    return Number(raw[0]);
  }
  if (s.strict) throw new Error(`Invalid SVG arc flag token: ${String(raw)}`);
  return 0;
}

function stepCubic(s: WalkState, origin: SvgPoint, smooth: boolean): void {
  const [ox, oy] = origin;
  const p1: SvgPoint = smooth
    ? /[CcSs]/.test(s.prevCmd)
      ? [2 * s.x - s.cpx, 2 * s.y - s.cpy]
      : [s.x, s.y]
    : [ox + readNum(s), oy + readNum(s)];
  const p2: SvgPoint = [ox + readNum(s), oy + readNum(s)];
  const p3: SvgPoint = [ox + readNum(s), oy + readNum(s)];
  s.sink.cubicTo([[s.x, s.y], p1, p2, p3]);
  [s.cpx, s.cpy, s.x, s.y] = [p2[0], p2[1], p3[0], p3[1]];
}

function stepQuad(s: WalkState, origin: SvgPoint, smooth: boolean): void {
  const [ox, oy] = origin;
  const p1: SvgPoint = smooth
    ? /[QqTt]/.test(s.prevCmd)
      ? [2 * s.x - s.qpx, 2 * s.y - s.qpy]
      : [s.x, s.y]
    : [ox + readNum(s), oy + readNum(s)];
  const p2: SvgPoint = [ox + readNum(s), oy + readNum(s)];
  s.sink.quadTo([[s.x, s.y], p1, p2]);
  [s.qpx, s.qpy, s.x, s.y] = [p1[0], p1[1], p2[0], p2[1]];
}

type WalkStepFn = (s: WalkState, origin: SvgPoint) => void;

const WALK_STEPS: Readonly<Record<string, WalkStepFn>> = {
  M(s, [ox, oy]) {
    [s.x, s.y] = [ox + readNum(s), oy + readNum(s)];
    [s.sx, s.sy] = [s.x, s.y];
    s.sink.moveTo([s.x, s.y]);
  },
  L(s, [ox, oy]) {
    [s.x, s.y] = [ox + readNum(s), oy + readNum(s)];
    s.sink.lineTo([s.x, s.y]);
  },
  H(s, [ox]) {
    s.x = ox + readNum(s);
    s.sink.lineTo([s.x, s.y]);
  },
  V(s, [, oy]) {
    s.y = oy + readNum(s);
    s.sink.lineTo([s.x, s.y]);
  },
  C(s, origin) {
    stepCubic(s, origin, false);
  },
  S(s, origin) {
    stepCubic(s, origin, true);
  },
  Q(s, origin) {
    stepQuad(s, origin, false);
  },
  T(s, origin) {
    stepQuad(s, origin, true);
  },
  A(s, [ox, oy]) {
    const radii: SvgPoint = [readNum(s), readNum(s)];
    const flags: [number, number, number] = [readNum(s), readFlag(s), readFlag(s)];
    const to: SvgPoint = [ox + readNum(s), oy + readNum(s)];
    s.sink.arcTo([[s.x, s.y], to], radii, flags);
    [s.x, s.y] = to;
  },
  Z(s) {
    s.sink.close();
    [s.x, s.y] = [s.sx, s.sy];
  },
};

const IMPLICIT_FOLLOWUP: Readonly<Record<string, string>> = { M: "L", m: "l" };

function stepWalkCommand(cmd: string, s: WalkState): boolean {
  const step = WALK_STEPS[cmd.toUpperCase()];
  if (!step) {
    if (s.strict) throw new Error(`Unsupported SVG path command: ${cmd}`);
    s.idx++;
    return false;
  }
  step(s, cmd === cmd.toLowerCase() ? [s.x, s.y] : [0, 0]);
  s.prevCmd = cmd;
  return true;
}

function walkSvgPath(d: string, strict: boolean, sink: WalkSink): void {
  const s: WalkState = {
    tokens: tokenizeSvgPath(d),
    strict,
    sink,
    idx: 0,
    x: 0,
    y: 0,
    sx: 0,
    sy: 0,
    cpx: 0,
    cpy: 0,
    qpx: 0,
    qpy: 0,
    prevCmd: "",
  };
  let cmd = "";
  while (s.idx < s.tokens.length) {
    const tok = s.tokens[s.idx] ?? "";
    if (/^[a-zA-Z]$/.test(tok)) {
      cmd = tok;
      s.idx++;
      if (cmd.toUpperCase() === "Z") stepWalkCommand(cmd, s);
      continue;
    }
    if (stepWalkCommand(cmd, s)) cmd = IMPLICIT_FOLLOWUP[cmd] ?? cmd;
  }
}

/** Parse and tessellate an SVG path `d` string into sampled polylines per subpath. */
export function parseSvgSubpaths(d: string, opts: ParseSvgPathOptions = {}): SvgSubpath[] {
  const minPointDist = opts.minPointDist ?? 0.05;
  const subpaths: SvgSubpath[] = [];
  let current: SvgSubpath | null = null;

  const pushPoint = (pt: SvgPoint): void => {
    if (!current) {
      current = { pts: [pt], closed: false };
      subpaths.push(current);
      return;
    }
    const last = current.pts[current.pts.length - 1];
    if (last && minPointDist > 0 && Math.hypot(pt[0] - last[0], pt[1] - last[1]) < minPointDist) return;
    current.pts.push(pt);
  };

  walkSvgPath(d, opts.strict ?? true, {
    moveTo(pt) {
      current = { pts: [pt], closed: false };
      subpaths.push(current);
    },
    lineTo: pushPoint,
    cubicTo([p0, p1, p2, p3]) {
      for (let i = 1; i <= 10; i++) {
        const t = i / 10;
        const mt = 1 - t;
        pushPoint([
          mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0],
          mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1],
        ]);
      }
    },
    quadTo([p0, p1, p2]) {
      for (let i = 1; i <= 8; i++) {
        const t = i / 8;
        const mt = 1 - t;
        pushPoint([
          mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0],
          mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1],
        ]);
      }
    },
    arcTo(endpoints, radii, flags) {
      const arc = computeArcCenter(endpoints, radii, flags);
      if (!arc) {
        pushPoint(endpoints[1]);
        return;
      }
      const steps = Math.max(4, Math.ceil(Math.abs(arc.dTheta) / (Math.PI / 12)));
      const [cosP, sinP] = [Math.cos(arc.phi), Math.sin(arc.phi)];
      for (let i = 1; i <= steps; i++) {
        const theta = arc.theta1 + (arc.dTheta * i) / steps;
        const [ex, ey] = [arc.rx * Math.cos(theta), arc.ry * Math.sin(theta)];
        pushPoint([cosP * ex - sinP * ey + arc.cx, sinP * ex + cosP * ey + arc.cy]);
      }
    },
    close() {
      if (current) current.closed = true;
    },
  });
  return subpaths;
}

function pushArcCubics(
  ops: SvgPathOp[],
  endpoints: readonly [SvgPoint, SvgPoint],
  radii: SvgPoint,
  flags: readonly [number, number, number],
): void {
  const [from, to] = endpoints;
  if (Math.hypot(from[0] - to[0], from[1] - to[1]) < 1e-6) return;
  const arc = computeArcCenter(endpoints, radii, flags);
  if (!arc) {
    ops.push({ op: "L", x: to[0], y: to[1] });
    return;
  }
  const segments = Math.max(1, Math.ceil(Math.abs(arc.dTheta) / (Math.PI * 0.5)));
  const delta = arc.dTheta / segments;
  const alpha = (4 / 3) * Math.tan(delta * 0.25);
  const [cosP, sinP] = [Math.cos(arc.phi), Math.sin(arc.phi)];
  const mapPt = (ex: number, ey: number): SvgPoint => {
    const [sx, sy] = [ex * arc.rx, ey * arc.ry];
    return [arc.cx + cosP * sx - sinP * sy, arc.cy + sinP * sx + cosP * sy];
  };
  for (let i = 0; i < segments; i++) {
    const t0 = arc.theta1 + i * delta;
    const t1 = t0 + delta;
    const [cos0, sin0, cos1, sin1] = [Math.cos(t0), Math.sin(t0), Math.cos(t1), Math.sin(t1)];
    const [x1, y1] = mapPt(cos0 - alpha * sin0, sin0 + alpha * cos0);
    const [x2, y2] = mapPt(cos1 + alpha * sin1, sin1 - alpha * cos1);
    const [x, y] = mapPt(cos1, sin1);
    ops.push({ op: "C", x1, y1, x2, y2, x, y });
  }
}

/** Parse an SVG path `d` string into exact absolute M/L/C/Z vector ops (arcs converted to cubics). */
export function parseSvgPathOps(d: string): SvgPathOp[] {
  const ops: SvgPathOp[] = [];
  walkSvgPath(d, true, {
    moveTo([x, y]) {
      ops.push({ op: "M", x, y });
    },
    lineTo([x, y]) {
      ops.push({ op: "L", x, y });
    },
    cubicTo([, [x1, y1], [x2, y2], [x, y]]) {
      ops.push({ op: "C", x1, y1, x2, y2, x, y });
    },
    quadTo([[x0, y0], [qx, qy], [x, y]]) {
      ops.push({
        op: "C",
        x1: x0 + ((qx - x0) * 2) / 3,
        y1: y0 + ((qy - y0) * 2) / 3,
        x2: x + ((qx - x) * 2) / 3,
        y2: y + ((qy - y) * 2) / 3,
        x,
        y,
      });
    },
    arcTo(endpoints, radii, flags) {
      pushArcCubics(ops, endpoints, radii, flags);
    },
    close() {
      ops.push({ op: "Z" });
    },
  });
  return ops;
}
