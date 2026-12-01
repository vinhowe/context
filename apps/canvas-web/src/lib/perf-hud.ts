import type { PerfGpuSummaryInput, PerfHitchRecord } from "./perf-telemetry.ts";

export interface CanvasPerfSummary {
  frames: number;
  refreshHz: number;
  budgetMs: number;
  hitchMsPerSec: number;
  worst1sHitchMsPerSec: number;
  p50FrameMs: number;
  p90FrameMs: number;
  p95FrameMs: number;
  p99FrameMs: number;
  maxFrameMs: number;
  p95InputMs: number;
  over10ms: number;
  over16ms: number;
  avgWasmPrepMs: number;
  maxWasmPrepMs: number;
  avgGpuRenderMs: number;
  maxGpuRenderMs: number;
  avgCpuMs: number;
  maxCpuMs: number;
}

export interface CanvasPerfSnapshot {
  fps: number;
  isIdle: boolean;
  refreshHz: number;
  budgetMs: number;
  hitchMsPerSec: number;
  worst1sHitchMsPerSec: number;
  lastFrameMs: number;
  maxFrameMs: number;
  lastCpuMs: number;
  p95InputMs: number;
  stutterCount: number;
  samples: number[];
  hitches: PerfHitchRecord[];
}

export interface CanvasPerfHandle {
  summary: () => CanvasPerfSummary;
  snapshot: (nowMs?: number) => CanvasPerfSnapshot;
  hitches: () => PerfHitchRecord[];
  formatIssueContext: () => string | null;
  reset: () => void;
}

export const PERF_HUD_STORAGE_KEY = "canvas.showPerfHud";
export const PERF_GRAPH_BARS = 64;
export const PERF_WARN_MS = 10.0;
export const PERF_STUTTER_MS = 16.7;
export const PERF_GRAPH_CEIL_MS = 40.0;

export interface PerfHudEnv {
  dev?: boolean | undefined;
  hostname?: string | undefined;
  protocol?: string | undefined;
  apiBaseUrl?: string | undefined;
  wsBaseUrl?: string | null | undefined;
}

export interface PerfSparklineOptions {
  width: number;
  height: number;
  dpr: number;
  samples: readonly number[];
  isDark: boolean;
  budgetMs?: number | undefined;
}

function isDevHost(host: string): boolean {
  const lower = host.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower.startsWith("ctx-dev.");
}

function hostnameOfUrl(raw: string | null | undefined): string {
  if (!raw) return "";
  try {
    return new URL(raw).hostname;
  } catch {
    return "";
  }
}

function defaultHostname(): string {
  return typeof window !== "undefined" ? window.location.hostname : "";
}

function defaultProtocol(): string {
  return typeof window !== "undefined" ? window.location.protocol : "";
}

function defaultMetaDev(): boolean {
  return Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
}

function hasDevUrlHost(urls: readonly (string | null | undefined)[]): boolean {
  return urls.some((u) => isDevHost(hostnameOfUrl(u)));
}

/** True in dev builds, against dev hosts (`localhost`, `127.0.0.1`, `ctx-dev.*`), or in the local `app:` desktop shell. */
export function isPerfHudDevEnvironment(env?: PerfHudEnv): boolean {
  const e = env ?? {};
  if (e.dev ?? defaultMetaDev()) return true;
  if ((e.protocol ?? defaultProtocol()) === "app:") return true;
  return isDevHost(e.hostname ?? defaultHostname()) || hasDevUrlHost([e.apiBaseUrl, e.wsBaseUrl]);
}

/** Resolve whether the FPS/spike graph HUD should be visible, honoring persisted user override. */
export function readPerfHudEnabled(
  storage: Pick<Storage, "getItem"> | null | undefined,
  defaultEnabled: boolean,
): boolean {
  try {
    const raw = storage?.getItem(PERF_HUD_STORAGE_KEY);
    if (raw === "1" || raw === "true") return true;
    if (raw === "0" || raw === "false") return false;
  } catch {
    // Ignore restricted storage environments.
  }
  return defaultEnabled;
}

/** Persist the user's explicit FPS HUD visibility toggle. */
export function writePerfHudEnabled(storage: Pick<Storage, "setItem"> | null | undefined, enabled: boolean): void {
  try {
    storage?.setItem(PERF_HUD_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // Ignore restricted storage environments.
  }
}

/** Return the frame-bar severity color for a single frame duration against the active display budget. */
export function frameBarColor(ms: number, budgetMs = PERF_STUTTER_MS): string {
  const redAt = budgetMs <= 9.5 ? 14.0 : PERF_STUTTER_MS;
  const warnAt = budgetMs <= 9.5 ? budgetMs + 1.5 : PERF_WARN_MS;
  if (ms > redAt) return "oklch(0.64 0.21 25)";
  if (ms > warnAt) return "oklch(0.76 0.16 75)";
  return "oklch(0.68 0.16 150)";
}

/** Draw the 64-bar frame-time spike sparkline directly on a 2D canvas without DOM churn. */
export function drawPerfSparkline(ctx: CanvasRenderingContext2D, opts: PerfSparklineOptions): void {
  const { width: cssW, height: cssH, dpr, samples, isDark } = opts;
  const budgetMs = opts.budgetMs ?? PERF_STUTTER_MS;
  const bw = Math.max(1, Math.round(cssW * dpr));
  const bh = Math.max(1, Math.round(cssH * dpr));
  if (ctx.canvas.width !== bw || ctx.canvas.height !== bh) {
    ctx.canvas.width = bw;
    ctx.canvas.height = bh;
  }
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cssW, cssH);

  // Reference budget lines: 16.67ms (60Hz) and 8.33ms (120Hz)
  const y16 = cssH - (16.67 / PERF_GRAPH_CEIL_MS) * cssH;
  const y8 = cssH - (8.33 / PERF_GRAPH_CEIL_MS) * cssH;
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 2]);
  ctx.strokeStyle = isDark ? "oklch(0.72 0.15 25 / 0.35)" : "oklch(0.55 0.18 25 / 0.30)";
  ctx.beginPath();
  ctx.moveTo(0, Math.round(y16) + 0.5);
  ctx.lineTo(cssW, Math.round(y16) + 0.5);
  ctx.stroke();

  ctx.strokeStyle = isDark ? "oklch(0.85 0 0 / 0.14)" : "oklch(0.25 0 0 / 0.12)";
  ctx.beginPath();
  ctx.moveTo(0, Math.round(y8) + 0.5);
  ctx.lineTo(cssW, Math.round(y8) + 0.5);
  ctx.stroke();
  ctx.setLineDash([]);

  // Right-aligned chronological bars (oldest left -> newest right)
  const slots = PERF_GRAPH_BARS;
  const step = cssW / slots;
  const barW = Math.max(1, step - 0.5);
  const n = Math.min(samples.length, slots);
  const startSlot = slots - n;
  for (let i = 0; i < n; i++) {
    const ms = samples[samples.length - n + i] ?? 0;
    const h = Math.max(1.5, Math.min(cssH, (ms / PERF_GRAPH_CEIL_MS) * cssH));
    ctx.fillStyle = frameBarColor(ms, budgetMs);
    ctx.fillRect((startSlot + i) * step, cssH - h, barW, h);
  }
  ctx.restore();
}

export interface PerfTelemetryIssueInput {
  refreshHz: number;
  hitchMsPerSec: number;
  worst1sHitchMsPerSec: number;
  p95FrameMs: number;
  p95InputMs: number;
  frames: number;
  hitches: readonly PerfHitchRecord[];
  gpu?: PerfGpuSummaryInput | null | undefined;
}

function taggedCount(label: string, count: number | undefined, detail: string | null | undefined): string {
  if (!count) return "";
  return `${label}=${count}${detail ? `(${detail.slice(0, 50)})` : ""}`;
}

function formatGpuSummarySuffix(gpu: PerfGpuSummaryInput | null | undefined): string {
  if (!gpu) return "";
  const parts = [
    gpu.surfaceFormat ? `${gpu.surfaceFormat}/${gpu.toneMappingMode === "extended" ? "hdr" : "sdr"}` : "",
    taggedCount("err", gpu.gpuErrorCount, gpu.lastGpuError),
    gpu.deviceLostReason ? `lost=${gpu.deviceLostReason.slice(0, 40)}` : "",
    taggedCount("uploadFail", gpu.failedLiveUploads, gpu.lastUploadError),
  ].filter(Boolean);
  return parts.length > 0 ? ` | gpu: ${parts.join(" ")}` : "";
}

/** Format a compact single-line telemetry summary for `dev-review` issue auto-attachment. */
export function formatPerfIssueContext(input: PerfTelemetryIssueInput): string | null {
  const gpuSuffix = formatGpuSummarySuffix(input.gpu);
  if (input.frames < 4) return gpuSuffix ? `[perf]${gpuSuffix}` : null;
  const r1 = (n: number): number => Number(n.toFixed(1));
  const base =
    `[perf] ${input.refreshHz}Hz | hitch ${r1(input.hitchMsPerSec)}ms/s ` +
    `(worst1s ${r1(input.worst1sHitchMsPerSec)}ms/s) | p95 ${r1(input.p95FrameMs)}ms | ` +
    `inP95 ${r1(input.p95InputMs)}ms`;
  const top = [...input.hitches].sort((a, b) => b.gapMs - a.gapMs)[0];
  if (!top) return `${base}${gpuSuffix}`;
  const loaf = top.loafScript ? `, loaf ${top.loafScript}` : "";
  return (
    `${base} | top: ${top.gesture} ${r1(top.gapMs)}ms ` +
    `(in ${r1(top.inputMs)}, wasm ${r1(top.wasmMs)}, gpu ${r1(top.gpuMs)}${loaf})${gpuSuffix}`
  );
}
