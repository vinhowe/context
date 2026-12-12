// Main-process micro-dashboard stats collector: polls local disk space via native `fs.statfs`,
// polls ONLY explicitly configured SSH disk, memory+swap, and repo SLOC targets (reads `~/.ssh/config`
// locally as an opt-in catalog without connecting to unconfigured hosts), downsamples disk/memory
// history into 30-minute buckets, and persists commit-gated SLOC history in `userData`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_STATS_CONFIG,
  DISK_BUCKET_MS,
  diskTargetId,
  diskTargetLabel,
  MAX_DISK_BUCKETS,
  memoryTargetId,
  memoryTargetLabel,
  recordBucketedSample,
  repoTargetId,
  sanitizeStatsConfig,
  sortDiskMachines,
  type AppMemorySample,
  type AppMemoryStats,
  type DiskMachine,
  type DiskSample,
  type DiskTargetConfig,
  type MemoryMachine,
  type MemorySample,
  type SlocReport,
  type StatsConfig,
  type StatsSnapshot,
  type UsageLimitPlan,
} from "$shared/stats";
import type { ParsedDf, ParsedMemory } from "$shared/stats-parse";
import { writeAtomic } from "./files.js";
import {
  buildAllowlistPlan,
  mapPool,
  probeLocalMemory,
  probeLocalMount,
  probeSshHost,
  readConfiguredSshAliases,
  type HostPlanEntry,
} from "./probe.js";
import { deviceName } from "./server.js";
import { collectRepoSloc } from "./sloc.js";

const DISK_POLL_MS = 60_000;
const SLOC_POLL_MS = 2 * 60_000;
const STARTUP_DELAY_MS = 600;
const MAX_SSH_CONCURRENCY = 4;

interface HistoryFile {
  disks: Record<string, DiskSample[]>;
  memories?: Record<string, MemorySample[]>;
  slocs?: Record<string, SlocReport>;
  appMemory?: AppMemorySample[];
}

export interface StatsServiceOptions {
  readonly userData: string;
  readonly appPath: string;
  readonly enabled: boolean;
  readonly sampleAppMemory?: () => Omit<AppMemoryStats, "samples" | "updatedAt">;
  readonly onRefreshUsageLimits?: () => void;
  readonly onSnapshot: (snapshot: StatsSnapshot) => void;
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

export class StatsService {
  private readonly configFile: string;
  private readonly historyFile: string;
  private config: StatsConfig;
  private history: HistoryFile;
  private disks: DiskMachine[] = [];
  private memories: MemoryMachine[] = [];
  private slocs: SlocReport[] = [];
  private appMemory: AppMemoryStats | undefined;
  private usageLimits: UsageLimitPlan[] = [];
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
      memories: saved && typeof saved.memories === "object" ? saved.memories : {},
      slocs: saved && typeof saved.slocs === "object" ? saved.slocs : {},
      appMemory: saved && Array.isArray(saved.appMemory) ? saved.appMemory : [],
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
      memories: sortDiskMachines(this.memories, this.config),
      slocs: this.slocs,
      ...(this.appMemory ? { appMemory: this.appMemory } : {}),
      ...(this.usageLimits.length > 0 ? { usageLimits: this.usageLimits } : {}),
      config: this.config,
      availableHosts: this.availableHosts,
      polling: this.polling,
    };
  }

  setConfig(raw: unknown): StatsSnapshot {
    const prevHostsKey = JSON.stringify([this.config.targets, this.config.memoryHosts]);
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
    if (this.opts.enabled && JSON.stringify([this.config.targets, this.config.memoryHosts]) !== prevHostsKey) {
      if (this.inflightDisk) this.diskReschedule = true;
      else void this.refreshDisks();
    }
    if (this.opts.enabled && JSON.stringify(this.config.repos) !== prevRepos) {
      if (this.inflightSloc) this.slocReschedule = true;
      else void this.refreshSloc();
    }
    return snap;
  }

  setUsageLimits(plans: UsageLimitPlan[]): void {
    if (!Array.isArray(plans)) return;
    this.usageLimits = plans;
    this.emit();
  }

  async refreshAll(): Promise<StatsSnapshot> {
    if (!this.opts.enabled) return this.snapshot();
    this.opts.onRefreshUsageLimits?.();
    await Promise.all([this.refreshDisks(), this.refreshSloc()]);
    return this.snapshot();
  }

  private collectAvailableHosts(): string[] {
    const known = new Set<string>();
    for (const t of this.config.targets) {
      if (t.host !== "local") known.add(t.host);
    }
    for (const host of this.config.memoryHosts) {
      if (host !== "local") known.add(host);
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

  private recordMemory(id: string, sample: MemorySample): MemorySample[] {
    const memMap = (this.history.memories ??= {});
    const next = recordBucketedSample(memMap[id] ?? [], sample, DISK_BUCKET_MS, MAX_DISK_BUCKETS);
    memMap[id] = next;
    return next;
  }

  private buildMemoryMachine(opts: {
    host: string;
    label: string;
    local: boolean;
    hostname: string;
    mem: ParsedMemory;
    now: number;
  }): MemoryMachine {
    const id = memoryTargetId(opts.host);
    const { usedPct, availGb, totalGb, ramAvailGb, swapFreeGb } = opts.mem;
    const samples = this.recordMemory(id, { at: opts.now, usedPct, availGb, totalGb, ramAvailGb, swapFreeGb });
    return {
      id,
      host: opts.host,
      label: opts.label,
      local: opts.local,
      hostname: opts.hostname,
      status: "ok",
      ...opts.mem,
      samples,
      updatedAt: opts.now,
    };
  }

  private buildOfflineMemory(host: string, local: boolean, label: string, now: number): MemoryMachine {
    const id = memoryTargetId(host);
    const prevSamples = this.history.memories?.[id] ?? [];
    const last = prevSamples[prevSamples.length - 1] ?? {
      ramAvailGb: 0,
      swapFreeGb: 0,
      usedPct: 0,
      availGb: 0,
      totalGb: 0,
    };
    return {
      id,
      host,
      label,
      local,
      hostname: host.toLowerCase(),
      status: "offline",
      error: local ? "Memory unavailable" : "SSH unreachable",
      ramTotalGb: 0,
      ramAvailGb: last.ramAvailGb,
      swapTotalGb: 0,
      swapFreeGb: last.swapFreeGb,
      usedPct: last.usedPct,
      availGb: last.availGb,
      totalGb: last.totalGb,
      samples: prevSamples,
      updatedAt: now,
    };
  }

  private async collectLocalMachines(
    now: number,
    localName: string,
    localHostKey: string,
  ): Promise<{ disks: DiskMachine[]; memories: MemoryMachine[] }> {
    const localTargets: DiskTargetConfig[] = [
      { host: "local", mount: "/", label: localName },
      ...this.config.targets.filter((t) => t.host === "local" && t.mount !== "/"),
    ];
    const disks: DiskMachine[] = [];
    for (const target of localTargets) {
      const df = await probeLocalMount(target.mount);
      if (!df) continue;
      const id = diskTargetId("local", target.mount);
      const samples = this.recordDisk(id, { at: now, ...df });
      disks.push({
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
    const memories: MemoryMachine[] = [];
    if (this.config.memoryHosts.includes("local")) {
      const label = memoryTargetLabel("local", localName);
      const mem = await probeLocalMemory();
      memories.push(
        mem
          ? this.buildMemoryMachine({ host: "local", label, local: true, hostname: localHostKey, mem, now })
          : this.buildOfflineMemory("local", true, label, now),
      );
    }
    return { disks, memories };
  }

  private buildRemoteDisk(opts: {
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

  private buildOfflineDisk(alias: string, mount: string, label: string | undefined, now: number): DiskMachine {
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

  private appendOfflineEntry(entry: HostPlanEntry, now: number, disks: DiskMachine[], memories: MemoryMachine[]): void {
    for (const mount of entry.mounts) {
      disks.push(this.buildOfflineDisk(entry.host, mount, entry.labels.get(mount), now));
    }
    if (entry.includeMemory) {
      memories.push(this.buildOfflineMemory(entry.host, false, memoryTargetLabel(entry.host), now));
    }
  }

  private async collectRemoteMachines(
    now: number,
    localHostKey: string,
  ): Promise<{ disks: DiskMachine[]; memories: MemoryMachine[] }> {
    this.availableHosts = this.collectAvailableHosts();
    const plan = buildAllowlistPlan(this.config.targets, this.config.memoryHosts);
    if (plan.length === 0) return { disks: [], memories: [] };
    const probed = await mapPool(plan, MAX_SSH_CONCURRENCY, (p) => probeSshHost(p.host, p.mounts, p.includeMemory));
    const disks: DiskMachine[] = [];
    const memories: MemoryMachine[] = [];
    for (const [i, entry] of plan.entries()) {
      const res = probed[i];
      if (!res) {
        this.appendOfflineEntry(entry, now, disks, memories);
        continue;
      }
      const hostKey = res.hostname || res.alias.toLowerCase();
      if (hostKey === localHostKey) continue;
      for (const mount of entry.mounts) {
        const df = res.mounts[mount];
        const label = entry.labels.get(mount);
        disks.push(
          df
            ? this.buildRemoteDisk({ alias: res.alias, mount, label, hostname: hostKey, df, now })
            : this.buildOfflineDisk(entry.host, mount, label, now),
        );
      }
      if (entry.includeMemory) {
        const label = memoryTargetLabel(res.alias);
        memories.push(
          res.memory
            ? this.buildMemoryMachine({ host: res.alias, label, local: false, hostname: hostKey, mem: res.memory, now })
            : this.buildOfflineMemory(entry.host, false, label, now),
        );
      }
    }
    return { disks, memories };
  }

  private collectAppMemory(now: number): void {
    const sampler = this.opts.sampleAppMemory;
    if (!sampler) return;
    try {
      const summary = sampler();
      const samples = recordBucketedSample(
        this.history.appMemory ?? [],
        { at: now, totalGb: summary.totalGb, processCount: summary.processCount },
        DISK_BUCKET_MS,
        MAX_DISK_BUCKETS,
      );
      this.history.appMemory = samples;
      this.appMemory = {
        totalGb: summary.totalGb,
        processCount: summary.processCount,
        leakSuspectCount: summary.leakSuspectCount,
        footprintSource: summary.footprintSource,
        topConsumers: summary.topConsumers.map((c) => ({ label: c.label, footprintMb: c.footprintMb })),
        samples,
        updatedAt: now,
      };
    } catch {
      // Best effort: never block disk/host polling.
    }
  }

  private async runDiskRefresh(): Promise<void> {
    this.polling = true;
    this.emit();
    try {
      const now = Date.now();
      this.collectAppMemory(now);
      const localName = deviceName();
      const localHostKey = localName.toLowerCase();
      const locals = await this.collectLocalMachines(now, localName, localHostKey);
      if (locals.disks.length && this.disks.length === 0) {
        this.disks = locals.disks;
        this.memories = locals.memories;
        this.emit();
      }
      const remotes = await this.collectRemoteMachines(now, localHostKey);
      this.disks = [...locals.disks, ...remotes.disks];
      this.memories = [...locals.memories, ...remotes.memories];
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
