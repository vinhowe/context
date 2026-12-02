export type Vec3 = readonly [number, number, number];
export type MutVec3 = [number, number, number];

export interface BezierSegmentData {
  readonly A: Vec3;
  readonly B: Vec3;
  readonly C: Vec3;
  readonly r: number;
}

export interface BezierChunkData {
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

export function vDot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function vCross(a: Vec3, b: Vec3): MutVec3 {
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
    const { A, B, C } = stroke[bi]!;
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

export function buildParallelFrames(tans: readonly Vec3[], closed: boolean): { Us: MutVec3[]; Vs: MutVec3[] } {
  const N = tans.length;
  const Us: MutVec3[] = new Array(N);
  const Vs: MutVec3[] = new Array(N);
  const t0 = tans[0]!;
  const ref: Vec3 = Math.abs(t0[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  Us[0] = vNorm(vCross(t0, ref));
  Vs[0] = vCross(t0, Us[0]);

  for (let k = 1; k < N; k++) {
    Us[k] = projectOrtho(Us[k - 1]!, tans[k]!);
    Vs[k] = vCross(tans[k]!, Us[k]!);
  }
  if (closed) {
    const uWrap = projectOrtho(Us[N - 1]!, t0);
    const dTheta = Math.atan2(vDot(uWrap, Vs[0]!), vDot(uWrap, Us[0]!));
    for (let k = 1; k < N; k++) {
      const ang = -dTheta * (k / N);
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const uk = Us[k]!;
      const vk = Vs[k]!;
      Us[k] = [uk[0] * ca + vk[0] * sa, uk[1] * ca + vk[1] * sa, uk[2] * ca + vk[2] * sa];
      Vs[k] = [vk[0] * ca - uk[0] * sa, vk[1] * ca - uk[1] * sa, vk[2] * ca - uk[2] * sa];
    }
  }
  return { Us, Vs };
}
