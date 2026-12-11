// Shared types, trend/leak analysis, sorting, filtering, and formatting for Context's
// Chrome-style Task Manager (Levels 1–4: OS phys_footprint, CDP DOM/listener/heap counters,
// Context shell surface breakdown, and on-demand GC / allocation sampling / heap snapshots).

export type TaskProcessKind =
  | "main"
  | "gpu"
  | "utility"
  | "sidebar"
  | "context"
  | "writing"
  | "popout"
  | "tab"
  | "devtools"
  | "subframe"
  | "live-frame"
  | "extension"
  | "task-manager"
  | "sidecar"
  | "other";

export type TaskFilterCategory = "all" | "app" | "tabs" | "extensions" | "leaks";

export type TaskSortField = "footprint" | "cpu" | "heap" | "dom" | "listeners" | "growth" | "title" | "pid";

type LeakLevel = "none" | "watch" | "likely";

export interface ProcessSample {
  /** Unix ms timestamp. */
  at: number;
  /** Physical footprint (macOS phys_footprint, else Electron workingSetSize) in KiB. */
  footprintKb: number;
  jsHeapUsedKb?: number;
  domNodes?: number;
  jsEventListeners?: number;
}

/** Level 3: memory/resource attribution inside the shared Context shell renderer process. */
export interface ShellSurfaceItem {
  id: "canvas" | "agents" | "terminals" | "outliner" | "live-frames";
  label: string;
  detail: string;
  /** Known byte estimate in KiB when available (e.g. Canvas WASM + tracked WebGPU atlases/buffers). */
  estimatedKb?: number;
  /** Secondary breakdown note (e.g. "WASM 24 MB, GPU est. 180 MB"). */
  subdetail?: string;
  count?: number;
}

/** Telemetry reported directly by a Context renderer (preload + shell probe, no CDP attach). */
export interface RendererProbeResult {
  jsHeapUsedKb?: number;
  jsHeapTotalKb?: number;
  blinkAllocatedKb?: number;
  domNodes?: number;
  shellItems?: ShellSurfaceItem[];
}

export interface ProcessRow {
  /** Stable logical key across live polls (e.g. "main", "gpu", "pid:1234:1700000"). */
  key: string;
  pid: number;
  creationTime: number;
  /** Electron process type ("Browser", "GPU", "Tab", "Utility", etc.) or "Sidecar". */
  type: string;
  kind: TaskProcessKind;
  title: string;
  subtitle?: string;
  webContentsId?: number;
  tabUid?: string;
  extensionId?: string;
  frameId?: string;
  /** True for the Task Manager window itself so users can distinguish observer overhead. */
  isSelf?: boolean;
  /** Physical footprint (exact macOS ri_phys_footprint when native addon loaded; else workingSetSize) in KiB. */
  footprintKb: number;
  /** Working set / resident size in KiB. */
  workingSetKb: number;
  /** Peak working set in KiB. */
  peakKb: number;
  /** CPU percentage since last sample (can exceed 100% on multi-core). */
  cpuPct: number;
  /** V8 JS heap used / total in KiB (main process, own renderers, or CDP deep probe). */
  jsHeapUsedKb?: number;
  jsHeapTotalKb?: number;
  /** Main process Node/V8 external + ArrayBuffer memory in KiB. */
  externalKb?: number;
  arrayBuffersKb?: number;
  /** Blink allocator bytes in KiB (own renderers). */
  blinkAllocatedKb?: number;
  /** Live DOM node count (own renderers or CDP deep probe). */
  domNodes?: number;
  /** Live JS event listener count (CDP deep probe — classic leak signal). */
  jsEventListeners?: number;
  /** Live Document count in the renderer (CDP deep probe). */
  documents?: number;
  /** Whether CDP deep metrics were skipped because user DevTools are attached. */
  devtoolsAttached?: boolean;
  /** Nested sub-items (e.g. shared subframes or Level 3 Context shell breakdown). */
  shellItems?: ShellSurfaceItem[];
  /** Additional pages/frames sharing this OS process. */
  sharedTitles?: string[];
  canKill: boolean;
  canReload: boolean;
  canFocus: boolean;
  canGc: boolean;
  canSnapshot: boolean;
  canSampleAlloc: boolean;
  /** Rolling live sample ring for sparkline + growth slope. */
  samples: ProcessSample[];
  /** Estimated footprint growth rate in MB/hour (null until enough history). */
  growthMbPerHr: number | null;
  leakLevel: LeakLevel;
  leakReason?: string;
}

export interface AllocationHotspot {
  functionName: string;
  url: string;
  lineNumber: number;
  selfKb: number;
  totalKb: number;
}

export interface AllocationSampleReport {
  pid: number;
  processTitle: string;
  durationMs: number;
  totalAllocatedKb: number;
  hotspots: AllocationHotspot[];
  savedPath?: string;
  finishedAt: number;
}

export interface TaskManagerSnapshot {
  at: number;
  totalFootprintKb: number;
  totalWorkingSetKb: number;
  totalCpuPct: number;
  processCount: number;
  leakSuspectCount: number;
  footprintSource: "phys_footprint" | "working_set";
  deepMetricsEnabled: boolean;
  orphanedCrashpadCount: number;
  activeSamplingPid: number | null;
  samplingStartedAt: number | null;
  lastAllocReport: AllocationSampleReport | null;
  processes: ProcessRow[];
}

export type TaskManagerAction =
  | { kind: "gc"; pid: number; webContentsId?: number }
  | { kind: "snapshot"; pid: number; webContentsId?: number; title: string }
  | { kind: "sample-start"; pid: number; webContentsId?: number; title: string }
  | { kind: "sample-stop" }
  | { kind: "reload"; webContentsId: number }
  | { kind: "focus"; webContentsId?: number; tabUid?: string; processKind: TaskProcessKind }
  | { kind: "kill"; pid: number; webContentsId?: number; tabUid?: string }
  | { kind: "reveal-file"; path: string }
  | { kind: "set-deep-metrics"; enabled: boolean }
  | { kind: "cleanup-crashpads" };

export interface TaskManagerActionResult {
  ok: boolean;
  message?: string;
  savedPath?: string;
  sizeKb?: number;
  freedKb?: number;
  allocReport?: AllocationSampleReport;
}

export interface AppMemorySummary {
  totalGb: number;
  processCount: number;
  leakSuspectCount: number;
  footprintSource: "phys_footprint" | "working_set";
  topConsumers: { label: string; footprintMb: number; kind: TaskProcessKind }[];
}

/** Minimum elapsed span (ms) and samples before flagging a sustained leak trend. */
const MIN_TREND_SAMPLES = 5;
const MIN_TREND_SPAN_MS = 10_000;
const MIN_LEAK_SAMPLES = 8;
const MIN_LEAK_SPAN_MS = 20_000;

export interface TrendAnalysis {
  growthMbPerHr: number | null;
  leakLevel: LeakLevel;
  leakReason?: string;
}

function linearSlopePerMs(points: readonly { x: number; y: number }[]): number | null {
  const n = points.length;
  if (n < 2) return null;
  const x0 = points[0]?.x ?? 0;
  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;
  for (const p of points) {
    const dx = p.x - x0;
    sumX += dx;
    sumY += p.y;
    sumXX += dx * dx;
    sumXY += dx * p.y;
  }
  const denom = n * sumXX - sumX * sumX;
  if (denom <= 0) return null;
  return (n * sumXY - sumX * sumY) / denom;
}

/** Fraction of adjacent steps that are non-decreasing (ignoring tiny ±1% jitter). */
function monotonicUpRatio(values: readonly number[], tolerance: number): number {
  if (values.length < 2) return 0;
  let upOrFlat = 0;
  let strictUp = 0;
  for (let i = 1; i < values.length; i++) {
    const delta = (values[i] ?? 0) - (values[i - 1] ?? 0);
    if (delta >= -tolerance) upOrFlat += 1;
    if (delta > tolerance) strictUp += 1;
  }
  if (strictUp === 0) return 0;
  return upOrFlat / (values.length - 1);
}

/** Analyze rolling live samples to estimate MB/hr growth and surface probable memory/DOM/listener leaks. */
export function analyzeProcessTrend(samples: readonly ProcessSample[]): TrendAnalysis {
  if (samples.length < MIN_TREND_SAMPLES) {
    return { growthMbPerHr: null, leakLevel: "none" };
  }
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (!first || !last) return { growthMbPerHr: null, leakLevel: "none" };
  const spanMs = last.at - first.at;
  if (spanMs < MIN_TREND_SPAN_MS) {
    return { growthMbPerHr: null, leakLevel: "none" };
  }

  const slopeKbPerMs = linearSlopePerMs(samples.map((s) => ({ x: s.at, y: s.footprintKb })));
  const growthMbPerHr = slopeKbPerMs !== null ? Math.round(((slopeKbPerMs * 3_600_000) / 1024) * 10) / 10 : null;

  if (samples.length < MIN_LEAK_SAMPLES || spanMs < MIN_LEAK_SPAN_MS) {
    return { growthMbPerHr, leakLevel: "none" };
  }

  const deltaFootprintMb = (last.footprintKb - first.footprintKb) / 1024;
  const footprintMono = monotonicUpRatio(
    samples.map((s) => s.footprintKb),
    Math.max(256, first.footprintKb * 0.005),
  );

  // Check JS event listeners (highest-signal renderer leak indicator)
  const listenerPts = samples.filter(
    (s): s is ProcessSample & { jsEventListeners: number } => typeof s.jsEventListeners === "number",
  );
  const firstListener = listenerPts[0];
  const lastListener = listenerPts[listenerPts.length - 1];
  if (listenerPts.length >= MIN_LEAK_SAMPLES && firstListener && lastListener) {
    const deltaL = lastListener.jsEventListeners - firstListener.jsEventListeners;
    const monoL = monotonicUpRatio(
      listenerPts.map((s) => s.jsEventListeners),
      1,
    );
    if (deltaL >= 50 && monoL >= 0.85) {
      return { growthMbPerHr, leakLevel: "likely", leakReason: `Listeners +${deltaL}` };
    }
    if (deltaL >= 20 && monoL >= 0.8) {
      return { growthMbPerHr, leakLevel: "watch", leakReason: `Listeners +${deltaL}` };
    }
  }

  // Check DOM node growth
  const domPts = samples.filter((s): s is ProcessSample & { domNodes: number } => typeof s.domNodes === "number");
  const firstDom = domPts[0];
  const lastDom = domPts[domPts.length - 1];
  if (domPts.length >= MIN_LEAK_SAMPLES && firstDom && lastDom) {
    const deltaD = lastDom.domNodes - firstDom.domNodes;
    const monoD = monotonicUpRatio(
      domPts.map((s) => s.domNodes),
      5,
    );
    if (deltaD >= 400 && monoD >= 0.85) {
      return { growthMbPerHr, leakLevel: "likely", leakReason: `DOM +${formatCompactCount(deltaD)}` };
    }
  }

  // Check sustained physical footprint climb
  if (growthMbPerHr !== null && deltaFootprintMb >= 12 && growthMbPerHr >= 60 && footprintMono >= 0.8) {
    return { growthMbPerHr, leakLevel: "likely", leakReason: formatGrowthRate(growthMbPerHr) };
  }
  if (growthMbPerHr !== null && deltaFootprintMb >= 5 && growthMbPerHr >= 20 && footprintMono >= 0.75) {
    return { growthMbPerHr, leakLevel: "watch", leakReason: formatGrowthRate(growthMbPerHr) };
  }

  return { growthMbPerHr, leakLevel: "none" };
}

export function formatMemKb(kb: number | undefined): string {
  if (kb === undefined || !Number.isFinite(kb) || kb < 0) return "";
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  const gb = mb / 1024;
  return `${gb < 10 ? gb.toFixed(2) : gb.toFixed(1)} GB`;
}

export function formatCompactCount(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n) || n < 0) return "";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}k`;
  return String(Math.round(n));
}

export function formatGrowthRate(mbPerHr: number | null): string {
  if (mbPerHr === null || !Number.isFinite(mbPerHr)) return "";
  if (Math.abs(mbPerHr) < 1) return "steady";
  const sign = mbPerHr > 0 ? "+" : "-";
  const abs = Math.abs(mbPerHr);
  if (abs >= 1024) return `${sign}${(abs / 1024).toFixed(1)} GB/h`;
  return `${sign}${abs < 10 ? abs.toFixed(1) : Math.round(abs)} MB/h`;
}

export function formatCpuPct(pct: number): string {
  if (!Number.isFinite(pct) || pct < 0.05) return "0%";
  if (pct < 10) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

const APP_KINDS = new Set<TaskProcessKind>([
  "main",
  "gpu",
  "utility",
  "sidebar",
  "context",
  "writing",
  "popout",
  "task-manager",
  "sidecar",
]);

const TAB_KINDS = new Set<TaskProcessKind>(["tab", "devtools", "subframe", "live-frame"]);

function matchesCategory(row: ProcessRow, category: TaskFilterCategory): boolean {
  if (category === "all") return true;
  if (category === "app") return APP_KINDS.has(row.kind);
  if (category === "tabs") return TAB_KINDS.has(row.kind);
  if (category === "extensions") return row.kind === "extension";
  return row.leakLevel !== "none";
}

export function filterProcessRows(
  rows: readonly ProcessRow[],
  category: TaskFilterCategory,
  query: string,
): ProcessRow[] {
  const q = query.trim().toLowerCase();
  return rows.filter((row) => {
    if (!matchesCategory(row, category)) return false;
    if (!q) return true;
    return (
      row.title.toLowerCase().includes(q) ||
      (row.subtitle?.toLowerCase().includes(q) ?? false) ||
      row.type.toLowerCase().includes(q) ||
      String(row.pid).includes(q) ||
      (row.sharedTitles?.some((t) => t.toLowerCase().includes(q)) ?? false)
    );
  });
}

export function sortProcessRows(
  rows: readonly ProcessRow[],
  field: TaskSortField,
  direction: "asc" | "desc",
): ProcessRow[] {
  const dir = direction === "asc" ? 1 : -1;
  const numCmp = (a: number | undefined | null, b: number | undefined | null): number => {
    const av = a ?? -1;
    const bv = b ?? -1;
    return (av - bv) * dir;
  };
  return [...rows].sort((a, b) => {
    let cmp = 0;
    if (field === "footprint") cmp = numCmp(a.footprintKb, b.footprintKb);
    else if (field === "cpu") cmp = numCmp(a.cpuPct, b.cpuPct);
    else if (field === "heap") cmp = numCmp(a.jsHeapUsedKb, b.jsHeapUsedKb);
    else if (field === "dom") cmp = numCmp(a.domNodes, b.domNodes);
    else if (field === "listeners") cmp = numCmp(a.jsEventListeners, b.jsEventListeners);
    else if (field === "growth") cmp = numCmp(a.growthMbPerHr, b.growthMbPerHr);
    else if (field === "pid") cmp = numCmp(a.pid, b.pid);
    else cmp = a.title.localeCompare(b.title) * dir;
    return cmp || b.footprintKb - a.footprintKb || a.pid - b.pid;
  });
}
