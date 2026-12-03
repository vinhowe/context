#!/usr/bin/env node
// Deterministic single-source-of-truth exporter: packages/ui/src/icons/* -> crates/canvas-engine/src/canvas_icons.rs
// Expands Phosphor stroke/dot icon definitions into closed normalized [0..1] vector contours for the GPU Slug shader.
// Usage:
//   node scripts/export-canvas-icons.ts         # generate Rust canvas icon Slug contour table
//   node scripts/export-canvas-icons.ts --check # exit non-zero if generated Rust file is out of sync
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CANVAS_ICONS } from "../packages/ui/src/icons/canvas-icons.ts";
import { CORE_ICONS } from "../packages/ui/src/icons/core-icons.ts";
import { STATUS_ICONS } from "../packages/ui/src/icons/status-icons.ts";
import type { IconDef } from "../packages/ui/src/icons/types.ts";
import { WORKSPACE_ICONS } from "../packages/ui/src/icons/workspace-icons.ts";

const ROOT = resolve(import.meta.dirname, "..");
const OUT_FILE = join(ROOT, "crates/canvas-engine/src/canvas_icons.rs");
const CANVAS_ICON_NAMES = ["alert-triangle", "grip-horizontal", "pause", "play"] as const;
const ICON_VIEWBOX = 256;
// Canonical optical stroke weight matching packages/ui/src/Icon.svelte (strokeWidth=2 -> 21.33px in 256 viewBox).
const HALF_STROKE = 2 * (ICON_VIEWBOX / 24) * 0.5;

type Point = readonly [number, number];
type ContourCmd =
  | readonly ["M", number, number]
  | readonly ["L", number, number]
  | readonly ["Q", number, number, number, number]
  | readonly ["Z"];

interface Subpath {
  readonly pts: Point[];
  closed: boolean;
}

interface PathState {
  readonly tokens: readonly string[];
  idx: number;
  x: number;
  y: number;
  sx: number;
  sy: number;
  current: Subpath | null;
  readonly subpaths: Subpath[];
}

const ALL_ICONS: Readonly<Record<string, IconDef>> = {
  ...CORE_ICONS,
  ...CANVAS_ICONS,
  ...STATUS_ICONS,
  ...WORKSPACE_ICONS,
};

function toPascalCase(name: string): string {
  return name.replace(/(^|-)([a-z0-9])/g, (_, _sep: string, ch: string) => ch.toUpperCase());
}

function toConstName(name: string): string {
  return name.replace(/-/g, "_").toUpperCase();
}

function fmtF32(n: number): string {
  const rounded = Number(n.toFixed(5));
  const val = Object.is(rounded, -0) ? 0 : rounded;
  const s = val.toString();
  return s.includes(".") ? s : `${s}.0`;
}

function tokenizeSvgPath(d: string): string[] {
  const tokens: string[] = [];
  const re = /([a-zA-Z])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  for (const match of d.matchAll(re)) tokens.push(match[0]);
  return tokens;
}

function pushPoint(s: PathState, pt: Point): void {
  if (!s.current) {
    s.current = { pts: [pt], closed: false };
    s.subpaths.push(s.current);
    return;
  }
  const last = s.current.pts[s.current.pts.length - 1];
  if (last && Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 0.05) return;
  s.current.pts.push(pt);
}

function appendCubic(s: PathState, pts: readonly [Point, Point, Point, Point]): void {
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

function appendQuad(s: PathState, pts: readonly [Point, Point, Point]): void {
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

function vectorAngle(u: Point, v: Point): number {
  const sign = u[0] * v[1] - u[1] * v[0] < 0 ? -1 : 1;
  const dot = (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1]) || 1);
  return sign * Math.acos(Math.max(-1, Math.min(1, dot)));
}

function computeArcCenter(
  endpoints: readonly [Point, Point],
  radii: Point,
  flags: readonly [number, number, number],
): { cx: number; cy: number; rx: number; ry: number; theta1: number; dTheta: number; phi: number } | null {
  const [from, to] = endpoints;
  let [rx, ry] = [Math.abs(radii[0]), Math.abs(radii[1])];
  if (rx < 1e-6 || ry < 1e-6) return null;
  const phi = (flags[0] * Math.PI) / 180;
  const [cosP, sinP] = [Math.cos(phi), Math.sin(phi)];
  const [dx2, dy2] = [(from[0] - to[0]) * 0.5, (from[1] - to[1]) * 0.5];
  const x1p = cosP * dx2 + sinP * dy2;
  const y1p = -sinP * dx2 + cosP * dy2;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const sc = Math.sqrt(lambda);
    rx *= sc;
    ry *= sc;
  }
  const num = Math.max(0, rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p);
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p || 1;
  const coef = (flags[1] === flags[2] ? -1 : 1) * Math.sqrt(num / den);
  const [cxp, cyp] = [(coef * rx * y1p) / ry, (-coef * ry * x1p) / rx];
  const cx = cosP * cxp - sinP * cyp + (from[0] + to[0]) * 0.5;
  const cy = sinP * cxp + cosP * cyp + (from[1] + to[1]) * 0.5;
  const theta1 = vectorAngle([1, 0], [(x1p - cxp) / rx, (y1p - cyp) / ry]);
  let dTheta = vectorAngle([(x1p - cxp) / rx, (y1p - cyp) / ry], [(-x1p - cxp) / rx, (-y1p - cyp) / ry]);
  if (flags[2] === 0 && dTheta > 0) dTheta -= Math.PI * 2;
  if (flags[2] === 1 && dTheta < 0) dTheta += Math.PI * 2;
  return { cx, cy, rx, ry, theta1, dTheta, phi };
}

function appendArc(
  s: PathState,
  endpoints: readonly [Point, Point],
  radii: Point,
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
  if (raw === undefined) throw new Error("Unexpected end of SVG path");
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Invalid SVG number token: ${raw}`);
  return n;
}

type PathStepFn = (s: PathState, origin: Point) => void;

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
    const to: Point = [ox + readNum(s), oy + readNum(s)];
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
  C(s, [ox, oy]) {
    const p1: Point = [ox + readNum(s), oy + readNum(s)];
    const p2: Point = [ox + readNum(s), oy + readNum(s)];
    const p3: Point = [ox + readNum(s), oy + readNum(s)];
    appendCubic(s, [[s.x, s.y], p1, p2, p3]);
    [s.x, s.y] = p3;
  },
  Q(s, [ox, oy]) {
    const p1: Point = [ox + readNum(s), oy + readNum(s)];
    const p2: Point = [ox + readNum(s), oy + readNum(s)];
    appendQuad(s, [[s.x, s.y], p1, p2]);
    [s.x, s.y] = p2;
  },
  A(s, [ox, oy]) {
    const radii: Point = [readNum(s), readNum(s)];
    const flags: [number, number, number] = [readNum(s), readNum(s), readNum(s)];
    const to: Point = [ox + readNum(s), oy + readNum(s)];
    appendArc(s, [[s.x, s.y], to], radii, flags);
    [s.x, s.y] = to;
  },
  Z(s) {
    if (s.current) s.current.closed = true;
    [s.x, s.y] = [s.sx, s.sy];
  },
};

function stepPathCommand(cmd: string, s: PathState): void {
  const step = PATH_STEPS[cmd.toUpperCase()];
  if (!step) throw new Error(`Unsupported SVG path command in canvas icon: ${cmd}`);
  step(s, cmd === cmd.toLowerCase() ? [s.x, s.y] : [0, 0]);
}

function parseSvgSubpaths(d: string): Subpath[] {
  const s: PathState = { tokens: tokenizeSvgPath(d), idx: 0, x: 0, y: 0, sx: 0, sy: 0, current: null, subpaths: [] };
  let cmd = "";
  while (s.idx < s.tokens.length) {
    const tok = s.tokens[s.idx];
    if (tok && /^[a-zA-Z]$/.test(tok)) {
      cmd = tok;
      s.idx++;
      if (cmd === "Z" || cmd === "z") stepPathCommand(cmd, s);
      continue;
    }
    stepPathCommand(cmd, s);
    if (cmd === "M") cmd = "L";
    if (cmd === "m") cmd = "l";
  }
  return s.subpaths;
}

function signedAreaYDown(pts: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (!a || !b) continue;
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum * 0.5;
}

interface OffsetEdge {
  readonly p: Point;
  readonly t: Point;
}

function intersectEdges(a: OffsetEdge, b: OffsetEdge): Point {
  const cross = a.t[0] * b.t[1] - a.t[1] * b.t[0];
  if (Math.abs(cross) < 1e-6) return [(a.p[0] + b.p[0]) * 0.5, (a.p[1] + b.p[1]) * 0.5];
  const dx = b.p[0] - a.p[0];
  const dy = b.p[1] - a.p[1];
  const s = (dx * b.t[1] - dy * b.t[0]) / cross;
  return [a.p[0] + a.t[0] * s, a.p[1] + a.t[1] * s];
}

function buildVertices(edges: readonly OffsetEdge[]): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < edges.length; i++) {
    const prev = edges[(i + edges.length - 1) % edges.length];
    const cur = edges[i];
    if (prev && cur) out.push(intersectEdges(prev, cur));
  }
  return out;
}

function findInvertedEdge(edges: readonly OffsetEdge[], verts: readonly Point[]): number {
  for (let i = 0; i < edges.length; i++) {
    const v0 = verts[i];
    const v1 = verts[(i + 1) % verts.length];
    const e = edges[i];
    if (v0 && v1 && e && (v1[0] - v0[0]) * e.t[0] + (v1[1] - v0[1]) * e.t[1] <= 0.01) {
      return i;
    }
  }
  return -1;
}

function offsetClosedLoop(cwPts: readonly Point[], outwardOffset: number): Point[] {
  const edges: OffsetEdge[] = [];
  for (let i = 0; i < cwPts.length; i++) {
    const a = cwPts[i];
    const b = cwPts[(i + 1) % cwPts.length];
    if (!a || !b) continue;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.05) continue;
    const t: Point = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    // Outward normal in Y-down space for a visually CW loop is (t.y, -t.x).
    edges.push({ p: [a[0] + t[1] * outwardOffset, a[1] - t[0] * outwardOffset], t });
  }
  while (edges.length > 3) {
    const dropIdx = findInvertedEdge(edges, buildVertices(edges));
    if (dropIdx < 0) break;
    edges.splice(dropIdx, 1);
  }
  return buildVertices(edges);
}

function emitPolygon(out: ContourCmd[], pts: readonly Point[]): void {
  const first = pts[0];
  if (pts.length < 3 || !first) return;
  out.push(["M", first[0] / ICON_VIEWBOX, first[1] / ICON_VIEWBOX]);
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (p) out.push(["L", p[0] / ICON_VIEWBOX, p[1] / ICON_VIEWBOX]);
  }
  out.push(["Z"]);
}

function expandClosedStroke(out: ContourCmd[], rawPts: readonly Point[]): void {
  const cleaned = rawPts.slice();
  const last = cleaned[cleaned.length - 1];
  const first = cleaned[0];
  if (first && last && cleaned.length > 2 && Math.hypot(last[0] - first[0], last[1] - first[1]) < 0.05) {
    cleaned.pop();
  }
  if (cleaned.length < 3) return;
  const cwPts = signedAreaYDown(cleaned) < 0 ? cleaned.reverse() : cleaned;
  const outer = offsetClosedLoop(cwPts, HALF_STROKE);
  const inner = offsetClosedLoop(cwPts, -HALF_STROKE).reverse();
  emitPolygon(out, outer);
  if (inner.length >= 3 && Math.abs(signedAreaYDown(inner)) > 1.0) {
    emitPolygon(out, inner);
  }
}

function expandOpenSegment(out: ContourCmd[], a: Point, b: Point): void {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 0.05) return;
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const capSteps = 8;
  const pts: Point[] = [];
  for (let i = 0; i <= capSteps; i++) {
    const th = angle - Math.PI * 0.5 + (Math.PI * i) / capSteps;
    pts.push([b[0] + Math.cos(th) * HALF_STROKE, b[1] + Math.sin(th) * HALF_STROKE]);
  }
  for (let i = 0; i <= capSteps; i++) {
    const th = angle + Math.PI * 0.5 + (Math.PI * i) / capSteps;
    pts.push([a[0] + Math.cos(th) * HALF_STROKE, a[1] + Math.sin(th) * HALF_STROKE]);
  }
  emitPolygon(out, pts);
}

function emitCircleDot(out: ContourCmd[], cx: number, cy: number, r: number): void {
  const segs = 8;
  const ctrlR = r / Math.cos(Math.PI / segs);
  const startX = (cx + r) / ICON_VIEWBOX;
  const startY = cy / ICON_VIEWBOX;
  out.push(["M", startX, startY]);
  for (let i = 0; i < segs; i++) {
    const aMid = ((i + 0.5) * Math.PI * 2) / segs;
    const aEnd = ((i + 1) * Math.PI * 2) / segs;
    out.push([
      "Q",
      (cx + Math.cos(aMid) * ctrlR) / ICON_VIEWBOX,
      (cy + Math.sin(aMid) * ctrlR) / ICON_VIEWBOX,
      (cx + Math.cos(aEnd) * r) / ICON_VIEWBOX,
      (cy + Math.sin(aEnd) * r) / ICON_VIEWBOX,
    ]);
  }
  out.push(["Z"]);
}

function expandSubpath(cmds: ContourCmd[], sub: Subpath): void {
  if (sub.closed) {
    expandClosedStroke(cmds, sub.pts);
    return;
  }
  for (let i = 0; i + 1 < sub.pts.length; i++) {
    const p0 = sub.pts[i];
    const p1 = sub.pts[i + 1];
    if (p0 && p1) expandOpenSegment(cmds, p0, p1);
  }
}

function buildIconCommands(name: string): ContourCmd[] {
  const def = ALL_ICONS[name];
  if (!def) throw new Error(`Unknown icon in packages/ui/src/icons/: ${name}`);
  const cmds: ContourCmd[] = [];
  for (const [d] of def.strokes ?? []) {
    for (const sub of parseSvgSubpaths(d)) expandSubpath(cmds, sub);
  }
  for (const [cx, cy, r] of def.dots ?? []) emitCircleDot(cmds, cx, cy, r);
  return cmds;
}

function formatCmd(cmd: ContourCmd): string {
  if (cmd[0] === "M") return `IconCmd::MoveTo(${fmtF32(cmd[1])}, ${fmtF32(cmd[2])})`;
  if (cmd[0] === "L") return `IconCmd::LineTo(${fmtF32(cmd[1])}, ${fmtF32(cmd[2])})`;
  if (cmd[0] === "Q") {
    return `IconCmd::QuadTo(${fmtF32(cmd[1])}, ${fmtF32(cmd[2])}, ${fmtF32(cmd[3])}, ${fmtF32(cmd[4])})`;
  }
  return "IconCmd::Close";
}

export function generateRustCanvasIcons(): string {
  const variants = CANVAS_ICON_NAMES.map((n) => `    ${toPascalCase(n)},`).join("\n");
  const consts = CANVAS_ICON_NAMES.map((name) => {
    const entries = buildIconCommands(name).map((c) => `    ${formatCmd(c)},`);
    return `const ${toConstName(name)}: &[IconCmd] = &[\n${entries.join("\n")}\n];`;
  }).join("\n\n");
  const arms = CANVAS_ICON_NAMES.map(
    (name) => `        CanvasIcon::${toPascalCase(name)} => ${toConstName(name)},`,
  ).join("\n");

  return [
    "// Generated by scripts/export-canvas-icons.ts from packages/ui/src/icons/. Do not edit manually.",
    `#![allow(clippy::approx_constant, reason = "generated icon vector coordinates")]`,
    "",
    "/// Icon vector artwork exported from `packages/ui/src/icons/` as closed normalized `[0..1]` Slug contours.",
    "#[derive(Debug, Clone, Copy, PartialEq, Eq)]",
    "pub(crate) enum CanvasIcon {",
    variants,
    "}",
    "",
    "/// Compact contour command in Y-down `[0..1]` icon space for `SlugGlyphCache`.",
    "#[derive(Debug, Clone, Copy)]",
    "pub(crate) enum IconCmd {",
    "    MoveTo(f32, f32),",
    "    LineTo(f32, f32),",
    "    QuadTo(f32, f32, f32, f32),",
    "    Close,",
    "}",
    "",
    consts,
    "",
    "#[must_use]",
    "pub(crate) const fn canvas_icon_commands(icon: CanvasIcon) -> &'static [IconCmd] {",
    "    match icon {",
    arms,
    "    }",
    "}",
    "",
  ].join("\n");
}

function runCli(checkOnly: boolean): number {
  const content = generateRustCanvasIcons();
  const existing = existsSync(OUT_FILE) ? readFileSync(OUT_FILE, "utf8") : null;
  if (existing === content) {
    if (!checkOnly) console.log("Rust canvas icons already up to date -> crates/canvas-engine/src/canvas_icons.rs");
    return 0;
  }
  if (checkOnly) {
    console.error("crates/canvas-engine/src/canvas_icons.rs is out of sync with packages/ui/src/icons/.");
    console.error("Run: node scripts/export-canvas-icons.ts");
    return 1;
  }
  writeFileSync(OUT_FILE, content, "utf8");
  console.log(`Exported ${CANVAS_ICON_NAMES.length} canvas icons -> crates/canvas-engine/src/canvas_icons.rs`);
  return 0;
}

if (process.argv[1] === import.meta.filename) {
  process.exitCode = runCli(process.argv.includes("--check"));
}
