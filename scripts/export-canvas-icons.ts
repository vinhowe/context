#!/usr/bin/env node
// Deterministic single-source-of-truth exporter: packages/ui/src/icons/* -> crates/canvas-engine/src/canvas_icons.rs
// Usage:
//   node scripts/export-canvas-icons.ts         # generate Rust canvas icon vector table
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

type Point = readonly [number, number];
type Segment = readonly [number, number, number, number];
type Dot = readonly [number, number, number];

interface PathState {
  readonly tokens: readonly string[];
  idx: number;
  x: number;
  y: number;
  sx: number;
  sy: number;
  readonly out: Segment[];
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
  const rounded = Number(n.toFixed(2));
  const val = Object.is(rounded, -0) ? 0 : rounded;
  const s = val.toString();
  return s.includes(".") ? s : `${s}.0`;
}

function tokenizeSvgPath(d: string): string[] {
  const tokens: string[] = [];
  const re = /([a-zA-Z])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  for (const match of d.matchAll(re)) {
    tokens.push(match[0]);
  }
  return tokens;
}

function pushSeg(out: Segment[], from: Point, to: Point): void {
  if (Math.hypot(to[0] - from[0], to[1] - from[1]) < 0.05) return;
  out.push([from[0], from[1], to[0], to[1]]);
}

function flattenCubic(out: Segment[], pts: readonly [Point, Point, Point, Point]): void {
  const [p0, p1, p2, p3] = pts;
  const steps = 8;
  let prev: Point = p0;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const next: Point = [
      mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0],
      mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1],
    ];
    pushSeg(out, prev, next);
    prev = next;
  }
}

function flattenQuad(out: Segment[], pts: readonly [Point, Point, Point]): void {
  const [p0, p1, p2] = pts;
  const steps = 6;
  let prev: Point = p0;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const next: Point = [
      mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0],
      mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1],
    ];
    pushSeg(out, prev, next);
    prev = next;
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
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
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

function flattenArc(
  out: Segment[],
  endpoints: readonly [Point, Point],
  radii: Point,
  flags: readonly [number, number, number],
): void {
  const [from, to] = endpoints;
  const arc = computeArcCenter(endpoints, radii, flags);
  if (!arc) {
    pushSeg(out, from, to);
    return;
  }
  const steps = Math.max(2, Math.ceil(Math.abs(arc.dTheta) / (Math.PI / 8)));
  const [cosP, sinP] = [Math.cos(arc.phi), Math.sin(arc.phi)];
  let prev: Point = from;
  for (let i = 1; i <= steps; i++) {
    const theta = arc.theta1 + (arc.dTheta * i) / steps;
    const [ex, ey] = [arc.rx * Math.cos(theta), arc.ry * Math.sin(theta)];
    const next: Point = [cosP * ex - sinP * ey + arc.cx, sinP * ex + cosP * ey + arc.cy];
    pushSeg(out, prev, next);
    prev = next;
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
  },
  L(s, [ox, oy]) {
    const to: Point = [ox + readNum(s), oy + readNum(s)];
    pushSeg(s.out, [s.x, s.y], to);
    [s.x, s.y] = to;
  },
  H(s, [ox]) {
    const nx = ox + readNum(s);
    pushSeg(s.out, [s.x, s.y], [nx, s.y]);
    s.x = nx;
  },
  V(s, [, oy]) {
    const ny = oy + readNum(s);
    pushSeg(s.out, [s.x, s.y], [s.x, ny]);
    s.y = ny;
  },
  C(s, [ox, oy]) {
    const p1: Point = [ox + readNum(s), oy + readNum(s)];
    const p2: Point = [ox + readNum(s), oy + readNum(s)];
    const p3: Point = [ox + readNum(s), oy + readNum(s)];
    flattenCubic(s.out, [[s.x, s.y], p1, p2, p3]);
    [s.x, s.y] = p3;
  },
  Q(s, [ox, oy]) {
    const p1: Point = [ox + readNum(s), oy + readNum(s)];
    const p2: Point = [ox + readNum(s), oy + readNum(s)];
    flattenQuad(s.out, [[s.x, s.y], p1, p2]);
    [s.x, s.y] = p2;
  },
  A(s, [ox, oy]) {
    const radii: Point = [readNum(s), readNum(s)];
    const flags: [number, number, number] = [readNum(s), readNum(s), readNum(s)];
    const to: Point = [ox + readNum(s), oy + readNum(s)];
    flattenArc(s.out, [[s.x, s.y], to], radii, flags);
    [s.x, s.y] = to;
  },
  Z(s) {
    pushSeg(s.out, [s.x, s.y], [s.sx, s.sy]);
    [s.x, s.y] = [s.sx, s.sy];
  },
};

function stepPathCommand(cmd: string, s: PathState): void {
  const step = PATH_STEPS[cmd.toUpperCase()];
  if (!step) throw new Error(`Unsupported SVG path command in canvas icon: ${cmd}`);
  step(s, cmd === cmd.toLowerCase() ? [s.x, s.y] : [0, 0]);
}

function flattenSvgPath(d: string): Segment[] {
  const s: PathState = { tokens: tokenizeSvgPath(d), idx: 0, x: 0, y: 0, sx: 0, sy: 0, out: [] };
  let cmd = "";
  while (s.idx < s.tokens.length) {
    const tok = s.tokens[s.idx];
    if (tok && /^[a-zA-Z]$/.test(tok)) {
      cmd = tok;
      s.idx++;
      if (cmd === "Z" || cmd === "z") stepPathCommand(cmd, s);
      continue;
    }
    if (!cmd) throw new Error(`Missing initial SVG command in path: ${d}`);
    stepPathCommand(cmd, s);
    if (cmd === "M") cmd = "L";
    if (cmd === "m") cmd = "l";
  }
  return s.out;
}

function collectIconGeometry(name: string): { segments: Segment[]; dots: Dot[] } {
  const def = ALL_ICONS[name];
  if (!def) throw new Error(`Unknown icon in packages/ui/src/icons/: ${name}`);
  const segments: Segment[] = [];
  for (const [d] of def.strokes ?? []) {
    segments.push(...flattenSvgPath(d));
  }
  const dots: Dot[] = (def.dots ?? []).map(([cx, cy, r]) => [cx, cy, r]);
  return { segments, dots };
}

function formatSlice(entries: readonly string[]): string {
  if (entries.length === 0) return "&[]";
  if (entries.length === 1) return `&[${entries[0]}]`;
  return `&[\n${entries.map((e) => `        ${e},`).join("\n")}\n    ]`;
}

export function generateRustCanvasIcons(): string {
  const variants = CANVAS_ICON_NAMES.map((n) => `    ${toPascalCase(n)},`).join("\n");
  const consts = CANVAS_ICON_NAMES.map((name) => {
    const constName = toConstName(name);
    const { segments, dots } = collectIconGeometry(name);
    const segEntries = segments.map((s) => `[${s.map(fmtF32).join(", ")}]`);
    const dotEntries = dots.map((d) => `[${d.map(fmtF32).join(", ")}]`);
    return [
      `const ${constName}: CanvasIconData = CanvasIconData {`,
      `    segments: ${formatSlice(segEntries)},`,
      `    dots: ${formatSlice(dotEntries)},`,
      "};",
    ].join("\n");
  }).join("\n\n");
  const arms = CANVAS_ICON_NAMES.map(
    (name) => `        CanvasIcon::${toPascalCase(name)} => ${toConstName(name)},`,
  ).join("\n");

  return [
    "// Generated by scripts/export-canvas-icons.ts from packages/ui/src/icons/. Do not edit manually.",
    "",
    "/// Icon vector artwork exported from `packages/ui/src/icons/` in `0.0..=256.0` viewBox coordinates.",
    "#[derive(Debug, Clone, Copy, PartialEq, Eq)]",
    "pub(crate) enum CanvasIcon {",
    variants,
    "}",
    "",
    "/// Flattened centerline segments (`[x0, y0, x1, y1]`) and filled dots (`[cx, cy, r]`).",
    "#[derive(Debug, Clone, Copy)]",
    "pub(crate) struct CanvasIconData {",
    "    pub(crate) segments: &'static [[f32; 4]],",
    "    pub(crate) dots: &'static [[f32; 3]],",
    "}",
    "",
    "pub(crate) const ICON_VIEWBOX: f64 = 256.0;",
    "",
    consts,
    "",
    "#[must_use]",
    "pub(crate) const fn canvas_icon_data(icon: CanvasIcon) -> CanvasIconData {",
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
