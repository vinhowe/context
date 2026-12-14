// Shared types, capability derivation, leak detection, filtering, sorting, and formatting for Context's Task Manager.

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

export interface ProcessSample {
  at: number;
  footprintKb: number;
  domNodes?: number;
  jsEventListeners?: number;
}

export interface ShellSurfaceItem {
  id: "canvas" | "agents" | "terminals" | "outliner" | "live-frames";
  label: string;
  detail: string;
  estimatedKb?: number;
  subdetail?: string;
  count?: number;
}

export interface ProcessRow {
  key: string;
  pid: number;
  kind: TaskProcessKind;
  title: string;
  subtitle?: string;
  webContentsId?: number;
  tabUid?: string;
  isSelf?: boolean;
  footprintKb: number;
  workingSetKb: number;
  peakKb: number;
  cpuPct: number;
  jsHeapUsedKb?: number;
  jsHeapTotalKb?: number;
  externalKb?: number;
  arrayBuffersKb?: number;
  blinkAllocatedKb?: number;
  domNodes?: number;
  jsEventListeners?: number;
  documents?: number;
  devtoolsAttached?: boolean;
  shellItems?: ShellSurfaceItem[];
  sharedTitles?: string[];
  samples: ProcessSample[];
  growthMbPerHr: number | null;
  leakLevel: "none" | "watch" | "likely";
  leakReason?: string;
}

export interface AllocationSampleReport {
  pid: number;
  processTitle: string;
  durationMs: number;
  totalAllocatedKb: number;
  hotspots: { functionName: string; url: string; lineNumber: number; selfKb: number }[];
  savedPath?: string;
  finishedAt: number;
}

export interface TaskManagerSnapshot {
  at: number;
  footprintSource: "phys_footprint" | "working_set";
  deepMetricsEnabled: boolean;
  orphanedCrashpadCount: number;
  activeSamplingPid: number | null;
  lastAllocReport: AllocationSampleReport | null;
  processes: ProcessRow[];
}

export type TaskManagerAction =
  | { kind: "gc" | "snapshot" | "sample-start"; pid: number; webContentsId?: number; title?: string }
  | { kind: "kill"; pid: number; webContentsId?: number; tabUid?: string }
  | { kind: "focus"; webContentsId?: number; tabUid?: string; processKind: TaskProcessKind }
  | { kind: "reload"; webContentsId: number }
  | { kind: "reveal-file"; path: string }
  | { kind: "set-deep-metrics"; enabled: boolean }
  | { kind: "sample-stop" | "cleanup-crashpads" };

export interface TaskManagerActionResult {
  ok: boolean;
  message?: string;
  savedPath?: string;
  allocReport?: AllocationSampleReport;
}

const FOCUSABLE = new Set<TaskProcessKind>(["tab", "sidebar", "context", "writing", "popout"]);
const TAB_KINDS = new Set<TaskProcessKind>(["tab", "devtools", "subframe", "live-frame"]);

export function rowCapabilities(r: ProcessRow) {
  const hasWc = r.webContentsId !== undefined;
  return {
    canKill: r.kind !== "main" && r.kind !== "sidecar" && !r.isSelf,
    canReload: hasWc && r.kind !== "task-manager",
    canFocus: FOCUSABLE.has(r.kind),
    canProfile: (r.kind === "main" || (hasWc && !r.devtoolsAttached)) && !r.isSelf,
  };
}

function jumpOf(vals: readonly number[], tol: number) {
  if (vals.length < 8) return null;
  const steps = vals.length - 1;
  let nonDrop = 0;
  let strict = 0;
  for (let i = 1; i < vals.length; i++) {
    const d = (vals[i] ?? 0) - (vals[i - 1] ?? 0);
    if (d >= -tol) nonDrop += 1;
    if (d > tol) strict += 1;
  }
  // Require sustained multi-step growth so a single step jump followed by a flat plateau isn't flagged as a leak.
  const sustained = strict >= 3 && strict / steps >= 0.3;
  return { delta: (vals[vals.length - 1] ?? 0) - (vals[0] ?? 0), mono: sustained ? nonDrop / steps : 0 };
}

export function analyzeProcessTrend(samples: readonly ProcessSample[]): {
  growthMbPerHr: number | null;
  leakLevel: "none" | "watch" | "likely";
  leakReason?: string;
} {
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (samples.length < 5 || !first || !last || last.at - first.at < 10_000) {
    return { growthMbPerHr: null, leakLevel: "none" };
  }
  let sx = 0,
    sy = 0,
    sxx = 0,
    sxy = 0;
  for (const s of samples) {
    const dx = s.at - first.at;
    sx += dx;
    sy += s.footprintKb;
    sxx += dx * dx;
    sxy += dx * s.footprintKb;
  }
  const denom = samples.length * sxx - sx * sx;
  const slope = denom > 0 ? (samples.length * sxy - sx * sy) / denom : null;
  const growthMbPerHr = slope !== null ? Math.round(((slope * 3_600_000) / 1024) * 10) / 10 : null;
  if (samples.length < 8 || last.at - first.at < 20_000) return { growthMbPerHr, leakLevel: "none" };

  const nums = (f: (s: ProcessSample) => number | undefined) =>
    samples.map(f).filter((v): v is number => typeof v === "number");
  const l = jumpOf(
    nums((s) => s.jsEventListeners),
    1,
  );
  if (l && l.delta >= 50 && l.mono >= 0.85)
    return { growthMbPerHr, leakLevel: "likely", leakReason: `Listeners +${l.delta}` };
  if (l && l.delta >= 20 && l.mono >= 0.8)
    return { growthMbPerHr, leakLevel: "watch", leakReason: `Listeners +${l.delta}` };
  const d = jumpOf(
    nums((s) => s.domNodes),
    5,
  );
  if (d && d.delta >= 400 && d.mono >= 0.85)
    return { growthMbPerHr, leakLevel: "likely", leakReason: `DOM +${formatCompactCount(d.delta)}` };
  const fp = jumpOf(
    samples.map((s) => s.footprintKb),
    Math.max(256, first.footprintKb * 0.005),
  );
  if (growthMbPerHr !== null && fp) {
    if (fp.delta >= 12_288 && growthMbPerHr >= 60 && fp.mono >= 0.8)
      return { growthMbPerHr, leakLevel: "likely", leakReason: formatGrowthRate(growthMbPerHr) };
    if (fp.delta >= 5_120 && growthMbPerHr >= 20 && fp.mono >= 0.75)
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
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e4) return `${(n / 1e3).toFixed(1)}k`;
  return n >= 1e3 ? `${(n / 1e3).toFixed(2)}k` : String(Math.round(n));
}

export function formatGrowthRate(mbPerHr: number | null): string {
  if (mbPerHr === null || !Number.isFinite(mbPerHr)) return "";
  if (Math.abs(mbPerHr) < 1) return "steady";
  const a = Math.abs(mbPerHr);
  return `${mbPerHr > 0 ? "+" : "-"}${a >= 1024 ? `${(a / 1024).toFixed(1)} GB/h` : `${a < 10 ? a.toFixed(1) : Math.round(a)} MB/h`}`;
}

export function formatCpuPct(pct: number): string {
  return !Number.isFinite(pct) || pct < 0.05 ? "0%" : pct < 10 ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`;
}

export function filterProcessRows(rows: readonly ProcessRow[], cat: TaskFilterCategory, query: string): ProcessRow[] {
  const q = query.trim().toLowerCase();
  return rows.filter((r) => {
    const ok =
      cat === "all" ||
      (cat === "tabs" && TAB_KINDS.has(r.kind)) ||
      (cat === "extensions" && r.kind === "extension") ||
      (cat === "leaks" && r.leakLevel !== "none") ||
      (cat === "app" && !TAB_KINDS.has(r.kind) && r.kind !== "extension" && r.kind !== "other");
    return (
      ok &&
      (!q || [r.title, r.subtitle, String(r.pid), ...(r.sharedTitles ?? [])].some((s) => s?.toLowerCase().includes(q)))
    );
  });
}

const SORT_GET: Partial<Record<TaskSortField, (r: ProcessRow) => number | undefined | null>> = {
  footprint: (r) => r.footprintKb,
  cpu: (r) => r.cpuPct,
  heap: (r) => r.jsHeapUsedKb,
  dom: (r) => r.domNodes,
  listeners: (r) => r.jsEventListeners,
  growth: (r) => r.growthMbPerHr,
  pid: (r) => r.pid,
};

export function sortProcessRows(rows: readonly ProcessRow[], field: TaskSortField, dir: "asc" | "desc"): ProcessRow[] {
  const sign = dir === "asc" ? 1 : -1;
  const get = SORT_GET[field];
  return [...rows].sort(
    (a, b) =>
      (get ? ((get(a) ?? -1) - (get(b) ?? -1)) * sign : a.title.localeCompare(b.title) * sign) ||
      b.footprintKb - a.footprintKb ||
      a.pid - b.pid,
  );
}
