import {
  type CorePipelines,
  createCorePipelines,
  createGpuExecTracker,
  formatSlowRenderPhase,
  type PassTimestampWrites,
} from "./gpu-pass-profiler.ts";
import { ATLAS_TILE_OFFSCREEN, type TranslucentStrokeAtlas } from "./ink-atlas.ts";
export { type CorePipelines, createCorePipelines, createGpuExecTracker, formatSlowRenderPhase };
import { DRAW_OP_FLOATS, DRAW_OP_GLYPH, DRAW_OP_IMAGE, DRAW_OP_INK, DRAW_OP_RECT } from "./types.ts";
import { beginColorPass, decodeDrawOp, type InkCompositePass } from "./webgpu-helpers.ts";
import type { GpuCommandEncoderLike, GpuPassLike, GpuPipelineLike } from "./webgpu-types.ts";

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
function collectInkRun(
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
function inkBoundsOverlap(a: InkRunOp, b: InkRunOp): boolean {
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
function drawOpPassLabel(kind: number): string {
  if (kind === DRAW_OP_RECT) return "rect";
  if (kind === DRAW_OP_INK) return "ink";
  if (kind === DRAW_OP_IMAGE) return "image";
  if (kind === DRAW_OP_GLYPH) return "slug";
  return "main";
}

/** Switch to a fresh timestamped load pass on diagnostic split-probe frames when subsystem changes. */
function maybeSwitchDiagnosticPass(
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

/** Encode a planned ink run into the active WebGPU pass, compositing atlas-packed strokes inline without pass splits. */
function encodePlannedInkRun(
  encoder: GpuCommandEncoderLike,
  mainView: unknown,
  pass: GpuPassLike,
  ctx: {
    items: readonly InkRunOp[];
    inkPipeline: GpuPipelineLike;
    inkBindGroup: unknown;
    compositePass: InkCompositePass;
    strokeAtlas?: TranslucentStrokeAtlas | undefined;
    passWrites?: ((label: string) => PassTimestampWrites | undefined) | undefined;
  },
): { pass: GpuPassLike; brokePass: boolean } {
  const atlas = ctx.strokeAtlas;
  if (atlas && !atlas.hasOverflow) {
    return { pass: atlas.encodeFastInkRun(pass, ctx.items, ctx), brokePass: false };
  }
  return encodeMixedInkRun(encoder, mainView, pass, ctx);
}

interface MixedInkCtx {
  items: readonly InkRunOp[];
  inkPipeline: GpuPipelineLike;
  inkBindGroup: unknown;
  compositePass: InkCompositePass;
  strokeAtlas?: TranslucentStrokeAtlas | undefined;
  passWrites?: ((label: string) => PassTimestampWrites | undefined) | undefined;
}

function encodeMixedTranslucentStep(
  encoder: GpuCommandEncoderLike,
  mainView: unknown,
  pass: GpuPassLike,
  step: { items: readonly InkRunOp[]; ctx: MixedInkCtx },
): { pass: GpuPassLike; brokePass: boolean; rebound: boolean } {
  const { items, ctx } = step;
  const atlas = ctx.strokeAtlas;
  const overflow: InkRunOp[] = [];
  let rebound = false;
  for (const item of items) {
    const tileIdx = atlas ? atlas.tileIndexFor(item.compIdx) : -1;
    if (tileIdx >= 0 && atlas) {
      atlas.encodeInlineComposite(pass, tileIdx, 1);
      rebound = true;
    } else if (tileIdx !== ATLAS_TILE_OFFSCREEN) {
      overflow.push(item);
    }
  }
  const first = overflow[0];
  if (!first) return { pass, brokePass: false, rebound };
  const nextPass = ctx.compositePass.encodeIsolatedBatch(encoder, mainView, pass, {
    pipeline: ctx.inkPipeline,
    bindGroup: ctx.inkBindGroup,
    items: overflow,
    firstCompIdx: first.compIdx,
    passWrites: ctx.passWrites,
  });
  return { pass: nextPass, brokePass: true, rebound: true };
}

function encodeMixedInkRun(
  encoder: GpuCommandEncoderLike,
  mainView: unknown,
  pass: GpuPassLike,
  ctx: MixedInkCtx,
): { pass: GpuPassLike; brokePass: boolean } {
  let cur = pass;
  let inkBound = false;
  let brokePass = false;
  for (const step of planInkRunSteps(ctx.items)) {
    if (step.kind === "translucent_batch") {
      const res = encodeMixedTranslucentStep(encoder, mainView, cur, { items: step.items, ctx });
      cur = res.pass;
      if (res.brokePass) brokePass = true;
      if (res.rebound) inkBound = false;
      continue;
    }
    if (!inkBound) {
      cur.setPipeline(ctx.inkPipeline);
      cur.setBindGroup(0, ctx.inkBindGroup);
      inkBound = true;
    }
    cur.draw(6, step.count, 0, step.start);
  }
  return { pass: cur, brokePass };
}

export interface DrawOpsEncodeTargets {
  rectPipeline: GpuPipelineLike;
  rectBindGroup: unknown;
  inkPipeline: GpuPipelineLike;
  inkBindGroup: unknown;
  compositePass: InkCompositePass;
  strokeAtlas?: TranslucentStrokeAtlas | undefined;
  encodeImage: (pass: GpuPassLike, start: number, count: number) => void;
  encodeGlyph: (pass: GpuPassLike, start: number, count: number) => void;
  passWrites?: ((label: string) => PassTimestampWrites | undefined) | undefined;
}

function encodeNonInkDrawOp(
  pass: GpuPassLike,
  op: { kind: number; start: number; count: number; rectBound: boolean },
  t: DrawOpsEncodeTargets,
): boolean {
  if (op.kind === DRAW_OP_RECT) {
    if (!op.rectBound) {
      pass.setPipeline(t.rectPipeline);
      pass.setBindGroup(0, t.rectBindGroup);
    }
    pass.draw(6, op.count, 0, op.start);
    return true;
  }
  if (op.kind === DRAW_OP_IMAGE) {
    t.encodeImage(pass, op.start, op.count);
  } else if (op.kind === DRAW_OP_GLYPH) {
    t.encodeGlyph(pass, op.start, op.count);
  }
  return false;
}

function syncDiagnosticPassForOp(
  encoder: GpuCommandEncoderLike,
  targetView: unknown,
  state: { pass: GpuPassLike; curLabel: string | null; rectBound: boolean },
  op: { kind: number; count: number; passWrites?: ((label: string) => PassTimestampWrites | undefined) | undefined },
): void {
  if (state.curLabel === null || op.count <= 0 || !op.passWrites) return;
  const switched = maybeSwitchDiagnosticPass(
    encoder,
    targetView,
    { pass: state.pass, label: state.curLabel },
    { label: drawOpPassLabel(op.kind), passWrites: op.passWrites },
  );
  if (switched.pass !== state.pass) state.rectBound = false;
  state.pass = switched.pass;
  state.curLabel = switched.label;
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
  const state = { pass: args.initialPass, curLabel: args.splitLabel, rectBound: false };
  let compIdx = args.initialCompIdx;
  const ops = args.ops;
  let i = 0;
  while (i + DRAW_OP_FLOATS <= ops.length) {
    const kind = Math.round(ops[i] ?? 0);
    const start = Math.round(ops[i + 1] ?? 0);
    const count = Math.round(ops[i + 2] ?? 0);
    syncDiagnosticPassForOp(encoder, args.targetView, state, { kind, count, passWrites: targets.passWrites });
    if (kind === DRAW_OP_INK) {
      const run = collectInkRun(ops, i, compIdx);
      const res = encodePlannedInkRun(encoder, args.targetView, state.pass, {
        items: run.items,
        inkPipeline: targets.inkPipeline,
        inkBindGroup: targets.inkBindGroup,
        compositePass: targets.compositePass,
        strokeAtlas: targets.strokeAtlas,
        passWrites: targets.passWrites,
      });
      state.pass = res.pass;
      state.rectBound = false;
      if (state.curLabel !== null && res.brokePass) state.curLabel = "comp";
      compIdx = run.nextCompIdx;
      i = run.nextOffset;
      continue;
    }
    i += DRAW_OP_FLOATS;
    if (count > 0) {
      state.rectBound = encodeNonInkDrawOp(state.pass, { kind, start, count, rectBound: state.rectBound }, targets);
    }
  }
  return { pass: state.pass, compIdx };
}
