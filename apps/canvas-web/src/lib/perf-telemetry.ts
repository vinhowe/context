import { canvasApiUrl, getCanvasHostConfig } from "./host-config.ts";

export type PerfGesture = "pan_zoom" | "ink" | "drag" | "other";

export interface PerfHitchRecord {
  tsMs: number;
  gapMs: number;
  inputMs: number;
  cpuMs: number;
  wasmMs: number;
  gpuMs: number;
  gesture: PerfGesture;
  zoom: number;
  loafScript?: string | undefined;
  renderPhase?: string | undefined;
}

export interface PerfDisplayBudget {
  refreshHz: number;
  budgetMs: number;
}

export interface PerfHitchMetrics {
  activeMs: number;
  hitchMsPerSec: number;
  worst1sHitchMsPerSec: number;
  hitchFrames: number;
}

export interface PerfBeaconPayload {
  platform: string;
  device?: string | undefined;
  commit?: string | undefined;
  board_id?: string | undefined;
  refresh_hz: number;
  budget_ms: number;
  active_ms: number;
  frames: number;
  hitch_ms_per_sec: number;
  worst_1s_hitch_ms_per_sec: number;
  p50_frame_ms: number;
  p95_frame_ms: number;
  p99_frame_ms: number;
  max_frame_ms: number;
  p95_input_ms: number;
  p95_cpu_ms: number;
  p95_gpu_ms: number;
  p95_gpu_exec_ms?: number | undefined;
  hitch_frames: number;
  gpu_error_count?: number | undefined;
  last_gpu_error?: string | undefined;
  device_lost_reason?: string | undefined;
  failed_live_uploads?: number | undefined;
  gpu_pass_breakdown?: string | undefined;
  top_hitches: {
    gap_ms: number;
    input_ms: number;
    cpu_ms: number;
    wasm_ms: number;
    gpu_ms: number;
    gesture: string;
    zoom: number;
    loaf_script?: string | undefined;
    render_phase?: string | undefined;
  }[];
}

export interface PerfGpuSummaryInput {
  surfaceFormat?: string | undefined;
  toneMappingMode?: "extended" | "standard" | undefined;
  gpuErrorCount?: number | undefined;
  lastGpuError?: string | null | undefined;
  deviceLostReason?: string | null | undefined;
  failedLiveUploads?: number | undefined;
  lastUploadError?: string | null | undefined;
  gpuPassBreakdown?: string | null | undefined;
}

const HITCH_TOLERANCE_MS = 1.5;
const MIN_ACTIVE_MS_FOR_BEACON = 500;
const BEACON_COOLDOWN_MS = 30_000;
const BEACON_IDLE_DELAY_MS = 1500;

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function round1(n: number): number {
  return Number(n.toFixed(1));
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return Number((sorted[idx] ?? 0).toFixed(2));
}

export function statsOf(values: readonly number[]): { avg: number; max: number } {
  if (values.length === 0) return { avg: 0, max: 0 };
  let sum = 0;
  let max = 0;
  for (const v of values) {
    sum += v;
    if (v > max) max = v;
  }
  return { avg: round2(sum / values.length), max: round2(max) };
}

export function recentFpsFromSamples(samples: readonly number[]): number {
  const win = Math.min(samples.length, 16);
  if (win === 0) return 0;
  let sum = 0;
  for (let j = samples.length - win; j < samples.length; j++) sum += samples[j] ?? 0;
  return Math.min(240, Math.round(1000 / Math.max(sum / win, 1)));
}

/** Infer actual display refresh rate (120Hz / 90Hz / 60Hz) from the low tail of active frame gaps. */
export function inferDisplayRefresh(samples: readonly number[]): PerfDisplayBudget {
  const valid = samples.filter((g) => g >= 3.0 && g <= 100.0).sort((a, b) => a - b);
  if (valid.length < 4) return { refreshHz: 60, budgetMs: 16.67 };
  const q15 = valid[Math.floor(valid.length * 0.15)] ?? 16.67;
  if (q15 <= 10.2) return { refreshHz: 120, budgetMs: 8.33 };
  if (q15 <= 13.0) return { refreshHz: 90, budgetMs: 11.11 };
  return { refreshHz: 60, budgetMs: 16.67 };
}

function hitchOverrun(gap: number, budgetMs: number): number {
  return gap > budgetMs + HITCH_TOLERANCE_MS ? gap - budgetMs : 0;
}

/** Compute Apple-style hitch time ratio (`ms/s`) and Chromium-style worst 1-second sliding window. */
export function computeHitchMetrics(samples: readonly number[], budgetMs: number): PerfHitchMetrics {
  let activeMs = 0;
  let totalOverrun = 0;
  let hitchFrames = 0;
  let winDur = 0;
  let winOverrun = 0;
  let worst1s = 0;
  let left = 0;

  for (let right = 0; right < samples.length; right++) {
    const gap = samples[right] ?? 0;
    if (gap <= 0) continue;
    const overrun = hitchOverrun(gap, budgetMs);
    activeMs += gap;
    totalOverrun += overrun;
    if (overrun > 0) hitchFrames++;

    winDur += gap;
    winOverrun += overrun;
    while (winDur > 1000 && left < right) {
      const lg = samples[left] ?? 0;
      winDur -= lg;
      winOverrun -= hitchOverrun(lg, budgetMs);
      left++;
    }
    const rate = winOverrun / Math.max(winDur / 1000, 1.0);
    if (rate > worst1s) worst1s = rate;
  }

  return {
    activeMs: round1(activeMs),
    hitchMsPerSec: round2(activeMs > 0 ? totalOverrun / (activeMs / 1000) : 0),
    worst1sHitchMsPerSec: round2(worst1s),
    hitchFrames,
  };
}

/** Convert top hitch records to the wire format accepted by `POST /api/perf`. */
export function serializeTopHitches(hitches: readonly PerfHitchRecord[]): PerfBeaconPayload["top_hitches"] {
  return [...hitches]
    .sort((a, b) => b.gapMs - a.gapMs)
    .slice(0, 5)
    .map((h) => ({
      gap_ms: h.gapMs,
      input_ms: h.inputMs,
      cpu_ms: h.cpuMs,
      wasm_ms: h.wasmMs,
      gpu_ms: h.gpuMs,
      gesture: h.gesture,
      zoom: h.zoom,
      ...(h.loafScript ? { loaf_script: h.loafScript } : {}),
      ...(h.renderPhase ? { render_phase: h.renderPhase } : {}),
    }));
}

/** Extract optional GPU error fields for `POST /api/perf` beacons. */
export function pickBeaconGpuFields(gpu: PerfGpuSummaryInput | null | undefined): Partial<PerfBeaconPayload> {
  if (!gpu) return {};
  const out: Partial<PerfBeaconPayload> = {};
  if (gpu.gpuErrorCount) out.gpu_error_count = gpu.gpuErrorCount;
  if (gpu.lastGpuError) out.last_gpu_error = gpu.lastGpuError;
  if (gpu.deviceLostReason) out.device_lost_reason = gpu.deviceLostReason;
  if (gpu.failedLiveUploads) out.failed_live_uploads = gpu.failedLiveUploads;
  if (gpu.gpuPassBreakdown) out.gpu_pass_breakdown = gpu.gpuPassBreakdown;
  return out;
}

interface LoafScriptLike {
  duration?: number;
  invoker?: string;
  sourceURL?: string;
  sourceFunctionName?: string;
}

interface LoafEntryLike extends PerformanceEntry {
  scripts?: readonly LoafScriptLike[];
}

function longestLoafScript(scripts: readonly LoafScriptLike[]): LoafScriptLike | undefined {
  let best = scripts[0];
  for (const s of scripts) {
    if ((s.duration ?? 0) > (best?.duration ?? 0)) best = s;
  }
  return best;
}

function scriptFileBasename(url: string | undefined): string {
  if (!url) return "";
  const tail = url.split("/").pop() ?? "";
  return tail.split("?")[0] ?? "";
}

function summarizeLoafScript(entry: LoafEntryLike): string | null {
  const best = entry.scripts ? longestLoafScript(entry.scripts) : undefined;
  if (!best) return null;
  const parts = [best.invoker, scriptFileBasename(best.sourceURL), best.sourceFunctionName].filter(Boolean);
  if (parts.length === 0) return null;
  return `${parts.join(":")} (${Math.round(best.duration ?? entry.duration)}ms)`;
}

/** Observe Chrome/Electron Long Animation Frames (`LoAF`) when supported; no-op elsewhere. */
export function observeLongAnimationFrames(
  onLoaf: (endTsMs: number, durationMs: number, script: string) => void,
): () => void {
  if (typeof PerformanceObserver === "undefined") return () => undefined;
  const supported = PerformanceObserver.supportedEntryTypes;
  if (!Array.isArray(supported) || !supported.includes("long-animation-frame")) return () => undefined;
  try {
    const obs = new PerformanceObserver((list) => {
      for (const raw of list.getEntries()) {
        const entry = raw as LoafEntryLike;
        const script = summarizeLoafScript(entry);
        if (script) onLoaf(entry.startTime + entry.duration, entry.duration, script);
      }
    });
    obs.observe({ type: "long-animation-frame", buffered: false });
    return () => obs.disconnect();
  } catch {
    return () => undefined;
  }
}

export interface PerfBeaconFlusherDeps {
  buildBeacon: () => PerfBeaconPayload | null;
  resetWindow?: () => void;
  isGuest: () => boolean;
  send?: (url: string, body: string) => void;
}

function defaultSendBeacon(url: string, body: string): void {
  if (typeof fetch === "undefined") return;
  void fetch(url, {
    method: "POST",
    keepalive: true,
    headers: { "content-type": "application/json" },
    body,
  }).catch(() => undefined);
}

/** Idle-flushed, cooldown-throttled beacon sender to `/api/perf` (zero hot-loop allocations). */
export function createPerfBeaconFlusher(deps: PerfBeaconFlusherDeps) {
  let lastSentMs = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const sendFn = deps.send ?? defaultSendBeacon;

  const flush = (force: boolean): boolean => {
    if (deps.isGuest()) return false;
    const now = performance.now();
    if (!force && lastSentMs > 0 && now - lastSentMs < BEACON_COOLDOWN_MS) return false;
    const payload = deps.buildBeacon();
    if (!payload || payload.active_ms < MIN_ACTIVE_MS_FOR_BEACON) return false;
    lastSentMs = now;
    sendFn(canvasApiUrl("/api/perf"), JSON.stringify(payload));
    deps.resetWindow?.();
    return true;
  };

  const clearTimer = (): void => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  return {
    noteActivity(): void {
      clearTimer();
      idleTimer = setTimeout(() => {
        idleTimer = null;
        flush(false);
      }, BEACON_IDLE_DELAY_MS);
    },
    flushNow(force = true): boolean {
      clearTimer();
      return flush(force);
    },
    dispose(): void {
      clearTimer();
    },
  };
}

declare const __BUILD_COMMIT__: string | undefined;

/** Read Vite's build-time git commit SHA without pulling in UI/Svelte modules. */
export function perfBuildCommit(): string | undefined {
  return typeof __BUILD_COMMIT__ === "string" && __BUILD_COMMIT__.length > 0 ? __BUILD_COMMIT__ : undefined;
}

/** Detect runtime platform tag (`sidebar` vs `web`) for perf beacons. */
export function detectWebPlatform(): "sidebar" | "web" {
  if (getCanvasHostConfig().embedded) return "sidebar";
  const loc = (globalThis as { location?: Location }).location;
  if (loc?.protocol === "app:") return "sidebar";
  return "web";
}
