import {
  type BezierSegmentData,
  buildCurveFrames,
  clamp,
  type CurveFrame,
  partitionStrokes,
  sampleStrokeCurve,
  type ToolbarIconsAsset,
  type Vec3,
  vDist,
  vNorm,
} from "#lib/gpu/toolbar-3d-curves";

export type { ToolbarIconsAsset } from "#lib/gpu/toolbar-3d-curves";

export interface IconMeshRange {
  readonly id: string;
  readonly indexStart: number;
  readonly indexCount: number;
}

export interface ToolbarMeshGeometry {
  readonly vertData: Float32Array;
  readonly idxData: Uint32Array;
  readonly vertCount: number;
  readonly ranges: readonly IconMeshRange[];
}

interface ChunkRef {
  readonly start: number;
  readonly count: number;
}

interface RingSpec {
  readonly c: Vec3;
  readonly r: number;
  readonly U: Vec3;
  readonly V: Vec3;
  readonly chunk: ChunkRef;
}

interface CapSpec {
  readonly center: Vec3;
  readonly r: number;
  readonly U: Vec3;
  readonly V: Vec3;
  readonly dir: Vec3;
  readonly ringBase: number;
  readonly chunk: ChunkRef;
}

const SIDES = 24;
const CAP_STACKS = 6;

class TubeMeshBuilder {
  readonly verts: number[] = [];
  readonly indices: number[] = [];

  pushVert(p: Vec3, n: Vec3, r: number, chunk: ChunkRef): number {
    const idx = this.verts.length / 12;
    const zHere = p[2] - n[2] * r;
    const zNorm = clamp(zHere / 4.65, -1.0, 1.0);
    this.verts.push(p[0], p[1], p[2], zNorm, n[0], n[1], n[2], r, chunk.start, chunk.count, zHere, 0);
    return idx;
  }

  connectRings(r0: number, r1: number): void {
    for (let j = 0; j < SIDES; j++) {
      const jn = (j + 1) % SIDES;
      this.indices.push(r0 + j, r1 + j, r0 + jn, r0 + jn, r1 + j, r1 + jn);
    }
  }

  emitSphere(center: Vec3, r: number, chunk: ChunkRef): void {
    const slices = 20;
    const stacks = 12;
    const base = this.verts.length / 12;
    for (let st = 0; st <= stacks; st++) {
      const phi = (st / stacks) * Math.PI;
      const sp = Math.sin(phi);
      const cp = Math.cos(phi);
      for (let sl = 0; sl <= slices; sl++) {
        const th = (sl / slices) * Math.PI * 2;
        const n: Vec3 = [sp * Math.cos(th), sp * Math.sin(th), cp];
        this.pushVert([center[0] + r * n[0], center[1] + r * n[1], center[2] + r * n[2]], n, r, chunk);
      }
    }
    const stride = slices + 1;
    for (let st = 0; st < stacks; st++) {
      for (let sl = 0; sl < slices; sl++) {
        const a = base + st * stride + sl;
        const b = a + stride;
        this.indices.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }

  emitCap(spec: CapSpec): void {
    const { center, r, U, V, dir, chunk } = spec;
    let prevRing = spec.ringBase;
    for (let s = 1; s < CAP_STACKS; s++) {
      const phi = (s / CAP_STACKS) * (Math.PI * 0.5);
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      const curRing = this.verts.length / 12;
      for (let j = 0; j < SIDES; j++) {
        const th = (j / SIDES) * Math.PI * 2;
        const ct = Math.cos(th);
        const st = Math.sin(th);
        const rad: Vec3 = [ct * U[0] + st * V[0], ct * U[1] + st * V[1], ct * U[2] + st * V[2]];
        const n = vNorm([cp * rad[0] + sp * dir[0], cp * rad[1] + sp * dir[1], cp * rad[2] + sp * dir[2]]);
        this.pushVert([center[0] + r * n[0], center[1] + r * n[1], center[2] + r * n[2]], n, r, chunk);
      }
      this.connectRings(prevRing, curRing);
      prevRing = curRing;
    }
    const pole = this.pushVert([center[0] + r * dir[0], center[1] + r * dir[1], center[2] + r * dir[2]], dir, r, chunk);
    for (let j = 0; j < SIDES; j++) {
      this.indices.push(prevRing + j, pole, prevRing + ((j + 1) % SIDES));
    }
  }

  emitStroke(stroke: readonly BezierSegmentData[], chunk: ChunkRef): void {
    const first = stroke[0];
    const last = stroke.at(-1);
    if (!first || !last) return;
    const r = first.r;
    if (stroke.length === 1 && vDist(first.A, first.C) < 0.6) {
      this.emitSphere(
        [0.5 * (first.A[0] + first.C[0]), 0.5 * (first.A[1] + first.C[1]), 0.5 * (first.A[2] + first.C[2])],
        r,
        chunk,
      );
      return;
    }

    const closed = vDist(last.C, first.A) < 0.08;
    const { pts, tans } = sampleStrokeCurve(stroke, closed);
    const frames = buildCurveFrames(pts, tans, closed);
    if (frames.length < 2) return;

    const rings = frames.map((frame) => ({
      frame,
      base: this.emitRing({ c: frame.p, r, U: frame.U, V: frame.V, chunk }),
    }));
    this.connectRingLoop(rings, closed);
    if (!closed) this.emitEndCaps(rings, r, chunk);
  }

  private connectRingLoop(rings: readonly { frame: CurveFrame; base: number }[], closed: boolean): void {
    const segCount = closed ? rings.length : rings.length - 1;
    for (let k = 0; k < segCount; k++) {
      const a = rings[k];
      const b = rings[(k + 1) % rings.length];
      if (a && b) this.connectRings(a.base, b.base);
    }
  }

  private emitEndCaps(rings: readonly { frame: CurveFrame; base: number }[], r: number, chunk: ChunkRef): void {
    const head = rings[0];
    const tail = rings.at(-1);
    if (head) {
      const { frame, base } = head;
      this.emitCap({
        center: frame.p,
        r,
        U: frame.U,
        V: frame.V,
        dir: [-frame.t[0], -frame.t[1], -frame.t[2]],
        ringBase: base,
        chunk,
      });
    }
    if (tail) {
      const { frame, base } = tail;
      this.emitCap({ center: frame.p, r, U: frame.U, V: frame.V, dir: frame.t, ringBase: base, chunk });
    }
  }

  private emitRing(spec: RingSpec): number {
    const { c, r, U, V, chunk } = spec;
    const base = this.verts.length / 12;
    for (let j = 0; j < SIDES; j++) {
      const th = (j / SIDES) * Math.PI * 2;
      const ct = Math.cos(th);
      const st = Math.sin(th);
      const n: Vec3 = [ct * U[0] + st * V[0], ct * U[1] + st * V[1], ct * U[2] + st * V[2]];
      this.pushVert([c[0] + r * n[0], c[1] + r * n[1], c[2] + r * n[2]], n, r, chunk);
    }
    return base;
  }
}

export function buildToolbarTubeMeshes(asset: ToolbarIconsAsset): ToolbarMeshGeometry {
  const builder = new TubeMeshBuilder();
  const ranges: IconMeshRange[] = [];

  for (const ic of asset.icons) {
    const idxStart = builder.indices.length;
    const chunk: ChunkRef = { start: ic.chunkStart, count: ic.chunkCount };
    const bezs = asset.beziers.slice(ic.bezStart, ic.bezStart + ic.bezCount);
    for (const stroke of partitionStrokes(bezs)) {
      builder.emitStroke(stroke, chunk);
    }
    ranges.push({ id: ic.id, indexStart: idxStart, indexCount: builder.indices.length - idxStart });
  }

  return {
    vertData: new Float32Array(builder.verts),
    idxData: new Uint32Array(builder.indices),
    vertCount: builder.verts.length / 12,
    ranges,
  };
}
