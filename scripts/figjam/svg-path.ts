import { parseSvgSubpaths } from "../lib/svg-path.ts";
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
    for (const sp of parseSvgSubpaths(vp.data, { minPointDist: 0, strict: false })) {
      const raw: Point2D[] = sp.pts.map(([x, y]) => ({ x, y }));
      const first = raw[0];
      const last = raw[raw.length - 1];
      if (sp.closed && first && last && Math.hypot(first.x - last.x, first.y - last.y) > 0.25) {
        raw.push({ ...first });
      }
      const simplified = simplifyPolyline(raw);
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
