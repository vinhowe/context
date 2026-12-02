import {
  createPipeline,
  type FrameUniformBuffers,
  USAGE_COPY_DST as HELPER_COPY_DST,
  USAGE_UNIFORM,
} from "./webgpu-helpers.ts";
import type {
  GpuBufferLike,
  GpuCommandEncoderLike,
  GpuDeviceLike,
  GpuPipelineLike,
  GpuQuerySetLike,
} from "./webgpu-types.ts";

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
  const uniformBuf = device.createBuffer({ size: 32, usage: USAGE_UNIFORM | HELPER_COPY_DST });
  const reticleBuf = device.createBuffer({ size: 32, usage: USAGE_UNIFORM | HELPER_COPY_DST });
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

const MAX_PASS_PAIRS = 16;
const MAX_QUERIES = MAX_PASS_PAIRS * 2;
const QUERY_BYTES = MAX_QUERIES * 8;
const USAGE_MAP_READ = 0x0001;
const USAGE_COPY_SRC = 0x0004;
const USAGE_COPY_DST = 0x0008;
const USAGE_QUERY_RESOLVE = 0x0200;
const SPLIT_PROBE_TRIGGER_MS = 4;
const SPLIT_PROBE_COOLDOWN_MS = 1500;
const SPLIT_SUMMARY_TTL_MS = 30_000;
const MAX_VALID_PASS_MS = 5000;
const SLOW_RENDER_PHASE_MIN_MS = 8;

export interface RenderPhaseTimings {
  uploadMs: number;
  imageMs: number;
  slugMs: number;
  compMs: number;
  acquireMs: number;
  encodeMs: number;
  submitMs: number;
  totalMs: number;
}

/** Format a compact slow-frame WebGPU sub-phase breakdown (returns `null` for fast `<8ms` frames). */
export function formatSlowRenderPhase(t: RenderPhaseTimings): string | null {
  if (t.totalMs < SLOW_RENDER_PHASE_MIN_MS) return null;
  const entries: readonly [string, number][] = [
    ["up", t.uploadMs],
    ["img", t.imageMs],
    ["slug", t.slugMs],
    ["comp", t.compMs],
    ["acq", t.acquireMs],
    ["enc", t.encodeMs],
    ["sub", t.submitMs],
  ];
  const parts: string[] = [];
  for (const [label, ms] of entries) {
    if (ms >= 1) parts.push(`${label}=${Math.round(ms)}ms`);
  }
  return parts.length > 0 ? parts.join(" ") : `total=${Math.round(t.totalMs)}ms`;
}

/** Single-in-flight async WebGPU queue execution timer backed by `queue.onSubmittedWorkDone()`. */
export function createGpuExecTracker(device: GpuDeviceLike) {
  let inFlight = false;
  let callback: ((execMs: number) => void) | null = null;
  return {
    setCallback(cb: ((execMs: number) => void) | null): void {
      callback = cb;
    },
    trackSubmit(submittedAt: number): void {
      if (inFlight || !callback || typeof device.queue.onSubmittedWorkDone !== "function") return;
      inFlight = true;
      void device.queue.onSubmittedWorkDone().then(
        () => {
          inFlight = false;
          callback?.(performance.now() - submittedAt);
        },
        () => {
          inFlight = false;
        },
      );
    },
  };
}

export interface PassTimestampWrites {
  querySet: GpuQuerySetLike;
  beginningOfPassWriteIndex: number;
  endOfPassWriteIndex: number;
}

export interface GpuPassTimingReport {
  readonly totalMs: number;
  readonly mainMs: number;
  readonly splitProbe: boolean;
  readonly summary: string;
}

function readValidPassMs(rawNs: BigUint64Array, index: number): number | null {
  const start = rawNs[index * 2] ?? 0n;
  const end = rawNs[index * 2 + 1] ?? 0n;
  if (end < start) return null;
  const ms = Number(end - start) / 1_000_000;
  return Number.isFinite(ms) && ms >= 0 && ms <= MAX_VALID_PASS_MS ? ms : null;
}

/** Aggregate raw `BigUint64Array` timestamp begin/end pairs by label into a compact sorted summary. */
export function summarizePassTimestamps(
  rawNs: BigUint64Array,
  labels: readonly string[],
  splitProbe: boolean,
): GpuPassTimingReport | null {
  if (labels.length === 0 || rawNs.length < labels.length * 2) return null;
  const totals = new Map<string, number>();
  let totalMs = 0;
  let mainMs = 0;
  for (let i = 0; i < labels.length; i++) {
    const ms = readValidPassMs(rawNs, i);
    if (ms === null) continue;
    const label = labels[i] ?? "pass";
    totals.set(label, (totals.get(label) ?? 0) + ms);
    totalMs += ms;
    if (label === "main") mainMs += ms;
  }
  const ranked = [...totals.entries()].filter(([, ms]) => ms >= 0.1).sort((a, b) => b[1] - a[1]);
  if (ranked.length === 0) return null;
  const tag = splitProbe ? "pass:" : "gpu:";
  return {
    totalMs,
    mainMs,
    splitProbe,
    summary: `${tag} ${ranked.map(([k, ms]) => `${k}=${ms.toFixed(1)}ms`).join(" ")}`,
  };
}

/**
 * Hardware WebGPU `timestamp-query` profiler with zero-cost fallback when unsupported.
 * Measures unsplit render passes (`main`/`atlas`/`scratch`/`comp`/`overlay`) normally, and runs a
 * single throttled per-subsystem split probe (`grid`/`rect`/`image`/`slug`/`ink`) whenever `main >= 4ms`.
 */
export class GpuPassProfiler {
  private readonly querySet: GpuQuerySetLike | null = null;
  private readonly resolveBuf: GpuBufferLike | null = null;
  private readonly readBuf: GpuBufferLike | null = null;
  private frameLabels: string[] = [];
  private frameActive = false;
  private frameSplit = false;
  private readbackInFlight = false;
  private lastMainMs = 0;
  private lastSplitProbeMs = 0;
  private lastReport: GpuPassTimingReport | null = null;
  private lastSplitSummary: string | null = null;
  private lastSplitSummaryAtMs = 0;
  private disposed = false;

  constructor(device: GpuDeviceLike) {
    const hasFeature = Boolean(device.features?.has?.("timestamp-query"));
    if (!hasFeature || typeof device.createQuerySet !== "function") return;
    try {
      this.querySet = device.createQuerySet({ type: "timestamp", count: MAX_QUERIES });
      this.resolveBuf = device.createBuffer({ size: QUERY_BYTES, usage: USAGE_QUERY_RESOLVE | USAGE_COPY_SRC });
      this.readBuf = device.createBuffer({ size: QUERY_BYTES, usage: USAGE_COPY_DST | USAGE_MAP_READ });
    } catch {
      this.dispose();
    }
  }

  get supported(): boolean {
    return this.querySet !== null && this.resolveBuf !== null && this.readBuf !== null;
  }

  get splitSubsystemsThisFrame(): boolean {
    return this.frameActive && this.frameSplit;
  }

  lastBreakdown(nowMs = performance.now()): string | null {
    const base = this.lastReport?.summary ?? null;
    const split =
      this.lastSplitSummary && nowMs - this.lastSplitSummaryAtMs <= SPLIT_SUMMARY_TTL_MS ? this.lastSplitSummary : null;
    if (!split) return base;
    if (!base || base === split) return split;
    return `${base} | ${split}`;
  }

  beginFrame(nowMs = performance.now()): void {
    this.frameLabels = [];
    this.frameActive = false;
    this.frameSplit = false;
    if (this.disposed || !this.supported || this.readbackInFlight) return;
    this.frameActive = true;
    if (this.lastMainMs >= SPLIT_PROBE_TRIGGER_MS && nowMs - this.lastSplitProbeMs >= SPLIT_PROBE_COOLDOWN_MS) {
      this.frameSplit = true;
      this.lastSplitProbeMs = nowMs;
    }
  }

  passWrites(label: string): PassTimestampWrites | undefined {
    if (!this.frameActive || !this.querySet || this.frameLabels.length >= MAX_PASS_PAIRS) return undefined;
    const base = this.frameLabels.length * 2;
    this.frameLabels.push(label);
    return {
      querySet: this.querySet,
      beginningOfPassWriteIndex: base,
      endOfPassWriteIndex: base + 1,
    };
  }

  resolveAndCopy(encoder: GpuCommandEncoderLike): boolean {
    if (!this.frameActive || !this.querySet || !this.resolveBuf || !this.readBuf) return false;
    const count = this.frameLabels.length * 2;
    if (count === 0) return false;
    if (typeof encoder.resolveQuerySet !== "function" || typeof encoder.copyBufferToBuffer !== "function") {
      return false;
    }
    encoder.resolveQuerySet(this.querySet, 0, count, this.resolveBuf, 0);
    encoder.copyBufferToBuffer(this.resolveBuf, 0, this.readBuf, 0, count * 8);
    return true;
  }

  scheduleReadback(onReport?: (report: GpuPassTimingReport) => void): void {
    const buf = this.readBuf;
    const labels = this.frameLabels;
    const splitProbe = this.frameSplit;
    this.frameActive = false;
    this.frameSplit = false;
    this.frameLabels = [];
    if (this.disposed || !buf || labels.length === 0 || typeof buf.mapAsync !== "function") return;
    const byteLen = labels.length * 2 * 8;
    this.readbackInFlight = true;
    void buf.mapAsync(USAGE_MAP_READ, 0, byteLen).then(
      () => {
        if (this.disposed) {
          this.readbackInFlight = false;
          return;
        }
        try {
          const mapped = buf.getMappedRange?.(0, byteLen);
          if (mapped) {
            const report = summarizePassTimestamps(new BigUint64Array(mapped), labels, splitProbe);
            if (report) {
              if (splitProbe) {
                this.lastSplitSummary = report.summary;
                this.lastSplitSummaryAtMs = performance.now();
              } else {
                this.lastReport = report;
                this.lastMainMs = report.mainMs;
              }
              onReport?.(report);
            }
          }
        } finally {
          buf.unmap?.();
          this.readbackInFlight = false;
        }
      },
      () => {
        this.readbackInFlight = false;
      },
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.frameActive = false;
    this.querySet?.destroy();
    this.resolveBuf?.destroy();
    this.readBuf?.destroy();
  }
}
