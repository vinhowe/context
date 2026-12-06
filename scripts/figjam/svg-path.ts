import type { FigJamVectorPath } from "./types.ts";

export interface Point2D {
  x: number;
  y: number;
}

export interface EncodedInkDelta {
  dx: number;
  dy: number;
  dt_ms: number;
  pressure: number;
  tilt_x: number;
  tilt_y: number;
}

export interface VectorBox {
  x: number;
  y: number;
  width: number;
  height: number;
  rotationRad: number;
}

const TOKEN_RE = /[MmLlHhVvCcQqZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

function mid(a: Point2D, b: Point2D): Point2D {
  return { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
}

function flattenCubic(pts: [Point2D, Point2D, Point2D, Point2D], out: Point2D[], depth = 0): void {
  const [p0, p1, p2, p3] = pts;
  const chord = Math.hypot(p3.x - p0.x, p3.y - p0.y);
  const ctrl =
    Math.hypot(p1.x - p0.x, p1.y - p0.y) + Math.hypot(p2.x - p1.x, p2.y - p1.y) + Math.hypot(p3.x - p2.x, p3.y - p2.y);
  if (depth >= 5 || ctrl - chord < 0.2) {
    out.push(p3);
    return;
  }
  const a = mid(p0, p1);
  const b = mid(p1, p2);
  const c = mid(p2, p3);
  const d = mid(a, b);
  const e = mid(b, c);
  const f = mid(d, e);
  flattenCubic([p0, a, d, f], out, depth + 1);
  flattenCubic([f, e, c, p3], out, depth + 1);
}

interface PathCursor {
  cur: Point2D;
  start: Point2D;
  subpath: Point2D[];
  subpaths: Point2D[][];
}

function flushSubpath(state: PathCursor): void {
  if (state.subpath.length > 0) {
    state.subpaths.push(state.subpath);
    state.subpath = [];
  }
}

function readPt(vals: number[], idx: number, offset: Point2D): Point2D {
  return { x: offset.x + (vals[idx] ?? 0), y: offset.y + (vals[idx + 1] ?? 0) };
}

function stepCubic(vals: number[], offset: Point2D, state: PathCursor): number {
  const p1 = readPt(vals, 0, offset);
  const p2 = readPt(vals, 2, offset);
  const p3 = readPt(vals, 4, offset);
  flattenCubic([state.cur, p1, p2, p3], state.subpath);
  state.cur = p3;
  return 6;
}

function stepQuad(vals: number[], offset: Point2D, state: PathCursor): number {
  const p1 = readPt(vals, 0, offset);
  const p2 = readPt(vals, 2, offset);
  const c1: Point2D = {
    x: state.cur.x + (2 / 3) * (p1.x - state.cur.x),
    y: state.cur.y + (2 / 3) * (p1.y - state.cur.y),
  };
  const c2: Point2D = { x: p2.x + (2 / 3) * (p1.x - p2.x), y: p2.y + (2 / 3) * (p1.y - p2.y) };
  flattenCubic([state.cur, c1, c2, p2], state.subpath);
  state.cur = p2;
  return 4;
}

function stepClose(state: PathCursor): number {
  if (Math.hypot(state.start.x - state.cur.x, state.start.y - state.cur.y) > 0.25) {
    state.subpath.push({ ...state.start });
  }
  state.cur = { ...state.start };
  return 0;
}

function stepLineOrClose(up: string, vals: number[], offset: Point2D, state: PathCursor): number {
  if (up === "M" || up === "L") {
    if (up === "M") flushSubpath(state);
    state.cur = readPt(vals, 0, offset);
    if (up === "M") state.start = { ...state.cur };
    state.subpath.push({ ...state.cur });
    return 2;
  }
  if (up === "H" || up === "V") {
    const v = vals[0] ?? 0;
    state.cur = up === "H" ? { x: offset.x + v, y: state.cur.y } : { x: state.cur.x, y: offset.y + v };
    state.subpath.push({ ...state.cur });
    return 1;
  }
  return up === "Z" ? stepClose(state) : 1;
}

function stepPathCommand(cmd: string, tokens: string[], idx: number, state: PathCursor): number {
  const offset = cmd === cmd.toLowerCase() ? state.cur : { x: 0, y: 0 };
  const up = cmd.toUpperCase();
  const vals = [0, 1, 2, 3, 4, 5].map((o) => Number(tokens[idx + o] ?? 0));
  if (up === "C") return stepCubic(vals, offset, state);
  if (up === "Q") return stepQuad(vals, offset, state);
  return stepLineOrClose(up, vals, offset, state);
}

/** Parse SVG path commands (`M/L/H/V/C/Q/Z`) into flattened local-space polylines. */
function parseSvgPathToPolylines(data: string): Point2D[][] {
  const tokens = data.match(TOKEN_RE);
  if (!tokens) return [];
  const state: PathCursor = { cur: { x: 0, y: 0 }, start: { x: 0, y: 0 }, subpath: [], subpaths: [] };
  let cmd = "";
  let idx = 0;
  while (idx < tokens.length) {
    const tok = tokens[idx] ?? "";
    if (/^[A-Za-z]$/.test(tok)) {
      cmd = tok;
      idx += 1;
      if (cmd.toUpperCase() === "Z") stepPathCommand(cmd, tokens, idx, state);
      continue;
    }
    const consumed = cmd ? stepPathCommand(cmd, tokens, idx, state) : 1;
    if (cmd === "M") cmd = "L";
    if (cmd === "m") cmd = "l";
    idx += Math.max(1, consumed);
  }
  flushSubpath(state);
  return state.subpaths;
}

/** Gently deduplicate tiny sub-pixel jitters while preserving crisp stroke silhouette. */
function simplifyPolyline(pts: Point2D[], minStep = 0.35): Point2D[] {
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (!first || !last || pts.length <= 2) return pts;
  const out: Point2D[] = [first];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = out[out.length - 1];
    const cur = pts[i];
    if (prev && cur && Math.hypot(cur.x - prev.x, cur.y - prev.y) >= minStep) {
      out.push(cur);
    }
  }
  out.push(last);
  return out;
}

function pushCornerPoint(prev: Point2D, cur: Point2D, next: Point2D, out: Point2D[]): void {
  const ux = cur.x - prev.x;
  const uy = cur.y - prev.y;
  const vx = next.x - cur.x;
  const vy = next.y - cur.y;
  const lu = Math.hypot(ux, uy);
  const lv = Math.hypot(vx, vy);
  const cosTurn = lu > 1e-4 && lv > 1e-4 ? (ux * vx + uy * vy) / (lu * lv) : 1;
  if (cosTurn >= 0.42) {
    out.push(cur);
    return;
  }
  if (lu > 3) {
    const d = Math.min(1.5, lu * 0.25);
    out.push({ x: cur.x - (ux / lu) * d, y: cur.y - (uy / lu) * d });
  }
  out.push(cur);
  if (lv > 3) {
    const d = Math.min(1.5, lv * 0.25);
    out.push({ x: cur.x + (vx / lv) * d, y: cur.y + (vy / lv) * d });
  }
}

/** Add tight guard points near sharp polyline corners so quadratic midpoint splines don't shave peaks. */
function preserveSharpCorners(pts: Point2D[]): Point2D[] {
  if (pts.length <= 2) return pts;
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (!first || !last) return pts;
  const out: Point2D[] = [first];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const cur = pts[i];
    const next = pts[i + 1];
    if (prev && cur && next) pushCornerPoint(prev, cur, next, out);
  }
  out.push(last);
  return out;
}

/** Convert FigJam `vectorPaths` positioned inside `box` into world-space `InkStroke` polylines. */
export function vectorPathsToInkPolylines(paths: FigJamVectorPath[], box: VectorBox): Point2D[][] {
  const cos = Math.cos(box.rotationRad);
  const sin = Math.sin(box.rotationRad);
  const cx = box.width * 0.5;
  const cy = box.height * 0.5;
  const worldCx = box.x + cx;
  const worldCy = box.y + cy;
  const hasRot = Math.abs(box.rotationRad) > 1e-4;

  const out: Point2D[][] = [];
  for (const vp of paths) {
    for (const raw of parseSvgPathToPolylines(vp.data)) {
      const simplified = preserveSharpCorners(simplifyPolyline(raw));
      if (simplified.length === 0) continue;
      out.push(
        simplified.map((p) => {
          if (!hasRot) return { x: box.x + p.x, y: box.y + p.y };
          const dx = p.x - cx;
          const dy = p.y - cy;
          return { x: worldCx + dx * cos - dy * sin, y: worldCy + dx * sin + dy * cos };
        }),
      );
    }
  }
  return out;
}

const UNIFORM_PRESSURE = 0.65;

/** Encode a world-space polyline into Canvas `InkStroke` origin, deltas, and tight AABB bounds. */
export function encodeInkPolyline(
  pts: Point2D[],
  baseWidth: number,
): { origin: Point2D; deltas: EncodedInkDelta[]; bounds: { x: number; y: number; width: number; height: number } } {
  const first = pts[0] ?? { x: 0, y: 0 };
  const deltas: EncodedInkDelta[] = [{ dx: 0, dy: 0, dt_ms: 0, pressure: UNIFORM_PRESSURE, tilt_x: 0, tilt_y: 0 }];
  let minX = first.x;
  let minY = first.y;
  let maxX = first.x;
  let maxY = first.y;

  let prev = first;
  for (let i = 1; i < pts.length; i++) {
    const cur = pts[i];
    if (!cur) continue;
    deltas.push({
      dx: cur.x - prev.x,
      dy: cur.y - prev.y,
      dt_ms: 8,
      pressure: UNIFORM_PRESSURE,
      tilt_x: 0,
      tilt_y: 0,
    });
    minX = Math.min(minX, cur.x);
    minY = Math.min(minY, cur.y);
    maxX = Math.max(maxX, cur.x);
    maxY = Math.max(maxY, cur.y);
    prev = cur;
  }
  const pad = Math.max(2, baseWidth * 0.6);
  return {
    origin: first,
    deltas,
    bounds: {
      x: minX - pad,
      y: minY - pad,
      width: Math.max(1, maxX - minX + pad * 2),
      height: Math.max(1, maxY - minY + pad * 2),
    },
  };
}
