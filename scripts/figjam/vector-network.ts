import type { FigJamVectorPath } from "./types.ts";

interface RestVectorVertex {
  position: { x: number; y: number };
}

interface RestVectorSegment {
  start: number;
  end: number;
  startTangent?: { x: number; y: number };
  endTangent?: { x: number; y: number };
}

export interface RestVectorNetwork {
  vertices?: RestVectorVertex[];
  segments?: RestVectorSegment[];
}

export type Affine2D = [[number, number, number], [number, number, number]];

export const IDENTITY_AFFINE: Affine2D = [
  [1, 0, 0],
  [0, 1, 0],
];

export function mulAffine(a: Affine2D, b: Affine2D): Affine2D {
  return [
    [
      a[0][0] * b[0][0] + a[0][1] * b[1][0],
      a[0][0] * b[0][1] + a[0][1] * b[1][1],
      a[0][0] * b[0][2] + a[0][1] * b[1][2] + a[0][2],
    ],
    [
      a[1][0] * b[0][0] + a[1][1] * b[1][0],
      a[1][0] * b[0][1] + a[1][1] * b[1][1],
      a[1][0] * b[0][2] + a[1][1] * b[1][2] + a[1][2],
    ],
  ];
}

function fmt(n: number): string {
  return Number(n.toFixed(3)).toString();
}

function computeNetworkScale(
  vertices: RestVectorVertex[],
  size?: { x: number; y: number },
): { sx: number; sy: number } {
  if (!size) return { sx: 1, sy: 1 };
  let maxX = 0;
  let maxY = 0;
  for (const v of vertices) {
    maxX = Math.max(maxX, v.position.x);
    maxY = Math.max(maxY, v.position.y);
  }
  const sx = maxX > 1e-4 && size.x > 0 ? size.x / maxX : 1;
  const sy = maxY > 1e-4 && size.y > 0 ? size.y / maxY : 1;
  return { sx, sy };
}

function projectPoint(
  p: { x: number; y: number },
  scale: { sx: number; sy: number },
  worldMat: Affine2D,
  boxOrigin: { x: number; y: number },
): { x: number; y: number } {
  const lx = p.x * scale.sx;
  const ly = p.y * scale.sy;
  return {
    x: worldMat[0][0] * lx + worldMat[0][1] * ly + worldMat[0][2] - boxOrigin.x,
    y: worldMat[1][0] * lx + worldMat[1][1] * ly + worldMat[1][2] - boxOrigin.y,
  };
}

function addOffset(base: { x: number; y: number }, delta?: { x: number; y: number }): { x: number; y: number } {
  return delta ? { x: base.x + delta.x, y: base.y + delta.y } : base;
}

function hasTangent(t?: { x: number; y: number }): boolean {
  return Boolean(t && (Math.abs(t.x) > 1e-4 || Math.abs(t.y) > 1e-4));
}

function formatSegmentCmd(
  seg: RestVectorSegment,
  v0: { x: number; y: number },
  v1: { x: number; y: number },
  xform: (p: { x: number; y: number }) => { x: number; y: number },
): string {
  const p1 = xform(v1);
  if (!hasTangent(seg.startTangent) && !hasTangent(seg.endTangent)) {
    return `L ${fmt(p1.x)} ${fmt(p1.y)}`;
  }
  const c1 = xform(addOffset(v0, seg.startTangent));
  const c2 = xform(addOffset(v1, seg.endTangent));
  return `C ${fmt(c1.x)} ${fmt(c1.y)} ${fmt(c2.x)} ${fmt(c2.y)} ${fmt(p1.x)} ${fmt(p1.y)}`;
}

function buildSegmentCommands(
  vertices: RestVectorVertex[],
  segments: RestVectorSegment[],
  xform: (p: { x: number; y: number }) => { x: number; y: number },
): string[] {
  const cmds: string[] = [];
  let prevEnd = -1;
  for (const seg of segments) {
    const v0 = vertices[seg.start]?.position;
    const v1 = vertices[seg.end]?.position;
    if (!v0 || !v1) continue;
    if (seg.start !== prevEnd) {
      const p0 = xform(v0);
      cmds.push(`M ${fmt(p0.x)} ${fmt(p0.y)}`);
    }
    cmds.push(formatSegmentCmd(seg, v0, v1, xform));
    prevEnd = seg.end;
  }
  return cmds;
}

/**
 * Convert a Figma REST `vectorNetwork` into lossless `box`-relative SVG cubic Bézier paths,
 * applying both `size` scaling and the exact ancestor+node world affine transform.
 */
export function vectorNetworkToSvgPaths(
  network: RestVectorNetwork,
  size: { x: number; y: number } | undefined,
  worldMat: Affine2D,
  boxOrigin: { x: number; y: number },
): FigJamVectorPath[] {
  const vertices = network.vertices ?? [];
  const first = vertices[0]?.position;
  if (!first) return [];
  const scale = computeNetworkScale(vertices, size);
  const xform = (p: { x: number; y: number }) => projectPoint(p, scale, worldMat, boxOrigin);

  const segments = network.segments ?? [];
  if (segments.length === 0) {
    const p = xform(first);
    return [{ data: `M ${fmt(p.x)} ${fmt(p.y)}` }];
  }
  const cmds = buildSegmentCommands(vertices, segments, xform);
  return cmds.length > 0 ? [{ data: cmds.join(" ") }] : [];
}
