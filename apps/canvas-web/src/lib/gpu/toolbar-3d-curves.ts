export type Vec3 = readonly [number, number, number];
export type MutVec3 = [number, number, number];

export interface BezierSegmentData {
  readonly A: Vec3;
  readonly B: Vec3;
  readonly C: Vec3;
  readonly r: number;
}

interface BezierChunkData {
  readonly bmin: Vec3;
  readonly bmax: Vec3;
  readonly start: number;
  readonly count: number;
}

export interface ToolbarIconMeta {
  readonly id: string;
  readonly name: string;
  readonly shortcut: string;
  readonly bezStart: number;
  readonly bezCount: number;
  readonly chunkStart: number;
  readonly chunkCount: number;
  readonly rEst: number;
}

export interface ToolbarIconsAsset {
  readonly icons: readonly ToolbarIconMeta[];
  readonly chunks: readonly BezierChunkData[];
  readonly beziers: readonly BezierSegmentData[];
}

function vDot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vCross(a: Vec3, b: Vec3): MutVec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function vNorm(a: Vec3): MutVec3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-8 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
}

export function vDist(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

function projectOrtho(prevU: Vec3, tangent: Vec3): MutVec3 {
  const dot = vDot(prevU, tangent);
  return vNorm([prevU[0] - tangent[0] * dot, prevU[1] - tangent[1] * dot, prevU[2] - tangent[2] * dot]);
}

export function partitionStrokes(bezs: readonly BezierSegmentData[]): BezierSegmentData[][] {
  const strokes: BezierSegmentData[][] = [];
  let cur: BezierSegmentData[] = [];
  for (const bz of bezs) {
    const prev = cur[cur.length - 1];
    if (prev && (vDist(prev.C, bz.A) > 0.08 || Math.abs(prev.r - bz.r) > 0.08)) {
      strokes.push(cur);
      cur = [];
    }
    cur.push(bz);
  }
  if (cur.length > 0) strokes.push(cur);
  return strokes;
}

export function sampleStrokeCurve(
  stroke: readonly BezierSegmentData[],
  closed: boolean,
): { pts: Vec3[]; tans: Vec3[] } {
  const pts: Vec3[] = [];
  const tans: Vec3[] = [];
  for (let bi = 0; bi < stroke.length; bi++) {
    const seg = stroke[bi];
    if (!seg) continue;
    const { A, B, C } = seg;
    const steps = Math.max(3, Math.ceil((vDist(A, B) + vDist(B, C)) / 1.5));
    const endS = !closed && bi === stroke.length - 1 ? steps : steps - 1;
    for (let s = 0; s <= endS; s++) {
      const t = s / steps;
      const omt = 1 - t;
      pts.push([
        omt * omt * A[0] + 2 * omt * t * B[0] + t * t * C[0],
        omt * omt * A[1] + 2 * omt * t * B[1] + t * t * C[1],
        omt * omt * A[2] + 2 * omt * t * B[2] + t * t * C[2],
      ]);
      tans.push(
        vNorm([
          2 * omt * (B[0] - A[0]) + 2 * t * (C[0] - B[0]),
          2 * omt * (B[1] - A[1]) + 2 * t * (C[1] - B[1]),
          2 * omt * (B[2] - A[2]) + 2 * t * (C[2] - B[2]),
        ]),
      );
    }
  }
  return { pts, tans };
}

export interface CurveFrame {
  readonly p: Vec3;
  readonly t: Vec3;
  readonly U: Vec3;
  readonly V: Vec3;
}

export function buildCurveFrames(pts: readonly Vec3[], tans: readonly Vec3[], closed: boolean): readonly CurveFrame[] {
  const t0 = tans[0];
  if (!t0) return [];
  const ref: Vec3 = Math.abs(t0[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u0 = vNorm(vCross(t0, ref));
  const v0 = vCross(t0, u0);
  const Us: MutVec3[] = [u0];
  const Vs: MutVec3[] = [v0];

  let prevU = u0;
  for (const tk of tans.slice(1)) {
    const uk = projectOrtho(prevU, tk);
    Us.push(uk);
    Vs.push(vCross(tk, uk));
    prevU = uk;
  }
  if (closed) closeFrameTwist(Us, Vs, projectOrtho(prevU, t0));

  const frames: CurveFrame[] = [];
  for (const [k, p] of pts.entries()) {
    const t = tans[k];
    const U = Us[k];
    const V = Vs[k];
    if (t && U && V) frames.push({ p, t, U, V });
  }
  return frames;
}

function closeFrameTwist(Us: MutVec3[], Vs: MutVec3[], uWrap: Vec3): void {
  const u0 = Us[0];
  const v0 = Vs[0];
  if (!u0 || !v0) return;
  const dTheta = Math.atan2(vDot(uWrap, v0), vDot(uWrap, u0));
  const count = Us.length;
  for (let k = 1; k < count; k++) {
    const uk = Us[k];
    const vk = Vs[k];
    if (!uk || !vk) continue;
    const ang = -dTheta * (k / count);
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    Us[k] = [uk[0] * ca + vk[0] * sa, uk[1] * ca + vk[1] * sa, uk[2] * ca + vk[2] * sa];
    Vs[k] = [vk[0] * ca - uk[0] * sa, vk[1] * ca - uk[1] * sa, vk[2] * ca - uk[2] * sa];
  }
}
