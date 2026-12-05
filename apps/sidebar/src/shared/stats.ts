// Shared types, warning evaluation, formatting, and SVG sparkline geometry for the sidebar's
// bottom micro dashboard (local + SSH disk space across configurable remotes/mountpoints + SLOC).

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

export interface StatsConfig {
  /** Fallback rule for machines without an explicit per-machine override. */
  defaultWarn: WarnRule;
  /** Optional per-target overrides keyed by target id ("local", "neutron", "dw-2-2:/mnt/pccfs2"). */
  overrides: Record<string, WarnRule>;
  /** Explicit allowlist of remote (and extra local) (host, mount) targets to poll. */
  targets: DiskTargetConfig[];
}

export interface DiskSample {
  /** Unix ms timestamp. */
  at: number;
  /** 0..100 percentage of total space not available to write. */
  usedPct: number;
  availGb: number;
  totalGb: number;
}

export interface DiskMachine {
  /** Stable id: "local" or SSH alias for "/", or "<host>:<mount>" for non-root mounts. */
  id: string;
  /** Host identifier ("local" or SSH alias). */
  host: string;
  /** Mountpoint path ("/" or e.g. "/mnt/pccfs2"). */
  mount: string;
  label: string;
  local: boolean;
  /** Canonical remote hostname used for deduplication. */
  hostname?: string;
  status: "ok" | "offline" | "loading";
  error?: string;
  usedPct: number;
  availGb: number;
  totalGb: number;
  samples: DiskSample[];
  updatedAt: number;
}

export interface SlocLang {
  name: string;
  files: number;
  lines: number;
}

export interface SlocSample {
  at: number;
  total: number;
}

export interface SlocReport {
  repo: string;
  source: "local" | "ssh";
  status: "ok" | "offline" | "loading";
  error?: string;
  total: number;
  files: number;
  languages: SlocLang[];
  samples: SlocSample[];
  updatedAt: number;
}

export interface StatsSnapshot {
  disks: DiskMachine[];
  sloc: SlocReport | null;
  config: StatsConfig;
  /** Discovered SSH host aliases from `~/.ssh/config` (plus any configured custom hosts). */
  availableHosts: string[];
  polling: boolean;
}

export type DiskSeverity = "ok" | "warn" | "critical" | "offline";

export const DEFAULT_STATS_CONFIG: StatsConfig = {
  defaultWarn: { unit: "pct", value: 85 },
  overrides: {},
  targets: [],
};

export const MAX_DISK_SAMPLES = 48;

const SAFE_HOST_RE = /^[A-Za-z0-9._@:-]{1,64}$/;
const SAFE_MOUNT_RE = /^\/[A-Za-z0-9._/@:+-]{0,200}$/;

export function normalizeMount(mount: string): string {
  const trimmed = mount.trim();
  if (!trimmed || trimmed === "/") return "/";
  const collapsed = trimmed.replace(/\/+$/, "");
  return collapsed.startsWith("/") ? collapsed : `/${collapsed}`;
}

export function isValidHost(host: string): boolean {
  return SAFE_HOST_RE.test(host.trim());
}

export function isValidMount(mount: string): boolean {
  return SAFE_MOUNT_RE.test(normalizeMount(mount));
}

export function diskTargetId(host: string, mount: string): string {
  const m = normalizeMount(mount);
  return m === "/" ? host : `${host}:${m}`;
}

export function diskTargetLabel(host: string, mount: string, custom?: string): string {
  if (custom?.trim()) return custom.trim();
  const m = normalizeMount(mount);
  if (m === "/") return host;
  const seg = m.split("/").filter(Boolean).pop();
  return seg ?? host;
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

/** Evaluate whether a disk breaches its configured warning point (or critical >=95% / <5 GB). */
export function evaluateDiskSeverity(machine: DiskMachine, config: StatsConfig): DiskSeverity {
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

function sanitizeTargets(raw: unknown): DiskTargetConfig[] {
  if (!Array.isArray(raw)) return DEFAULT_STATS_CONFIG.targets.map((t) => ({ ...t }));
  const out: DiskTargetConfig[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const clean = sanitizeTarget(item);
    if (!clean) continue;
    const id = diskTargetId(clean.host, clean.mount);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(clean);
  }
  return out;
}

export function sanitizeStatsConfig(raw: unknown): StatsConfig {
  if (!raw || typeof raw !== "object") {
    return {
      defaultWarn: { ...DEFAULT_STATS_CONFIG.defaultWarn },
      overrides: {},
      targets: DEFAULT_STATS_CONFIG.targets.map((t) => ({ ...t })),
    };
  }
  const obj = raw as { defaultWarn?: unknown; overrides?: unknown; targets?: unknown };
  const defaultWarn = sanitizeWarnRule(obj.defaultWarn, DEFAULT_STATS_CONFIG.defaultWarn);
  const overrides: Record<string, WarnRule> = {};
  if (obj.overrides && typeof obj.overrides === "object") {
    for (const [key, val] of Object.entries(obj.overrides as Record<string, unknown>)) {
      if (!key || key.length > 160) continue;
      overrides[key] = sanitizeWarnRule(val, defaultWarn);
    }
  }
  return {
    defaultWarn,
    overrides,
    targets: sanitizeTargets(obj.targets),
  };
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
export function sortDiskMachines(machines: readonly DiskMachine[], config: StatsConfig): DiskMachine[] {
  const severityRank: Record<DiskSeverity, number> = { critical: 0, warn: 1, offline: 2, ok: 3 };
  return [...machines].sort((a, b) => {
    if (a.local !== b.local) return a.local ? -1 : 1;
    if ((a.id === "neutron") !== (b.id === "neutron")) return a.id === "neutron" ? -1 : 1;
    const sa = severityRank[evaluateDiskSeverity(a, config)];
    const sb = severityRank[evaluateDiskSeverity(b, config)];
    if (sa !== sb) return sa - sb;
    return b.usedPct - a.usedPct || a.label.localeCompare(b.label);
  });
}
