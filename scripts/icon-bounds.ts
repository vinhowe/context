import type { IconDef } from "../packages/ui/src/icons/types.ts";
import { parseSvgSubpaths } from "./lib/svg-path.ts";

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
    for (const sub of parseSvgSubpaths(d, { minPointDist: 0, strict: false })) {
      for (const [x, y] of sub.pts) expand(x, y, HALF_STROKE);
    }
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
