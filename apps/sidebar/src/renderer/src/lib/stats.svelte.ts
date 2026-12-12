// Reactive renderer state for the bottom micro stats dashboard (disk space + repo SLOC).
import {
  DEFAULT_STATS_CONFIG,
  diskTargetId,
  normalizeMount,
  normalizeRepoPath,
  repoTargetId,
  type AppMemoryStats,
  type DiskMachine,
  type DiskTargetConfig,
  type MemoryMachine,
  type RepoTargetConfig,
  type SlocReport,
  type StatsConfig,
  type StatsSnapshot,
  type UsageLimitPlan,
  type WarnRule,
} from "$shared/stats";

const EXPANDED_KEY = "sidebar.stats.expanded";

function readExpanded(): boolean {
  try {
    return localStorage.getItem(EXPANDED_KEY) === "1";
  } catch {
    return false;
  }
}

class StatsStore {
  disks = $state<DiskMachine[]>([]);
  memories = $state<MemoryMachine[]>([]);
  availableHosts = $state<string[]>([]);
  slocs = $state<SlocReport[]>([]);
  appMemory = $state<AppMemoryStats | undefined>(undefined);
  usageLimits = $state<UsageLimitPlan[]>([]);
  config = $state<StatsConfig>({
    defaultWarn: { ...DEFAULT_STATS_CONFIG.defaultWarn },
    overrides: {},
    targets: [],
    repos: [],
    memoryHosts: [],
  });
  polling = $state(false);
  /** false: ultra-compact 5-col value+sparkline grid (names in tooltip); true: expanded 3-col labeled grid. */
  expanded = $state(readExpanded());
  /** null: closed; "default" or target id: warn editor; "hosts": disk targets; "repos": SLOC repos. */
  editingTarget = $state<string | null>(null);
  private started = false;

  toggleExpanded(): void {
    this.expanded = !this.expanded;
    try {
      localStorage.setItem(EXPANDED_KEY, this.expanded ? "1" : "0");
    } catch {
      // Ignore storage errors in restricted environments.
    }
  }

  apply(snap: StatsSnapshot): void {
    this.disks = snap.disks;
    this.memories = snap.memories;
    this.availableHosts = snap.availableHosts;
    this.slocs = snap.slocs;
    this.appMemory = snap.appMemory;
    this.usageLimits = snap.usageLimits ?? [];
    this.config = snap.config;
    this.polling = snap.polling;
  }

  connect(): void {
    if (this.started) return;
    this.started = true;
    window.sidebar.onStatsSnapshot((snap) => this.apply(snap));
    void window.sidebar.statsGet().then((snap) => this.apply(snap));
  }

  async refresh(): Promise<void> {
    this.polling = true;
    try {
      this.apply(await window.sidebar.statsRefresh());
    } finally {
      this.polling = false;
    }
  }

  private plainConfig(patch: Partial<StatsConfig>): StatsConfig {
    const srcDefault = patch.defaultWarn ?? this.config.defaultWarn;
    const srcOverrides = patch.overrides ?? this.config.overrides;
    const srcTargets = patch.targets ?? this.config.targets;
    const srcRepos = patch.repos ?? this.config.repos;
    const srcMemoryHosts = patch.memoryHosts ?? this.config.memoryHosts;
    const overrides: Record<string, WarnRule> = {};
    for (const [k, v] of Object.entries(srcOverrides)) {
      overrides[k] = { unit: v.unit, value: v.value };
    }
    const targets: DiskTargetConfig[] = srcTargets.map((t) =>
      t.label ? { host: t.host, mount: t.mount, label: t.label } : { host: t.host, mount: t.mount },
    );
    const repos: RepoTargetConfig[] = srcRepos.map((r) =>
      r.label ? { host: r.host, path: r.path, label: r.label } : { host: r.host, path: r.path },
    );
    const appWarnGb = "appWarnGb" in patch ? patch.appWarnGb : this.config.appWarnGb;
    return {
      defaultWarn: { unit: srcDefault.unit, value: srcDefault.value },
      overrides,
      targets,
      repos,
      memoryHosts: [...srcMemoryHosts],
      ...(appWarnGb !== undefined ? { appWarnGb } : {}),
    };
  }

  async setAppWarnGb(gb: number): Promise<void> {
    this.apply(await window.sidebar.statsSetConfig(this.plainConfig({ appWarnGb: gb })));
  }

  async setDefaultRule(rule: WarnRule): Promise<void> {
    this.apply(await window.sidebar.statsSetConfig(this.plainConfig({ defaultWarn: rule })));
  }

  async setMachineOverride(machineId: string, rule: WarnRule | null): Promise<void> {
    const entries = Object.entries(this.config.overrides).filter(([k]) => k !== machineId);
    if (rule !== null) entries.push([machineId, { unit: rule.unit, value: rule.value }]);
    const overrides = Object.fromEntries(entries) as Record<string, WarnRule>;
    this.apply(await window.sidebar.statsSetConfig(this.plainConfig({ overrides })));
  }

  /** Opt a host's RAM + swap tile in or out. */
  async toggleMemoryHost(host: string): Promise<void> {
    const cleanHost = host.trim();
    if (!cleanHost) return;
    const enabled = this.config.memoryHosts.includes(cleanHost);
    const memoryHosts = enabled
      ? this.config.memoryHosts.filter((h) => h !== cleanHost)
      : [...this.config.memoryHosts, cleanHost];
    this.apply(await window.sidebar.statsSetConfig(this.plainConfig({ memoryHosts })));
  }

  /** Opt a host in (adds `/` target) or opt it out (removes all targets for that host). */
  async toggleHost(host: string): Promise<void> {
    const hasHost = this.config.targets.some((t) => t.host === host);
    const targets = hasHost
      ? this.config.targets.filter((t) => t.host !== host)
      : [...this.config.targets, { host, mount: "/" }];
    this.apply(await window.sidebar.statsSetConfig(this.plainConfig({ targets })));
  }

  async addTarget(host: string, mount: string): Promise<void> {
    const cleanHost = host.trim();
    const cleanMount = normalizeMount(mount);
    if (!cleanHost) return;
    const id = diskTargetId(cleanHost, cleanMount);
    if (this.config.targets.some((t) => diskTargetId(t.host, t.mount) === id)) return;
    const targets = [...this.config.targets, { host: cleanHost, mount: cleanMount }];
    this.apply(await window.sidebar.statsSetConfig(this.plainConfig({ targets })));
  }

  async removeTarget(host: string, mount: string): Promise<void> {
    const id = diskTargetId(host, mount);
    const targets = this.config.targets.filter((t) => diskTargetId(t.host, t.mount) !== id);
    this.apply(await window.sidebar.statsSetConfig(this.plainConfig({ targets })));
  }

  async addRepo(host: string, repoPath: string): Promise<void> {
    const cleanHost = host.trim();
    const cleanPath = normalizeRepoPath(repoPath);
    if (!cleanHost || !cleanPath) return;
    const id = repoTargetId(cleanHost, cleanPath);
    if (this.config.repos.some((r) => repoTargetId(r.host, r.path) === id)) return;
    const repos = [...this.config.repos, { host: cleanHost, path: cleanPath }];
    this.apply(await window.sidebar.statsSetConfig(this.plainConfig({ repos })));
  }

  async removeRepo(host: string, repoPath: string): Promise<void> {
    const id = repoTargetId(host, repoPath);
    const repos = this.config.repos.filter((r) => repoTargetId(r.host, r.path) !== id);
    this.apply(await window.sidebar.statsSetConfig(this.plainConfig({ repos })));
  }
}

export const statsStore = new StatsStore();
