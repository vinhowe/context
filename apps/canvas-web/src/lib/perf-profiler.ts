import {
  type CanvasPerfHandle,
  type CanvasPerfSnapshot,
  type CanvasPerfSummary,
  formatPerfIssueContext,
} from "./perf-hud.ts";
import {
  computeHitchMetrics,
  inferDisplayRefresh,
  type PerfBeaconPayload,
  type PerfGesture,
  type PerfGpuSummaryInput,
  type PerfHitchRecord,
  percentile,
  pickBeaconGpuFields,
  recentFpsFromSamples,
  serializeTopHitches,
  statsOf,
} from "./perf-telemetry.ts";

export type { CanvasPerfHandle, CanvasPerfSnapshot, CanvasPerfSummary };

declare global {
  interface Window {
    __canvasPerf?: CanvasPerfHandle;
  }
}

export interface FrameRecordInput {
  nowMs: number;
  wasmPrepMs: number;
  gpuRenderMs: number;
  cpuMs: number;
  zoom?: number | undefined;
  renderPhase?: string | null | undefined;
}

export interface BeaconMetaInput {
  platform: string;
  device?: string | undefined;
  commit?: string | undefined;
  boardId?: string | undefined;
  gpu?: PerfGpuSummaryInput | null | undefined;
}

const RING_CAPACITY = 120;
const GRAPH_SAMPLES = 64;
const HITCH_RING_CAPACITY = 20;
const ACTIVE_GAP_MAX_MS = 2000;
const WAKE_IDLE_MARGIN_MS = 4;
const IDLE_THRESHOLD_MS = 350;
const HITCH_TOLERANCE_MS = 1.5;
const LOAF_OVERLAP_WINDOW_MS = 120;

function clampActiveMs(raw: number, fallback: number): number {
  return raw > 0 && raw <= ACTIVE_GAP_MAX_MS ? raw : fallback;
}

/** Zero-allocation ring-buffer frame-phase & hitch profiler exposed as `window.__canvasPerf`. */
export class CanvasFrameProfiler {
  private readonly frameGaps = new Float64Array(RING_CAPACITY);
  private readonly wasmPreps = new Float64Array(RING_CAPACITY);
  private readonly gpuRenders = new Float64Array(RING_CAPACITY);
  private readonly gpuExecs = new Float64Array(RING_CAPACITY);
  private readonly cpuTotals = new Float64Array(RING_CAPACITY);
  private readonly inputLats = new Float64Array(RING_CAPACITY);
  private readonly hitchLog: PerfHitchRecord[] = [];
  private count = 0;
  private cursor = 0;
  private gpuExecCount = 0;
  private gpuExecCursor = 0;
  private framesSinceBeacon = 0;
  private lastBeaconHitchTs = 0;
  private lastFrameTs = 0;
  private wakeScheduledAtMs = 0;
  private pendingInputTs = 0;
  private fastCadenceHits = 0;
  private cachedBudgetMs = 16.67;
  private activeGesture: PerfGesture = "other";
  private lastLoaf: { endTsMs: number; script: string } | null = null;
  private onFrameCallback: (() => void) | null = null;

  setOnFrame(cb: (() => void) | null): void {
    this.onFrameCallback = cb;
  }

  /**
   * Reset frame-gap baseline when the demand-driven RAF loop wakes from genuine sleep
   * (`idleSleepMs > budget + 4ms`), while recording `scheduledAtMs` so missed wake vsyncs
   * or EventLatency stalls are still measured accurately.
   */
  noteWakeFromIdle(scheduledAtMs?: number, idleSleepMs?: number): void {
    if (idleSleepMs !== undefined && idleSleepMs <= this.cachedBudgetMs + WAKE_IDLE_MARGIN_MS) return;
    this.lastFrameTs = 0;
    this.wakeScheduledAtMs = scheduledAtMs ?? 0;
  }

  noteInput(eventTsMs: number, gesture: PerfGesture): void {
    this.activeGesture = gesture;
    if (eventTsMs > 0 && (this.pendingInputTs === 0 || eventTsMs < this.pendingInputTs)) {
      this.pendingInputTs = eventTsMs;
    }
  }

  /** Record async WebGPU `queue.onSubmittedWorkDone()` completion time in ms. */
  noteGpuExec(execMs: number): void {
    if (!Number.isFinite(execMs) || execMs < 0 || execMs > ACTIVE_GAP_MAX_MS) return;
    this.gpuExecs[this.gpuExecCursor] = execMs;
    this.gpuExecCursor = (this.gpuExecCursor + 1) % RING_CAPACITY;
    if (this.gpuExecCount < RING_CAPACITY) this.gpuExecCount++;
  }

  noteLoaf(endTsMs: number, _durationMs: number, script: string): void {
    this.lastLoaf = { endTsMs, script };
    const latest = this.hitchLog[this.hitchLog.length - 1];
    if (latest && !latest.loafScript && Math.abs(endTsMs - latest.tsMs) <= LOAF_OVERLAP_WINDOW_MS) {
      latest.loafScript = script;
    }
  }

  record(sample: FrameRecordInput): void {
    const isWake = this.lastFrameTs === 0;
    const gap = isWake ? 0 : sample.nowMs - this.lastFrameTs;
    this.lastFrameTs = sample.nowMs;
    const frameStartMs = sample.nowMs - sample.cpuMs;
    const inputMs = this.consumeInputLatency(frameStartMs);
    const rafWaitMs =
      isWake && this.wakeScheduledAtMs > 0 ? clampActiveMs(frameStartMs - this.wakeScheduledAtMs, 0) : 0;
    this.wakeScheduledAtMs = 0;
    const wakeLatencyMs = Math.max(sample.cpuMs, rafWaitMs, inputMs);
    const wakeFallback = wakeLatencyMs > this.cachedBudgetMs + HITCH_TOLERANCE_MS ? wakeLatencyMs : sample.cpuMs;
    const effectiveGap = clampActiveMs(gap, wakeFallback);
    const i = this.cursor;
    this.frameGaps[i] = effectiveGap;
    this.wasmPreps[i] = sample.wasmPrepMs;
    this.gpuRenders[i] = sample.gpuRenderMs;
    this.cpuTotals[i] = sample.cpuMs;
    this.inputLats[i] = inputMs;
    this.cursor = (i + 1) % RING_CAPACITY;
    if (this.count < RING_CAPACITY) this.count++;
    this.framesSinceBeacon++;
    if (!isWake) this.updateCadenceBudget(effectiveGap);
    if (effectiveGap > this.cachedBudgetMs + HITCH_TOLERANCE_MS) this.pushHitch(sample, effectiveGap, inputMs);
    this.onFrameCallback?.();
  }

  private consumeInputLatency(frameStartMs: number): number {
    const raw = this.pendingInputTs > 0 ? frameStartMs - this.pendingInputTs : 0;
    this.pendingInputTs = 0;
    return clampActiveMs(raw, 0);
  }

  private updateCadenceBudget(gapMs: number): void {
    if (gapMs >= 3.0 && gapMs <= 10.2 && ++this.fastCadenceHits >= 4) {
      this.cachedBudgetMs = 8.33;
    }
  }

  private pushHitch(sample: FrameRecordInput, gapMs: number, inputMs: number): void {
    const loaf =
      this.lastLoaf && Math.abs(sample.nowMs - this.lastLoaf.endTsMs) <= LOAF_OVERLAP_WINDOW_MS
        ? this.lastLoaf.script
        : undefined;
    const rec: PerfHitchRecord = {
      tsMs: sample.nowMs,
      gapMs: Number(gapMs.toFixed(1)),
      inputMs: Number(inputMs.toFixed(1)),
      cpuMs: Number(sample.cpuMs.toFixed(1)),
      wasmMs: Number(sample.wasmPrepMs.toFixed(1)),
      gpuMs: Number(sample.gpuRenderMs.toFixed(1)),
      gesture: this.activeGesture,
      zoom: Number((sample.zoom ?? 1).toFixed(2)),
      ...(loaf ? { loafScript: loaf } : {}),
      ...(sample.renderPhase ? { renderPhase: sample.renderPhase } : {}),
    };
    this.hitchLog.push(rec);
    if (this.hitchLog.length > HITCH_RING_CAPACITY) this.hitchLog.shift();
  }

  private chronologicalGaps(maxSamples: number): number[] {
    const k = Math.min(this.count, maxSamples);
    const out = new Array<number>(k);
    const start = (this.cursor - k + RING_CAPACITY) % RING_CAPACITY;
    for (let j = 0; j < k; j++) out[j] = this.frameGaps[(start + j) % RING_CAPACITY] ?? 0;
    return out;
  }

  reset(): void {
    this.count = 0;
    this.cursor = 0;
    this.gpuExecCount = 0;
    this.gpuExecCursor = 0;
    this.framesSinceBeacon = 0;
    this.lastBeaconHitchTs = 0;
    this.lastFrameTs = 0;
    this.wakeScheduledAtMs = 0;
    this.pendingInputTs = 0;
    this.fastCadenceHits = 0;
    this.cachedBudgetMs = 16.67;
    this.hitchLog.length = 0;
    this.lastLoaf = null;
  }

  /** Advance the beacon watermark after flushing so subsequent beacons report only new frames/hitches. */
  markBeaconFlushed(): void {
    this.framesSinceBeacon = 0;
    const latest = this.hitchLog[this.hitchLog.length - 1];
    if (latest) this.lastBeaconHitchTs = latest.tsMs;
  }

  hitches(): PerfHitchRecord[] {
    return [...this.hitchLog].reverse();
  }

  summary(): CanvasPerfSummary {
    const n = this.count;
    const chrono = this.chronologicalGaps(n);
    const display = inferDisplayRefresh(chrono);
    const hitch = computeHitchMetrics(chrono, display.budgetMs);
    const gaps = [...chrono].sort((a, b) => a - b);
    const inputs = this.recentSorted(this.inputLats, n);
    const wasm = statsOf(Array.from(this.wasmPreps.subarray(0, n)));
    const gpu = statsOf(Array.from(this.gpuRenders.subarray(0, n)));
    const cpu = statsOf(Array.from(this.cpuTotals.subarray(0, n)));
    let over10ms = 0;
    let over16ms = 0;
    for (const g of gaps) {
      if (g > 10) over10ms++;
      if (g > 16.7) over16ms++;
    }
    return {
      frames: n,
      refreshHz: display.refreshHz,
      budgetMs: display.budgetMs,
      hitchMsPerSec: hitch.hitchMsPerSec,
      worst1sHitchMsPerSec: hitch.worst1sHitchMsPerSec,
      p50FrameMs: percentile(gaps, 0.5),
      p90FrameMs: percentile(gaps, 0.9),
      p95FrameMs: percentile(gaps, 0.95),
      p99FrameMs: percentile(gaps, 0.99),
      maxFrameMs: percentile(gaps, 1),
      p95InputMs: percentile(inputs, 0.95),
      over10ms,
      over16ms,
      avgWasmPrepMs: wasm.avg,
      maxWasmPrepMs: wasm.max,
      avgGpuRenderMs: gpu.avg,
      maxGpuRenderMs: gpu.max,
      avgCpuMs: cpu.avg,
      maxCpuMs: cpu.max,
    };
  }

  snapshot(nowMs = performance.now()): CanvasPerfSnapshot {
    const samples = this.chronologicalGaps(GRAPH_SAMPLES);
    const k = samples.length;
    const display = inferDisplayRefresh(samples);
    const hitch = computeHitchMetrics(samples, display.budgetMs);
    let maxFrameMs = 0;
    for (const g of samples) if (g > maxFrameMs) maxFrameMs = g;
    const isIdle = k === 0 || (this.lastFrameTs > 0 && nowMs - this.lastFrameTs > IDLE_THRESHOLD_MS);
    const lastIdx = (this.cursor - 1 + RING_CAPACITY) % RING_CAPACITY;
    const lastCpu = k > 0 ? this.cpuTotals[lastIdx] : 0;
    return {
      fps: isIdle ? 0 : Math.min(display.refreshHz, recentFpsFromSamples(samples)),
      isIdle,
      refreshHz: display.refreshHz,
      budgetMs: display.budgetMs,
      hitchMsPerSec: hitch.hitchMsPerSec,
      worst1sHitchMsPerSec: hitch.worst1sHitchMsPerSec,
      lastFrameMs: Number((samples[k - 1] ?? 0).toFixed(1)),
      maxFrameMs: Number(maxFrameMs.toFixed(1)),
      lastCpuMs: Number((lastCpu ?? 0).toFixed(1)),
      p95InputMs: percentile(this.recentSorted(this.inputLats, this.count), 0.95),
      stutterCount: hitch.hitchFrames,
      samples,
      hitches: this.hitches(),
    };
  }

  formatIssueContext(gpu?: PerfGpuSummaryInput | null): string | null {
    return formatPerfIssueContext({ ...this.summary(), hitches: this.hitchLog, gpu });
  }

  private recentSorted(buf: Float64Array, n: number, cursor = this.cursor): number[] {
    const out = new Array<number>(n);
    const start = (cursor - n + RING_CAPACITY) % RING_CAPACITY;
    for (let j = 0; j < n; j++) out[j] = buf[(start + j) % RING_CAPACITY] ?? 0;
    return out.sort((a, b) => a - b);
  }

  buildBeacon(meta: BeaconMetaInput): PerfBeaconPayload | null {
    const n = Math.min(this.count, this.framesSinceBeacon);
    if (n < 4) return null;
    const chrono = this.chronologicalGaps(n);
    const display = inferDisplayRefresh(chrono);
    const hitch = computeHitchMetrics(chrono, display.budgetMs);
    const gaps = [...chrono].sort((a, b) => a - b);
    const newHitches = this.hitchLog.filter((h) => h.tsMs > this.lastBeaconHitchTs);
    return {
      platform: meta.platform,
      ...(meta.device ? { device: meta.device } : {}),
      ...(meta.commit ? { commit: meta.commit } : {}),
      ...(meta.boardId ? { board_id: meta.boardId } : {}),
      refresh_hz: display.refreshHz,
      budget_ms: display.budgetMs,
      active_ms: hitch.activeMs,
      frames: n,
      hitch_ms_per_sec: hitch.hitchMsPerSec,
      worst_1s_hitch_ms_per_sec: hitch.worst1sHitchMsPerSec,
      p50_frame_ms: percentile(gaps, 0.5),
      p95_frame_ms: percentile(gaps, 0.95),
      p99_frame_ms: percentile(gaps, 0.99),
      max_frame_ms: percentile(gaps, 1),
      p95_input_ms: percentile(this.recentSorted(this.inputLats, n), 0.95),
      p95_cpu_ms: percentile(this.recentSorted(this.cpuTotals, n), 0.95),
      p95_gpu_ms: percentile(this.recentSorted(this.gpuRenders, n), 0.95),
      ...(this.gpuExecCount > 0
        ? { p95_gpu_exec_ms: percentile(this.recentSorted(this.gpuExecs, this.gpuExecCount, this.gpuExecCursor), 0.95) }
        : {}),
      hitch_frames: hitch.hitchFrames,
      ...pickBeaconGpuFields(meta.gpu),
      top_hitches: serializeTopHitches(newHitches),
    };
  }
}
