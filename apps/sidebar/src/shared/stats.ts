// Shared types, warning evaluation, bucketed history, formatting, and SVG sparkline geometry for
// the sidebar's bottom micro dashboard (local + SSH disk space and repo SLOC).

export type WarnUnit = "pct" | "gb";

export interface WarnRule {
  /** "pct": warn when usedPct >= value; "gb": warn when availGb <= value. */
  unit: WarnUnit;
  value: number;
}

export interface DiskTargetConfig {
  /** SSH host alias (e.g. "neutron", "dw-2-2") or "local". */
  host: string;
  /** Mountpoint path (e.g. "/", "/mnt/pccfs2"). */
  mount: string;
  /** Optional short display label for the tile. */
  label?: string;
}

export interface RepoTargetConfig {
  /** SSH host alias (e.g. "neutron") or "local". */
  host: string;
  /** Repository directory path (e.g. "~/dev/note-agent" or "/Users/vin/dev/foo"). */
  path: string;
  /** Optional short display label for the tile. */
  label?: string;
}

export interface StatsConfig {
  /** Fallback rule for machines without an explicit per-target override. */
  defaultWarn: WarnRule;
  /** Optional per-target overrides keyed by target id ("local", "neutron", "dw-2-2:/mnt/pccfs2", "mem:neutron"). */
  overrides: Record<string, WarnRule>;
  /** Explicit allowlist of remote (and extra local) (host, mount) disk targets to poll. */
  targets: DiskTargetConfig[];
  /** Explicit allowlist of git repositories (local or SSH) to track SLOC on commit changes. */
  repos: RepoTargetConfig[];
  /** Explicit allowlist of hosts ("local" or SSH alias) to track RAM + swap headroom. */
  memoryHosts: string[];
  /** Warn threshold in GB for Context's own total physical footprint (default 2.5 GB). */
  appWarnGb?: number;
}

export interface DiskSample {
  /** Unix ms timestamp. */
  at: number;
  /** 0..100 percentage of total space not available to write. */
  usedPct: number;
  availGb: number;
  totalGb: number;
}

export interface MemorySample {
  /** Unix ms timestamp. */
  at: number;
  /** 0..100 percentage of combined RAM + swap used. */
  usedPct: number;
  availGb: number;
  totalGb: number;
  ramAvailGb: number;
  swapFreeGb: number;
}

export interface StatMachineBase {
  id: string;
  host: string;
  label: string;
  local: boolean;
  hostname?: string;
  status: "ok" | "offline" | "loading";
  error?: string;
  usedPct: number;
  availGb: number;
  totalGb: number;
  updatedAt: number;
}

export interface DiskMachine extends StatMachineBase {
  /** Mountpoint path ("/" or e.g. "/mnt/pccfs2"). */
  mount: string;
  samples: DiskSample[];
}

export interface MemoryMachine extends StatMachineBase {
  ramTotalGb: number;
  ramAvailGb: number;
  swapTotalGb: number;
  swapFreeGb: number;
  samples: MemorySample[];
}

export interface SlocLang {
  name: string;
  files: number;
  lines: number;
}

export interface SlocSample {
  at: number;
  total: number;
  /** Git commit SHA measured for this sample. */
  sha?: string;
}

export interface SlocReport {
  /** Stable id: "<host>:<path>". */
  id: string;
  host: string;
  path: string;
  repo: string;
  source: "local" | "ssh";
  status: "ok" | "offline" | "loading";
  error?: string;
  /** Commit SHA of the measured ref (`main` if present, else `HEAD`). */
  sha?: string;
  total: number;
  files: number;
  languages: SlocLang[];
  samples: SlocSample[];
  updatedAt: number;
}

export interface AppMemorySample {
  at: number;
  totalGb: number;
  processCount: number;
}

export interface AppMemoryStats {
  totalGb: number;
  processCount: number;
  leakSuspectCount: number;
  footprintSource: "phys_footprint" | "working_set";
  topConsumers: { label: string; footprintMb: number }[];
  samples: AppMemorySample[];
  updatedAt: number;
}

type UsageLimitPace = "ahead" | "on" | "under";
type UsageLimitTone = "neutral" | "warn" | "critical";

export interface UsageLimitWindow {
  id: string;
  kind: "session" | "weekly" | "monthly" | "other";
  label: string;
  remainingPercent: number;
  paceRemainingPercent: number | null;
  pace: UsageLimitPace | null;
  resetsAt?: string;
}

export interface UsageLimitPlan {
  id: string;
  driver: string;
  label: string;
  primaryWindow: UsageLimitWindow;
  windows: UsageLimitWindow[];
  tone: UsageLimitTone;
  resetCreditsCount: number;
  resetCreditsLabel?: string;
  resetCreditsNextExpiresAt?: string;
  sourceLabel?: string;
  environmentId?: string;
  accountCount: number;
  checkedAt?: string;
}

export interface StatsSnapshot {
  disks: DiskMachine[];
  memories: MemoryMachine[];
  slocs: SlocReport[];
  appMemory?: AppMemoryStats;
  usageLimits?: UsageLimitPlan[];
  config: StatsConfig;
  /** SSH host aliases read locally from `~/.ssh/config` (plus any configured custom hosts). */
  availableHosts: string[];
  polling: boolean;
}

export const DEFAULT_APP_WARN_GB = 2.5;

export type DiskSeverity = "ok" | "warn" | "critical" | "offline";

export const DEFAULT_STATS_CONFIG: StatsConfig = {
  defaultWarn: { unit: "pct", value: 85 },
  overrides: {},
  targets: [],
  repos: [],
  memoryHosts: [],
};

/** 30-minute time buckets × 48 = 24 hours of disk history, with the current bucket updated live. */
export const DISK_BUCKET_MS = 30 * 60_000;
export const MAX_DISK_BUCKETS = 48;
const MAX_SLOC_SAMPLES = 48;

const SAFE_HOST_RE = /^[A-Za-z0-9._@:-]{1,64}$/;
const SAFE_MOUNT_RE = /^\/[A-Za-z0-9._/@:+-]{0,200}$/;
const SAFE_REPO_PATH_RE = /^(?:~\/|\/)[A-Za-z0-9._/@:+-]{1,200}$/;

export function normalizeMount(mount: string): string {
  const trimmed = mount.trim();
  if (!trimmed || trimmed === "/") return "/";
  const collapsed = trimmed.replace(/\/+$/, "");
  return collapsed.startsWith("/") ? collapsed : `/${collapsed}`;
}

export function normalizeRepoPath(repoPath: string): string {
  const trimmed = repoPath.trim().replace(/\/+$/, "");
  return trimmed;
}

export function isValidHost(host: string): boolean {
  return SAFE_HOST_RE.test(host.trim());
}

export function isValidMount(mount: string): boolean {
  return SAFE_MOUNT_RE.test(normalizeMount(mount));
}

export function isValidRepoPath(repoPath: string): boolean {
  return SAFE_REPO_PATH_RE.test(normalizeRepoPath(repoPath));
}

export function diskTargetId(host: string, mount: string): string {
  const m = normalizeMount(mount);
  return m === "/" ? host : `${host}:${m}`;
}

export function repoTargetId(host: string, repoPath: string): string {
  return `${host}:${normalizeRepoPath(repoPath)}`;
}

export function memoryTargetId(host: string): string {
  return `mem:${host}`;
}

export function memoryTargetLabel(host: string, localName?: string): string {
  const base = host === "local" ? (localName ?? "local") : host;
  return `${base} mem`;
}

export function diskTargetLabel(host: string, mount: string, custom?: string): string {
  if (custom?.trim()) return custom.trim();
  const m = normalizeMount(mount);
  if (m === "/") return host;
  const seg = m.split("/").filter(Boolean).pop();
  return seg ?? host;
}

export function repoTargetLabel(repoPath: string, custom?: string): string {
  if (custom?.trim()) return custom.trim();
  const seg = normalizeRepoPath(repoPath).split("/").filter(Boolean).pop();
  return seg ?? "repo";
}

/** Simple time-bucketed downsampling: updates the active bucket in place and appends on boundary. */
export function recordBucketedSample<T extends { at: number }>(
  samples: readonly T[],
  sample: T,
  bucketMs: number,
  maxBuckets: number,
): T[] {
  const bucket = Math.floor(sample.at / bucketMs);
  const last = samples[samples.length - 1];
  if (last && Math.floor(last.at / bucketMs) === bucket) {
    return [...samples.slice(0, -1), sample];
  }
  return [...samples, sample].slice(-maxBuckets);
}

/** Append a SLOC sample only when the commit SHA changed (or update in place if same SHA). */
export function recordCommitSlocSample(
  samples: readonly SlocSample[],
  sample: SlocSample,
  maxSamples = MAX_SLOC_SAMPLES,
): SlocSample[] {
  const last = samples[samples.length - 1];
  if (last && sample.sha && last.sha === sample.sha) {
    return [...samples.slice(0, -1), sample];
  }
  return [...samples, sample].slice(-maxSamples);
}

export function ruleForMachine(config: StatsConfig, machineId: string): WarnRule {
  return config.overrides[machineId] ?? config.defaultWarn;
}

/** Convert a warning rule to its equivalent 0..100 used-% line for sparkline rendering. */
export function warnRuleAsUsedPct(rule: WarnRule, totalGb: number): number | null {
  if (rule.unit === "pct") return clamp(rule.value, 0, 100);
  if (totalGb <= 0) return null;
  return clamp((1 - rule.value / totalGb) * 100, 0, 100);
}

export type SeverityTarget = Pick<DiskMachine, "id" | "status" | "usedPct" | "availGb">;

/** Evaluate whether a disk or memory tile breaches its configured warning point (or critical >=95% / <35% rule). */
export function evaluateDiskSeverity(machine: SeverityTarget, config: StatsConfig): DiskSeverity {
  if (machine.status === "offline") return "offline";
  if (machine.status === "loading") return "ok";
  const rule = ruleForMachine(config, machine.id);
  const breached = rule.unit === "pct" ? machine.usedPct >= rule.value : machine.availGb <= rule.value;
  if (!breached) return "ok";
  const critical =
    rule.unit === "pct"
      ? machine.usedPct >= Math.min(98, Math.max(95, rule.value + 7))
      : machine.availGb <= Math.max(2, rule.value * 0.35);
  return critical ? "critical" : "warn";
}

export function evaluateAppMemorySeverity(app: AppMemoryStats, config: StatsConfig): DiskSeverity {
  const warnGb = config.appWarnGb ?? DEFAULT_APP_WARN_GB;
  if (app.leakSuspectCount > 0 || app.totalGb >= warnGb * 1.4) return "critical";
  if (app.totalGb >= warnGb) return "warn";
  return "ok";
}

export function appMemorySparkRange(values: readonly number[], warnGb: number): { min: number; max: number } {
  const nums = [...values, warnGb];
  const hi = Math.max(0.5, Math.ceil(Math.max(...nums) * 1.15 * 10) / 10);
  return { min: 0, max: hi };
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function sanitizeWarnRule(raw: unknown, fallback: WarnRule): WarnRule {
  if (!raw || typeof raw !== "object") return fallback;
  const r = raw as { unit?: unknown; value?: unknown };
  const unit: WarnUnit = r.unit === "gb" ? "gb" : r.unit === "pct" ? "pct" : fallback.unit;
  const num = typeof r.value === "number" && Number.isFinite(r.value) ? r.value : fallback.value;
  const value = unit === "pct" ? Math.round(clamp(num, 1, 99)) : Math.round(clamp(num, 1, 100_000) * 10) / 10;
  return { unit, value };
}

function sanitizeTarget(raw: unknown): DiskTargetConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as { host?: unknown; mount?: unknown; label?: unknown };
  if (typeof t.host !== "string" || typeof t.mount !== "string") return null;
  const host = t.host.trim();
  const mount = normalizeMount(t.mount);
  if (!isValidHost(host) || !isValidMount(mount)) return null;
  const label = typeof t.label === "string" && t.label.trim() ? t.label.trim().slice(0, 32) : undefined;
  return label ? { host, mount, label } : { host, mount };
}

function sanitizeRepoTarget(raw: unknown): RepoTargetConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as { host?: unknown; path?: unknown; label?: unknown };
  if (typeof t.host !== "string" || typeof t.path !== "string") return null;
  const host = t.host.trim();
  const path = normalizeRepoPath(t.path);
  if (!isValidHost(host) || !isValidRepoPath(path)) return null;
  const label = typeof t.label === "string" && t.label.trim() ? t.label.trim().slice(0, 32) : undefined;
  return label ? { host, path, label } : { host, path };
}

function dedupeById<T>(items: readonly T[], idOf: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const id = idOf(item);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(item);
  }
  return out;
}

function sanitizeMemoryHosts(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const hosts = raw
    .filter((x): x is string => typeof x === "string")
    .map((h) => h.trim())
    .filter(isValidHost);
  return dedupeById(hosts, (h) => h);
}

export function sanitizeStatsConfig(raw: unknown): StatsConfig {
  if (!raw || typeof raw !== "object") {
    return {
      defaultWarn: { ...DEFAULT_STATS_CONFIG.defaultWarn },
      overrides: {},
      targets: [],
      repos: [],
      memoryHosts: [],
    };
  }
  const obj = raw as {
    defaultWarn?: unknown;
    overrides?: unknown;
    targets?: unknown;
    repos?: unknown;
    memoryHosts?: unknown;
    appWarnGb?: unknown;
  };
  const defaultWarn = sanitizeWarnRule(obj.defaultWarn, DEFAULT_STATS_CONFIG.defaultWarn);
  const overrides: Record<string, WarnRule> = {};
  if (obj.overrides && typeof obj.overrides === "object") {
    for (const [key, val] of Object.entries(obj.overrides as Record<string, unknown>)) {
      if (!key || key.length > 160) continue;
      overrides[key] = sanitizeWarnRule(val, defaultWarn);
    }
  }
  const targets = Array.isArray(obj.targets)
    ? dedupeById(
        obj.targets.map(sanitizeTarget).filter((x): x is DiskTargetConfig => x !== null),
        (t) => diskTargetId(t.host, t.mount),
      )
    : [];
  const repos = Array.isArray(obj.repos)
    ? dedupeById(
        obj.repos.map(sanitizeRepoTarget).filter((x): x is RepoTargetConfig => x !== null),
        (r) => repoTargetId(r.host, r.path),
      )
    : [];
  const memoryHosts = sanitizeMemoryHosts(obj.memoryHosts);
  const appWarnGb =
    typeof obj.appWarnGb === "number" && Number.isFinite(obj.appWarnGb)
      ? Math.round(clamp(obj.appWarnGb, 0.5, 64) * 10) / 10
      : undefined;
  return { defaultWarn, overrides, targets, repos, memoryHosts, ...(appWarnGb !== undefined ? { appWarnGb } : {}) };
}

export function formatGb(gb: number): string {
  if (!Number.isFinite(gb) || gb <= 0) return "0MB";
  if (gb < 1) return `${Math.max(1, Math.round(gb * 1024))}MB`;
  if (gb < 10) return `${gb.toFixed(1)}GB`;
  if (gb < 1024) return `${Math.round(gb)}GB`;
  const tb = gb / 1024;
  if (tb < 10) return `${tb.toFixed(1)}TB`;
  if (tb < 1024) return `${Math.round(tb)}TB`;
  return `${(tb / 1024).toFixed(1)}PB`;
}

export function formatSloc(lines: number): string {
  if (!Number.isFinite(lines) || lines < 0) return "0";
  if (lines >= 1_000_000) return `${(lines / 1_000_000).toFixed(2)}M`;
  if (lines >= 10_000) return `${(lines / 1_000).toFixed(1)}k`;
  if (lines >= 1_000) return `${(lines / 1_000).toFixed(2)}k`;
  return String(Math.round(lines));
}

export function formatWarnRule(rule: WarnRule): string {
  return rule.unit === "pct" ? `>= ${rule.value}%` : `<= ${formatGb(rule.value)}`;
}

export interface SparklineGeometry {
  linePath: string;
  areaPath: string;
  lastX: number;
  lastY: number;
  thresholdY: number | null;
}

function normalizeRange(pts: readonly number[], min?: number, max?: number): { lo: number; hi: number } {
  const rawMin = min ?? Math.min(...pts);
  const rawMax = max ?? Math.max(...pts);
  return rawMax === rawMin ? { lo: rawMin - 1, hi: rawMax + 1 } : { lo: rawMin, hi: rawMax };
}

function resolveThresholdY(threshold: number | null | undefined, yOf: (v: number) => number): number | null {
  return typeof threshold === "number" && Number.isFinite(threshold) ? yOf(threshold) : null;
}

/** Compute a zoomed 0..100 Y-range that frames both recent disk readings and the warning line. */
export function diskSparkRange(values: readonly number[], warnPct: number | null): { min: number; max: number } {
  const nums = warnPct !== null && Number.isFinite(warnPct) ? [...values, warnPct] : [...values];
  if (nums.length === 0) return { min: 0, max: 100 };
  const lo = Math.max(0, Math.floor(Math.min(...nums) - 4));
  const hi = Math.min(100, Math.ceil(Math.max(...nums) + 3));
  return hi - lo < 8 ? { min: Math.max(0, lo - 4), max: Math.min(100, hi + 4) } : { min: lo, max: hi };
}

/** Build SVG polyline + area paths for a tiny sparkline inside `width × height`. */
export function buildSparkline(
  values: readonly number[],
  opts: { width: number; height: number; min?: number; max?: number; threshold?: number | null },
): SparklineGeometry {
  const padY = 1.5;
  const usableH = Math.max(1, opts.height - padY * 2);
  const pts = values.length >= 2 ? values : [values[0] ?? 0, values[0] ?? 0];
  const { lo, hi } = normalizeRange(pts, opts.min, opts.max);
  const yOf = (v: number): number => Number((padY + (1 - clamp((v - lo) / (hi - lo), 0, 1)) * usableH).toFixed(2));
  const step = opts.width / Math.max(1, pts.length - 1);
  const coords = pts.map((v, i) => ({ x: Number((i * step).toFixed(2)), y: yOf(v) }));
  const linePath = coords.map((p, i) => `${i === 0 ? "M" : "L"}${p.x} ${p.y}`).join(" ");
  const last = coords[coords.length - 1] ?? { x: opts.width, y: opts.height / 2 };
  const areaPath = `${linePath} L${last.x} ${opts.height} L0 ${opts.height} Z`;
  return { linePath, areaPath, lastX: last.x, lastY: last.y, thresholdY: resolveThresholdY(opts.threshold, yOf) };
}

/** Sort machines: local first, neutron second, then highest severity / usedPct. */
export function sortDiskMachines<T extends StatMachineBase>(machines: readonly T[], config: StatsConfig): T[] {
  const severityRank: Record<DiskSeverity, number> = { critical: 0, warn: 1, offline: 2, ok: 3 };
  const isNeutron = (m: StatMachineBase): boolean => m.host === "neutron" || m.id === "neutron";
  return [...machines].sort((a, b) => {
    if (a.local !== b.local) return a.local ? -1 : 1;
    if (isNeutron(a) !== isNeutron(b)) return isNeutron(a) ? -1 : 1;
    const sa = severityRank[evaluateDiskSeverity(a, config)];
    const sb = severityRank[evaluateDiskSeverity(b, config)];
    if (sa !== sb) return sa - sb;
    return b.usedPct - a.usedPct || a.label.localeCompare(b.label);
  });
}

/** Compact countdown string until an ISO timestamp (e.g. "3d 9h", "4h 12m", "28m", "now"). */
export function formatCountdownShort(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "";
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms)) return "";
  if (ms <= 0) return "now";
  if (ms < 60_000) return "<1m";
  const totalMins = Math.floor(ms / 60_000);
  if (totalMins < 60) return `${totalMins}m`;
  const totalHours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (totalHours < 24) return mins > 0 ? `${totalHours}h ${String(mins).padStart(2, "0")}m` : `${totalHours}h`;
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}
