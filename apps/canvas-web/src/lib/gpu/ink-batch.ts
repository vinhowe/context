import {
  createGpuExecTracker,
  formatSlowRenderPhase,
  type PassTimestampWrites,
  type RenderPhaseTimings,
} from "./gpu-pass-profiler.ts";
export { createGpuExecTracker, formatSlowRenderPhase, type RenderPhaseTimings };
import { DRAW_OP_FLOATS, DRAW_OP_GLYPH, DRAW_OP_IMAGE, DRAW_OP_INK, DRAW_OP_RECT } from "./types.ts";
import {
  beginColorPass,
  createPipeline,
  decodeDrawOp,
  type FrameUniformBuffers,
  type InkCompositePass,
  USAGE_COPY_DST,
  USAGE_UNIFORM,
} from "./webgpu-helpers.ts";
import type { GpuCommandEncoderLike, GpuDeviceLike, GpuPassLike, GpuPipelineLike } from "./webgpu-types.ts";

const BBOX_PAD_PX = 2;
const MAX_TRANSLUCENT_BATCH = 64;

export interface InkRunOp {
  start: number;
  count: number;
  opacity: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  compIdx: number;
}

/** Collect a contiguous run of `DRAW_OP_INK` ops starting at `startOffset` and advance `compIdx`. */
export function collectInkRun(
  ops: Float32Array,
  startOffset: number,
  initialCompIdx: number,
): { items: InkRunOp[]; nextOffset: number; nextCompIdx: number } {
  const items: InkRunOp[] = [];
  let offset = startOffset;
  let compIdx = initialCompIdx;
  while (offset + DRAW_OP_FLOATS <= ops.length) {
    const op = decodeDrawOp(ops, offset);
    if (op.kind !== DRAW_OP_INK) break;
    offset += DRAW_OP_FLOATS;
    if (op.count <= 0) continue;
    const isTranslucent = op.opacity < 0.999;
    items.push({ ...op, compIdx: isTranslucent ? compIdx++ : -1 });
  }
  return { items, nextOffset: offset, nextCompIdx: compIdx };
}

export type InkRunStep =
  | { readonly kind: "opaque"; readonly start: number; readonly count: number }
  | { readonly kind: "translucent_batch"; readonly items: readonly InkRunOp[]; readonly firstCompIdx: number };

function hasValidBounds(op: InkRunOp): boolean {
  return (
    Number.isFinite(op.minX) &&
    Number.isFinite(op.minY) &&
    Number.isFinite(op.maxX) &&
    Number.isFinite(op.maxY) &&
    op.maxX > op.minX &&
    op.maxY > op.minY
  );
}

/** True when two screen-space ink bounding boxes overlap (with 2px AA padding) or either is degenerate. */
export function inkBoundsOverlap(a: InkRunOp, b: InkRunOp): boolean {
  if (!hasValidBounds(a) || !hasValidBounds(b)) return true;
  return (
    a.minX - BBOX_PAD_PX <= b.maxX &&
    a.maxX + BBOX_PAD_PX >= b.minX &&
    a.minY - BBOX_PAD_PX <= b.maxY &&
    a.maxY + BBOX_PAD_PX >= b.minY
  );
}

function overlapsAny(candidate: InkRunOp, batch: readonly InkRunOp[]): boolean {
  for (const existing of batch) {
    if (inkBoundsOverlap(candidate, existing)) return true;
  }
  return false;
}

/**
 * Batch non-overlapping translucent ink ops within a contiguous `DRAW_OP_INK` run into shared
 * isolated scratch passes while preserving exact z-order against overlapping opaque and translucent strokes.
 */
export function planInkRunSteps(ops: readonly InkRunOp[]): InkRunStep[] {
  const steps: InkRunStep[] = [];
  let pending: InkRunOp[] = [];

  const flushPending = (): void => {
    const first = pending[0];
    if (!first) return;
    steps.push({ kind: "translucent_batch", items: pending, firstCompIdx: first.compIdx });
    pending = [];
  };

  for (const op of ops) {
    if (op.opacity >= 0.999) {
      if (pending.length > 0 && overlapsAny(op, pending)) flushPending();
      steps.push({ kind: "opaque", start: op.start, count: op.count });
      continue;
    }
    if (pending.length >= MAX_TRANSLUCENT_BATCH || overlapsAny(op, pending)) {
      flushPending();
    }
    pending.push(op);
  }
  flushPending();
  return steps;
}

/** Map a draw-op kind code to its diagnostic GPU pass label during split profiling frames. */
export function drawOpPassLabel(kind: number): string {
  if (kind === DRAW_OP_RECT) return "rect";
  if (kind === DRAW_OP_INK) return "ink";
  if (kind === DRAW_OP_IMAGE) return "image";
  if (kind === DRAW_OP_GLYPH) return "slug";
  return "main";
}

/** Switch to a fresh timestamped load pass on diagnostic split-probe frames when subsystem changes. */
export function maybeSwitchDiagnosticPass(
  encoder: GpuCommandEncoderLike,
  targetView: unknown,
  cur: { pass: GpuPassLike; label: string },
  next: { label: string; passWrites: (label: string) => PassTimestampWrites | undefined },
): { pass: GpuPassLike; label: string } {
  if (cur.label === next.label) return cur;
  cur.pass.end();
  return {
    pass: beginColorPass(encoder, targetView, "load", { timestampWrites: next.passWrites(next.label) }),
    label: next.label,
  };
}

/** Encode a planned ink run into the active WebGPU pass, batching disjoint translucent strokes. */
export function encodePlannedInkRun(
  encoder: GpuCommandEncoderLike,
  mainView: unknown,
  pass: GpuPassLike,
  ctx: {
    items: readonly InkRunOp[];
    inkPipeline: GpuPipelineLike;
    inkBindGroup: unknown;
    compositePass: InkCompositePass;
    passWrites?: ((label: string) => PassTimestampWrites | undefined) | undefined;
  },
): GpuPassLike {
  let cur = pass;
  let inkBound = false;
  for (const step of planInkRunSteps(ctx.items)) {
    if (step.kind === "translucent_batch") {
      cur = ctx.compositePass.encodeIsolatedBatch(encoder, mainView, cur, {
        pipeline: ctx.inkPipeline,
        bindGroup: ctx.inkBindGroup,
        items: step.items,
        firstCompIdx: step.firstCompIdx,
        passWrites: ctx.passWrites,
      });
      inkBound = false;
      continue;
    }
    if (!inkBound) {
      cur.setPipeline(ctx.inkPipeline);
      cur.setBindGroup(0, ctx.inkBindGroup);
      inkBound = true;
    }
    cur.draw(6, step.count, 0, step.start);
  }
  return cur;
}

export interface DrawOpsEncodeTargets {
  rectPipeline: GpuPipelineLike;
  rectBindGroup: unknown;
  inkPipeline: GpuPipelineLike;
  inkBindGroup: unknown;
  compositePass: InkCompositePass;
  encodeImage: (pass: GpuPassLike, start: number, count: number) => void;
  encodeGlyph: (pass: GpuPassLike, start: number, count: number) => void;
  passWrites?: ((label: string) => PassTimestampWrites | undefined) | undefined;
}

function encodeNonInkDrawOp(
  pass: GpuPassLike,
  op: { kind: number; start: number; count: number },
  t: DrawOpsEncodeTargets,
): void {
  if (op.kind === DRAW_OP_RECT) {
    pass.setPipeline(t.rectPipeline);
    pass.setBindGroup(0, t.rectBindGroup);
    pass.draw(6, op.count, 0, op.start);
  } else if (op.kind === DRAW_OP_IMAGE) {
    t.encodeImage(pass, op.start, op.count);
  } else if (op.kind === DRAW_OP_GLYPH) {
    t.encodeGlyph(pass, op.start, op.count);
  }
}

/** Encode a slice of unified Rust draw ops with batched translucent ink and optional diagnostic pass splits. */
export function encodeFrameDrawOps(
  encoder: GpuCommandEncoderLike,
  args: {
    targetView: unknown;
    initialPass: GpuPassLike;
    ops: Float32Array;
    initialCompIdx: number;
    splitLabel: string | null;
  },
  targets: DrawOpsEncodeTargets,
): { pass: GpuPassLike; compIdx: number } {
  let pass = args.initialPass;
  let curLabel = args.splitLabel;
  let compIdx = args.initialCompIdx;
  let i = 0;
  while (i + DRAW_OP_FLOATS <= args.ops.length) {
    const op = decodeDrawOp(args.ops, i);
    if (curLabel !== null && op.count > 0 && targets.passWrites) {
      const switched = maybeSwitchDiagnosticPass(
        encoder,
        args.targetView,
        { pass, label: curLabel },
        { label: drawOpPassLabel(op.kind), passWrites: targets.passWrites },
      );
      pass = switched.pass;
      curLabel = switched.label;
    }
    if (op.kind === DRAW_OP_INK) {
      const run = collectInkRun(args.ops, i, compIdx);
      pass = encodePlannedInkRun(encoder, args.targetView, pass, {
        items: run.items,
        inkPipeline: targets.inkPipeline,
        inkBindGroup: targets.inkBindGroup,
        compositePass: targets.compositePass,
        passWrites: targets.passWrites,
      });
      if (curLabel !== null && run.nextCompIdx > compIdx) curLabel = "comp";
      compIdx = run.nextCompIdx;
      i = run.nextOffset;
      continue;
    }
    i += DRAW_OP_FLOATS;
    if (op.count > 0) encodeNonInkDrawOp(pass, op, targets);
  }
  return { pass, compIdx };
}

export interface CorePipelines {
  uniforms: FrameUniformBuffers;
  gridPipeline: GpuPipelineLike;
  rectPipeline: GpuPipelineLike;
  inkPipeline: GpuPipelineLike;
  reticlePipeline: GpuPipelineLike;
  gridBindGroup: unknown;
  reticleBindGroup: unknown;
}

/** Allocate camera/reticle uniforms and core WebGPU pipelines for `WebGpuSurfaceRenderer`. */
export function createCorePipelines(
  device: GpuDeviceLike,
  format: string,
  shaders: { grid: string; rect: string; ink: string; reticle: string },
): CorePipelines {
  const uniformBuf = device.createBuffer({ size: 32, usage: USAGE_UNIFORM | USAGE_COPY_DST });
  const reticleBuf = device.createBuffer({ size: 32, usage: USAGE_UNIFORM | USAGE_COPY_DST });
  const gridPipeline = createPipeline(device, shaders.grid, format, "none");
  const rectPipeline = createPipeline(device, shaders.rect, format, "straight");
  const inkPipeline = createPipeline(device, shaders.ink, format, "straight");
  const reticlePipeline = createPipeline(device, shaders.reticle, format, "straight");
  return {
    uniforms: { uniformBuf, reticleBuf, uniformScratch: new Float32Array(8), reticleScratch: new Float32Array(8) },
    gridPipeline,
    rectPipeline,
    inkPipeline,
    reticlePipeline,
    gridBindGroup: device.createBindGroup({
      layout: gridPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniformBuf } }],
    }),
    reticleBindGroup: device.createBindGroup({
      layout: reticlePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuf } },
        { binding: 1, resource: { buffer: reticleBuf } },
      ],
    }),
  };
}
