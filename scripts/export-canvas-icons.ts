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
import { parseSvgSubpaths, type SvgPoint as Point, type SvgSubpath as Subpath } from "./lib/svg-path.ts";

const ROOT = resolve(import.meta.dirname, "..");
const OUT_FILE = join(ROOT, "crates/canvas-engine/src/canvas_icons.rs");
const CANVAS_ICON_NAMES = ["alert-triangle", "grip-horizontal", "pause", "play"] as const;
const ICON_VIEWBOX = 256;
// Canonical optical stroke weight matching packages/ui/src/Icon.svelte (strokeWidth=2 -> 21.33px in 256 viewBox).
const HALF_STROKE = 2 * (ICON_VIEWBOX / 24) * 0.5;

type ContourCmd =
  | readonly ["M", number, number]
  | readonly ["L", number, number]
  | readonly ["Q", number, number, number, number]
  | readonly ["Z"];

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
