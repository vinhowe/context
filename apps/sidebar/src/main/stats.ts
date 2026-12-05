// Main-process micro-dashboard stats collector: polls local disk space via native `fs.statfs`,
// polls ONLY explicitly configured SSH disk & repo SLOC targets (reads `~/.ssh/config` locally as
// an opt-in catalog without connecting to unconfigured hosts), downsamples disk history into
// 30-minute buckets, and persists commit-gated SLOC history in `userData`.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  DEFAULT_STATS_CONFIG,
  DISK_BUCKET_MS,
  diskTargetId,
  diskTargetLabel,
  MAX_DISK_BUCKETS,
  normalizeMount,
  recordBucketedSample,
  repoTargetId,
  sanitizeStatsConfig,
  sortDiskMachines,
  type DiskMachine,
  type DiskSample,
  type DiskTargetConfig,
  type SlocReport,
  type StatsConfig,
  type StatsSnapshot,
} from "$shared/stats";
import { parseMultiMountProbe, parseSshConfigText, type ParsedDf } from "$shared/stats-parse";
import { writeAtomic } from "./files.js";
import { deviceName } from "./server.js";
import { collectRepoSloc } from "./sloc.js";

const execFileAsync = promisify(execFile);

const DISK_POLL_MS = 60_000;
const SLOC_POLL_MS = 2 * 60_000;
const STARTUP_DELAY_MS = 600;
const SSH_TIMEOUT_MS = 5_000;
const MAX_SSH_CONCURRENCY = 4;
const BYTES_PER_GIB = 1024 * 1024 * 1024;

interface HistoryFile {
  disks: Record<string, DiskSample[]>;
  slocs?: Record<string, SlocReport>;
}

export interface StatsServiceOptions {
  readonly userData: string;
  readonly appPath: string;
  readonly enabled: boolean;
  readonly onSnapshot: (snapshot: StatsSnapshot) => void;
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function expandHome(p: string): string {
  return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

function expandIncludePattern(pattern: string, baseDir: string): string[] {
  const target = pattern.startsWith("~") || pattern.startsWith("/") ? expandHome(pattern) : resolve(baseDir, pattern);
  if (!target.includes("*")) return existsSync(target) ? [target] : [];
  const dir = dirname(target);
  const glob = target.slice(dir.length + 1);
  const regex = new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
  try {
    return readdirSync(dir)
      .filter((name) => regex.test(name))
      .map((name) => join(dir, name));
  } catch {
    return [];
  }
}

/** Read concrete SSH aliases locally from `~/.ssh/config` (zero network traffic; UI opt-in list only). */
function readConfiguredSshAliases(sshConfigPath = join(homedir(), ".ssh", "config")): string[] {
  const aliases: string[] = [];
  const seen = new Set<string>();
  const visitedFiles = new Set<string>();
  const visit = (file: string): void => {
    const abs = resolve(file);
    if (visitedFiles.has(abs) || !existsSync(abs)) return;
    visitedFiles.add(abs);
    let text = "";
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      return;
    }
    const parsed = parseSshConfigText(text);
    for (const host of parsed.hosts) {
      if (!seen.has(host)) {
        seen.add(host);
        aliases.push(host);
      }
    }
    const base = dirname(abs);
    for (const inc of parsed.includes) {
      for (const child of expandIncludePattern(inc, base)) visit(child);
    }
  };
  visit(sshConfigPath);
  return aliases;
}

async function probeLocalMount(mount: string): Promise<ParsedDf | null> {
  try {
    const st = await statfs(mount);
    const totalBytes = st.blocks * st.bsize;
    const availBytes = st.bavail * st.bsize;
    if (!Number.isFinite(totalBytes) || totalBytes <= 0 || availBytes < 0) return null;
    const totalGb = Number((totalBytes / BYTES_PER_GIB).toFixed(2));
    const availGb = Number((availBytes / BYTES_PER_GIB).toFixed(2));
    const usedPct = Number(Math.min(100, Math.max(0, ((totalBytes - availBytes) / totalBytes) * 100)).toFixed(1));
    return { totalGb, availGb, usedPct };
  } catch {
    return null;
  }
}

function buildRemoteDfCommand(mounts: readonly string[]): string {
  const parts = ["hostname -s 2>/dev/null || hostname"];
  for (const mount of mounts) {
    const safe = normalizeMount(mount);
    parts.push(`printf '===MOUNT:%s\\n' '${safe}'`, `df -kP '${safe}' 2>/dev/null || true`);
  }
  return parts.join("; ");
}

async function probeSshMounts(
  alias: string,
  mounts: readonly string[],
): Promise<{ alias: string; hostname: string; mounts: Record<string, ParsedDf> } | null> {
  try {
    const { stdout } = await execFileAsync(
      "ssh",
      [
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=3",
        "-o",
        "RequestTTY=no",
        "-o",
        "RemoteCommand=none",
        "-T",
        "-n",
        alias,
        buildRemoteDfCommand(mounts),
      ],
      { timeout: SSH_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: 512 * 1024 },
    );
    const parsed = parseMultiMountProbe(stdout);
    if (!parsed) return null;
    return { alias, hostname: parsed.hostname, mounts: parsed.mounts };
  } catch {
    return null;
  }
}

async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      const item = items[idx];
      if (item !== undefined) results[idx] = await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function buildAllowlistPlan(
  targets: readonly DiskTargetConfig[],
): { host: string; mounts: string[]; labels: Map<string, string> }[] {
  const byHost = new Map<string, { mounts: Set<string>; labels: Map<string, string> }>();
  for (const target of targets) {
    if (target.host === "local") continue;
    let entry = byHost.get(target.host);
    if (!entry) {
      entry = { mounts: new Set<string>(), labels: new Map<string, string>() };
      byHost.set(target.host, entry);
    }
    entry.mounts.add(target.mount);
    if (target.label) entry.labels.set(target.mount, target.label);
  }
  return [...byHost.entries()].map(([host, v]) => ({ host, mounts: [...v.mounts], labels: v.labels }));
}

export class StatsService {
  private readonly configFile: string;
  private readonly historyFile: string;
  private config: StatsConfig;
  private history: HistoryFile;
  private disks: DiskMachine[] = [];
  private slocs: SlocReport[] = [];
  private availableHosts: string[] = [];
  private polling = false;
  private diskTimer: NodeJS.Timeout | null = null;
  private slocTimer: NodeJS.Timeout | null = null;
  private startTimer: NodeJS.Timeout | null = null;
  private inflightDisk: Promise<void> | null = null;
  private inflightSloc: Promise<void> | null = null;
  private diskReschedule = false;
  private slocReschedule = false;

  constructor(private readonly opts: StatsServiceOptions) {
    this.configFile = join(opts.userData, "stats-config.json");
    this.historyFile = join(opts.userData, "stats-history.json");
    this.config = sanitizeStatsConfig(readJson<unknown>(this.configFile) ?? DEFAULT_STATS_CONFIG);
    const saved = readJson<HistoryFile>(this.historyFile);
    this.history = {
      disks: saved && typeof saved.disks === "object" ? saved.disks : {},
      slocs: saved && typeof saved.slocs === "object" ? saved.slocs : {},
    };
    this.slocs = this.config.repos
      .map((r) => this.history.slocs?.[repoTargetId(r.host, r.path)])
      .filter((x): x is SlocReport => Boolean(x));
    this.availableHosts = this.collectAvailableHosts();
  }

  start(): void {
    if (!this.opts.enabled) return;
    this.startTimer = setTimeout(() => {
      void this.refreshAll();
    }, STARTUP_DELAY_MS);
    this.startTimer.unref();
    this.diskTimer = setInterval(() => {
      void this.refreshDisks();
    }, DISK_POLL_MS);
    this.diskTimer.unref();
    this.slocTimer = setInterval(() => {
      void this.refreshSloc();
    }, SLOC_POLL_MS);
    this.slocTimer.unref();
  }

  stop(): void {
    if (this.startTimer) clearTimeout(this.startTimer);
    if (this.diskTimer) clearInterval(this.diskTimer);
    if (this.slocTimer) clearInterval(this.slocTimer);
  }

  snapshot(): StatsSnapshot {
    return {
      disks: sortDiskMachines(this.disks, this.config),
      slocs: this.slocs,
      config: this.config,
      availableHosts: this.availableHosts,
      polling: this.polling,
    };
  }

  setConfig(raw: unknown): StatsSnapshot {
    const prevTargets = JSON.stringify(this.config.targets);
    const prevRepos = JSON.stringify(this.config.repos);
    this.config = sanitizeStatsConfig(raw);
    this.availableHosts = this.collectAvailableHosts();
    try {
      writeAtomic(this.configFile, JSON.stringify(this.config, null, 2));
    } catch (e) {
      console.warn("[stats] failed to save config:", e);
    }
    const snap = this.snapshot();
    this.opts.onSnapshot(snap);
    if (this.opts.enabled && JSON.stringify(this.config.targets) !== prevTargets) {
      if (this.inflightDisk) this.diskReschedule = true;
      else void this.refreshDisks();
    }
    if (this.opts.enabled && JSON.stringify(this.config.repos) !== prevRepos) {
      if (this.inflightSloc) this.slocReschedule = true;
      else void this.refreshSloc();
    }
    return snap;
  }

  async refreshAll(): Promise<StatsSnapshot> {
    if (!this.opts.enabled) return this.snapshot();
    await Promise.all([this.refreshDisks(), this.refreshSloc()]);
    return this.snapshot();
  }

  private collectAvailableHosts(): string[] {
    const known = new Set<string>();
    for (const t of this.config.targets) {
      if (t.host !== "local") known.add(t.host);
    }
    for (const r of this.config.repos) {
      if (r.host !== "local") known.add(r.host);
    }
    for (const alias of readConfiguredSshAliases()) known.add(alias);
    return [...known];
  }

  private emit(): void {
    this.opts.onSnapshot(this.snapshot());
  }

  private saveHistory(): void {
    try {
      writeAtomic(this.historyFile, JSON.stringify(this.history));
    } catch (e) {
      console.warn("[stats] failed to save history:", e);
    }
  }

  private recordDisk(id: string, sample: DiskSample): DiskSample[] {
    const next = recordBucketedSample(this.history.disks[id] ?? [], sample, DISK_BUCKET_MS, MAX_DISK_BUCKETS);
    this.history.disks[id] = next;
    return next;
  }

  private async collectLocalMachines(now: number, localName: string, localHostKey: string): Promise<DiskMachine[]> {
    const localTargets: DiskTargetConfig[] = [
      { host: "local", mount: "/", label: localName },
      ...this.config.targets.filter((t) => t.host === "local" && t.mount !== "/"),
    ];
    const out: DiskMachine[] = [];
    for (const target of localTargets) {
      const df = await probeLocalMount(target.mount);
      if (!df) continue;
      const id = diskTargetId("local", target.mount);
      const samples = this.recordDisk(id, { at: now, ...df });
      out.push({
        id,
        host: "local",
        mount: target.mount,
        label: diskTargetLabel(localName, target.mount, target.label),
        local: true,
        hostname: localHostKey,
        status: "ok",
        ...df,
        samples,
        updatedAt: now,
      });
    }
    return out;
  }

  private buildRemoteMachine(opts: {
    alias: string;
    mount: string;
    label?: string;
    hostname: string;
    df: ParsedDf;
    now: number;
  }): DiskMachine {
    const id = diskTargetId(opts.alias, opts.mount);
    const samples = this.recordDisk(id, { at: opts.now, ...opts.df });
    return {
      id,
      host: opts.alias,
      mount: opts.mount,
      label: diskTargetLabel(opts.alias, opts.mount, opts.label),
      local: false,
      hostname: opts.hostname,
      status: "ok",
      ...opts.df,
      samples,
      updatedAt: opts.now,
    };
  }

  private buildOfflineTarget(alias: string, mount: string, label: string | undefined, now: number): DiskMachine {
    const id = diskTargetId(alias, mount);
    const prevSamples = this.history.disks[id] ?? [];
    const last = prevSamples[prevSamples.length - 1];
    return {
      id,
      host: alias,
      mount,
      label: diskTargetLabel(alias, mount, label),
      local: false,
      hostname: alias.toLowerCase(),
      status: "offline",
      error: "SSH unreachable",
      usedPct: last?.usedPct ?? 0,
      availGb: last?.availGb ?? 0,
      totalGb: last?.totalGb ?? 0,
      samples: prevSamples,
      updatedAt: now,
    };
  }

  private async collectRemoteMachines(now: number, localHostKey: string): Promise<DiskMachine[]> {
    this.availableHosts = this.collectAvailableHosts();
    const plan = buildAllowlistPlan(this.config.targets);
    if (plan.length === 0) return [];
    const probed = await mapPool(plan, MAX_SSH_CONCURRENCY, (p) => probeSshMounts(p.host, p.mounts));
    const out: DiskMachine[] = [];
    for (const [i, entry] of plan.entries()) {
      const res = probed[i];
      if (!res) {
        for (const mount of entry.mounts) {
          out.push(this.buildOfflineTarget(entry.host, mount, entry.labels.get(mount), now));
        }
        continue;
      }
      const hostKey = res.hostname || res.alias.toLowerCase();
      if (hostKey === localHostKey) continue;
      for (const mount of entry.mounts) {
        const df = res.mounts[mount];
        const label = entry.labels.get(mount);
        out.push(
          df
            ? this.buildRemoteMachine({ alias: res.alias, mount, label, hostname: hostKey, df, now })
            : this.buildOfflineTarget(entry.host, mount, label, now),
        );
      }
    }
    return out;
  }

  private async runDiskRefresh(): Promise<void> {
    this.polling = true;
    this.emit();
    try {
      const now = Date.now();
      const localName = deviceName();
      const localHostKey = localName.toLowerCase();
      const locals = await this.collectLocalMachines(now, localName, localHostKey);
      if (locals.length && this.disks.length === 0) {
        this.disks = locals;
        this.emit();
      }
      const remotes = await this.collectRemoteMachines(now, localHostKey);
      this.disks = [...locals, ...remotes];
      this.saveHistory();
    } finally {
      this.polling = false;
      this.emit();
    }
  }

  private refreshDisks(): Promise<void> {
    if (this.inflightDisk) return this.inflightDisk;
    const p = this.runDiskRefresh().finally(() => {
      this.inflightDisk = null;
      if (this.diskReschedule) {
        this.diskReschedule = false;
        void this.refreshDisks();
      }
    });
    this.inflightDisk = p;
    return p;
  }

  private async runSlocRefresh(): Promise<void> {
    const repos = this.config.repos;
    if (repos.length === 0) {
      this.slocs = [];
      this.emit();
      return;
    }
    const slocMap = (this.history.slocs ??= {});
    const reports = await mapPool(repos, MAX_SSH_CONCURRENCY, (repo) =>
      collectRepoSloc(repo, slocMap[repoTargetId(repo.host, repo.path)]),
    );
    for (const rep of reports) slocMap[rep.id] = rep;
    this.slocs = reports;
    this.saveHistory();
    this.emit();
  }

  private refreshSloc(): Promise<void> {
    if (this.inflightSloc) return this.inflightSloc;
    const p = this.runSlocRefresh().finally(() => {
      this.inflightSloc = null;
      if (this.slocReschedule) {
        this.slocReschedule = false;
        void this.refreshSloc();
      }
    });
    this.inflightSloc = p;
    return p;
  }
}
