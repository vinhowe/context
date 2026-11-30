import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SlugPass } from "./slug-pass.ts";
import { GLYPH_FLOATS_PER_INSTANCE, SLUG_FLOATS_PER_CURVE, SLUG_WGSL } from "./slug-shader.ts";
import type { FrameView } from "./types.ts";
import type { GpuBufferLike, GpuDeviceLike, GpuPassLike } from "./webgpu-types.ts";

interface WriteCall {
  buffer: GpuBufferLike;
  offset: number;
  length: number;
  byteLength: number;
  firstValue: number;
}

interface DrawCall {
  bindGroup0: unknown;
  vertexCount: number;
  instanceCount: number;
  firstInstance: number;
}

function makeFakeSlugGpu() {
  const createdBuffers: (GpuBufferLike & { id: number; destroyed: boolean })[] = [];
  const writes: WriteCall[] = [];
  const bindGroups: { entries: { binding: number; resource: { buffer: GpuBufferLike } }[] }[] = [];
  let nextId = 1;

  const uniformBuf: GpuBufferLike = { size: 32, destroy: () => undefined };
  const device: GpuDeviceLike = {
    queue: {
      writeBuffer: (buffer, offset, data) => {
        const view = ArrayBuffer.isView(data)
          ? new Float32Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 4))
          : new Float32Array(data);
        const u32View = ArrayBuffer.isView(data)
          ? new Uint32Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 4))
          : new Uint32Array(data);
        const firstValue = data instanceof Uint32Array ? (u32View[0] ?? 0) : (view[0] ?? 0);
        writes.push({
          buffer,
          offset,
          length: data instanceof Uint32Array ? data.length : view.length,
          byteLength: data.byteLength,
          firstValue,
        });
      },
      writeTexture: () => undefined,
      copyExternalImageToTexture: () => undefined,
      submit: () => undefined,
    },
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: (idx) => ({ groupLayout: idx }) }),
    createBuffer: ({ size }) => {
      const buf = { id: nextId++, size, destroyed: false, destroy: () => void (buf.destroyed = true) };
      createdBuffers.push(buf);
      return buf;
    },
    createTexture: (desc) => ({
      width: desc.size[0],
      height: desc.size[1],
      createView: () => ({}),
      destroy: () => undefined,
    }),
    createSampler: () => ({}),
    createBindGroup: (desc) => {
      const typed = desc as { entries: { binding: number; resource: { buffer: GpuBufferLike } }[] };
      bindGroups.push(typed);
      return typed;
    },
    createCommandEncoder: () => ({
      beginRenderPass: () => ({
        setPipeline: () => undefined,
        setBindGroup: () => undefined,
        draw: () => undefined,
        end: () => undefined,
      }),
      finish: () => ({}),
    }),
    destroy: () => undefined,
  };

  function recordPass() {
    const draws: DrawCall[] = [];
    let currentBg0: unknown = null;
    const pass: GpuPassLike = {
      setPipeline: () => undefined,
      setBindGroup: (idx, group) => {
        if (idx === 0) currentBg0 = group;
      },
      draw: (vertexCount, instanceCount = 1, _fv = 0, firstInstance = 0) => {
        draws.push({ bindGroup0: currentBg0, vertexCount, instanceCount, firstInstance });
      },
      end: () => undefined,
    };
    return { pass, draws };
  }

  return { device, uniformBuf, createdBuffers, writes, bindGroups, recordPass };
}

function makeSlugFrame(glyphCount: number, curveFloats: number, bandU32s: number, slugEpoch = 1n): FrameView {
  const glyphs = new Float32Array(glyphCount * GLYPH_FLOATS_PER_INSTANCE);
  const slugCurves = new Float32Array(curveFloats);
  for (let i = 0; i < curveFloats; i++) slugCurves[i] = i + 1;
  const slugBands = new Uint32Array(bandU32s);
  for (let i = 0; i < bandU32s; i++) slugBands[i] = i + 100;
  return {
    originX: 0,
    originY: 0,
    zoom: 1,
    viewportW: 800,
    viewportH: 600,
    dpr: 1,
    isDark: false,
    rects: new Float32Array(0),
    inkSegments: new Float32Array(0),
    drawOps: new Float32Array(0),
    glyphs,
    slugCurves,
    slugBands,
    slugEpoch,
    imageQuads: new Float32Array(0),
    imageAssets: [],
    imageAssetsEpoch: 0n,
    reticle: null,
  };
}

void describe("SlugPass", () => {
  void it("performs incremental tail uploads and skips curve/band writes on warm frames", () => {
    const gpu = makeFakeSlugGpu();
    const pass = new SlugPass(gpu.device, "bgra8unorm", gpu.uniformBuf);
    const curveBuf = gpu.createdBuffers[1]!;
    const bandBuf = gpu.createdBuffers[2]!;

    pass.prepare(makeSlugFrame(2, SLUG_FLOATS_PER_CURVE * 2, 8, 1n));
    const curveWrites1 = gpu.writes.filter((w) => w.buffer === curveBuf);
    const bandWrites1 = gpu.writes.filter((w) => w.buffer === bandBuf);
    assert.equal(curveWrites1.length, 1);
    assert.equal(curveWrites1[0]!.offset, 0);
    assert.equal(curveWrites1[0]!.length, 16);
    assert.equal(bandWrites1.length, 1);
    assert.equal(bandWrites1[0]!.offset, 0);
    assert.equal(bandWrites1[0]!.length, 8);

    gpu.writes.length = 0;
    pass.prepare(makeSlugFrame(2, SLUG_FLOATS_PER_CURVE * 2, 8, 1n));
    assert.equal(gpu.writes.filter((w) => w.buffer === curveBuf || w.buffer === bandBuf).length, 0);

    gpu.writes.length = 0;
    pass.prepare(makeSlugFrame(3, SLUG_FLOATS_PER_CURVE * 3, 12, 1n));
    const curveWrites3 = gpu.writes.filter((w) => w.buffer === curveBuf);
    const bandWrites3 = gpu.writes.filter((w) => w.buffer === bandBuf);
    assert.equal(curveWrites3.length, 1);
    assert.equal(curveWrites3[0]!.offset, 16 * 4);
    assert.equal(curveWrites3[0]!.length, 8);
    assert.equal(curveWrites3[0]!.firstValue, 17);
    assert.equal(bandWrites3.length, 1);
    assert.equal(bandWrites3[0]!.offset, 8 * 4);
    assert.equal(bandWrites3[0]!.length, 4);
    assert.equal(bandWrites3[0]!.firstValue, 108);
    pass.dispose();
  });

  void it("reallocates power-of-two buffers, performs full re-upload, and rebuilds bindGroup on growth", () => {
    const gpu = makeFakeSlugGpu();
    const pass = new SlugPass(gpu.device, "bgra8unorm", gpu.uniformBuf);
    assert.equal(gpu.bindGroups.length, 1);

    pass.prepare(makeSlugFrame(1, 16, 8, 1n));
    gpu.writes.length = 0;

    pass.prepare(makeSlugFrame(1, 1200, 1200, 1n));
    assert.equal(gpu.bindGroups.length, 2);
    const latestGroup = gpu.bindGroups[1]!;
    const newCurveBuf = latestGroup.entries[2]!.resource.buffer;
    const newBandBuf = latestGroup.entries[3]!.resource.buffer;
    assert.equal(newCurveBuf.size, 8192);
    assert.equal(newBandBuf.size, 8192);
    assert.equal(gpu.createdBuffers[1]!.destroyed, true);
    assert.equal(gpu.createdBuffers[2]!.destroyed, true);

    const curveUpload = gpu.writes.find((w) => w.buffer === newCurveBuf)!;
    const bandUpload = gpu.writes.find((w) => w.buffer === newBandBuf)!;
    assert.equal(curveUpload.offset, 0);
    assert.equal(curveUpload.length, 1200);
    assert.equal(bandUpload.offset, 0);
    assert.equal(bandUpload.length, 1200);
    pass.dispose();
  });

  void it("resets upload cursors on slugEpoch change or buffer shrink", () => {
    const gpu = makeFakeSlugGpu();
    const pass = new SlugPass(gpu.device, "bgra8unorm", gpu.uniformBuf);
    const curveBuf = gpu.createdBuffers[1]!;
    const bandBuf = gpu.createdBuffers[2]!;

    pass.prepare(makeSlugFrame(1, 16, 10, 1n));
    gpu.writes.length = 0;

    pass.prepare(makeSlugFrame(1, 24, 14, (2n << 32n) | 0n));
    const epochCurveWrite = gpu.writes.find((w) => w.buffer === curveBuf)!;
    const epochBandWrite = gpu.writes.find((w) => w.buffer === bandBuf)!;
    assert.equal(epochCurveWrite.offset, 0);
    assert.equal(epochCurveWrite.length, 24);
    assert.equal(epochBandWrite.offset, 0);
    assert.equal(epochBandWrite.length, 14);

    gpu.writes.length = 0;
    pass.prepare(makeSlugFrame(1, 8, 4, (2n << 32n) | 0n));
    const shrinkCurveWrite = gpu.writes.find((w) => w.buffer === curveBuf)!;
    const shrinkBandWrite = gpu.writes.find((w) => w.buffer === bandBuf)!;
    assert.equal(shrinkCurveWrite.offset, 0);
    assert.equal(shrinkCurveWrite.length, 8);
    assert.equal(shrinkBandWrite.offset, 0);
    assert.equal(shrinkBandWrite.length, 4);
    pass.dispose();
  });

  void it("clamps encode() draw ranges and ignores empty or out-of-bounds ops", () => {
    const gpu = makeFakeSlugGpu();
    const pass = new SlugPass(gpu.device, "bgra8unorm", gpu.uniformBuf);

    const emptyRec = gpu.recordPass();
    pass.prepare(makeSlugFrame(0, 0, 0, 1n));
    pass.encode(emptyRec.pass, 0, 3);
    assert.equal(emptyRec.draws.length, 0);

    pass.prepare(makeSlugFrame(5, 16, 8, 1n));
    const rec = gpu.recordPass();
    pass.encode(rec.pass, 2, 10);
    pass.encode(rec.pass, -1, 2);
    pass.encode(rec.pass, 5, 1);
    assert.equal(rec.draws.length, 1);
    assert.deepEqual(rec.draws[0], {
      bindGroup0: gpu.bindGroups[0],
      vertexCount: 6,
      instanceCount: 3,
      firstInstance: 2,
    });
    pass.dispose();
  });
});

function f32(x: number): number {
  return Math.fround(x);
}

function calcRootCodeF32(y0: number, y1: number, y2: number): number {
  const shift = (y0 > 0 ? 2 : 0) | (y1 > 0 ? 4 : 0) | (y2 > 0 ? 8 : 0);
  return (0x2e74 >> shift) & 3;
}

function solveRootsF32(aIn: number, bIn: number, cIn: number): [number, number] {
  const a = f32(aIn);
  const b = f32(bIn);
  const c = f32(cIn);
  if (Math.abs(a) < 1e-5) {
    if (Math.abs(b) > 1e-8) {
      const tLin = f32(c / f32(2 * b));
      return [tLin, tLin];
    }
    if (Math.abs(a) <= 1e-12) return [0, 0];
  }
  const disc = f32(f32(b * b) - f32(a * c));
  if (disc < 0) {
    const tTan = Math.abs(a) > 1e-12 ? f32(b / a) : 0;
    return [tTan, tTan];
  }
  const d = f32(Math.sqrt(disc));
  if (b >= 0) {
    const s = f32(b + d);
    return s === 0 ? [0, 0] : [f32(c / s), f32(s / a)];
  }
  const s = f32(b - d);
  return [f32(s / a), f32(c / s)];
}

function evalCurveHCov(p0: [number, number], p1: [number, number], p2: [number, number]): number {
  const a0 = f32(p0[0] - 2 * p1[0] + p2[0]);
  const a1 = f32(p0[1] - 2 * p1[1] + p2[1]);
  const b0 = f32(p0[0] - p1[0]);
  const b1 = f32(p0[1] - p1[1]);
  const code = calcRootCodeF32(p0[1], p1[1], p2[1]);
  if (code === 0) return 0;
  const [t1, t2] = solveRootsF32(a1, b1, p0[1]);
  let cov = 0;
  if ((code & 1) !== 0) {
    const x1 = f32(f32(f32(a0 * t1 - 2 * b0) * t1) + p0[0]);
    cov -= Math.max(0, Math.min(1, x1 + 0.5));
  }
  if ((code & 2) !== 0) {
    const x2 = f32(f32(f32(a0 * t2 - 2 * b0) * t2) + p0[0]);
    cov += Math.max(0, Math.min(1, x2 + 0.5));
  }
  return cov;
}

void describe("SLUG_WGSL root solver parity", () => {
  void it("uses Citardauq and safe near-linear / horizontal-tangent guards in WGSL", () => {
    assert.match(SLUG_WGSL, /return vec2<f32>\(c \/ s, s \/ a\);/);
    assert.match(SLUG_WGSL, /return vec2<f32>\(s \/ a, c \/ s\);/);
    assert.match(SLUG_WGSL, /if \(abs\(b\) > 1e-8\)/);
    assert.match(SLUG_WGSL, /if \(abs\(a\) <= 1e-12\)/);
    assert.match(SLUG_WGSL, /if \(disc < 0\.0\)/);
  });

  void it("handles shallow quadratics, horizontal tangents, endpoints, and inverted winding", () => {
    const [shallowT1] = solveRootsF32(2e-5, 1.0, 1e-4);
    assert.ok(Math.abs(shallowT1 - 5e-5) < 1e-7, `shallow root mismatch: ${shallowT1}`);

    const [horizT1, horizT2] = solveRootsF32(-2e-6, 0.0, 1e-6);
    assert.ok(Math.abs(horizT1 - Math.SQRT1_2) < 1e-6, `horiz t1 mismatch: ${horizT1}`);
    assert.ok(Math.abs(horizT2 + Math.SQRT1_2) < 1e-6, `horiz t2 mismatch: ${horizT2}`);
    assert.equal(calcRootCodeF32(1e-6, 1e-6, -1e-6), 1);

    assert.equal(evalCurveHCov([0.2, 2.0], [0.2, -1.0], [0.2, 2.0]), 0);

    const up = evalCurveHCov([0.2, 0.0], [0.2, 0.5], [0.2, 1.0]);
    const down = evalCurveHCov([0.2, 1.0], [0.2, 0.5], [0.2, 0.0]);
    assert.ok(up > 0 && Math.abs(up + down) < 1e-6, `endpoint sign symmetry failed: ${up}, ${down}`);

    const ccw = evalCurveHCov([0.1, -1], [0.3, 0], [0.1, 1]) + evalCurveHCov([-0.1, 1], [-0.3, 0], [-0.1, -1]);
    const cw = evalCurveHCov([0.1, 1], [0.3, 0], [0.1, -1]) + evalCurveHCov([-0.1, -1], [-0.3, 0], [-0.1, 1]);
    assert.ok(ccw > 0 && Math.abs(ccw + cw) < 1e-6, `winding reversal symmetry failed: ${ccw}, ${cw}`);
  });
});
