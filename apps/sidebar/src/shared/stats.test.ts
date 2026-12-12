import { describe, expect, it } from "vitest";
import {
  buildSparkline,
  DEFAULT_STATS_CONFIG,
  diskTargetId,
  diskTargetLabel,
  evaluateDiskSeverity,
  formatCountdownShort,
  formatGb,
  formatSloc,
  memoryTargetId,
  memoryTargetLabel,
  recordBucketedSample,
  recordCommitSlocSample,
  repoTargetId,
  repoTargetLabel,
  sanitizeStatsConfig,
  sortDiskMachines,
  warnRuleAsUsedPct,
  type DiskMachine,
  type StatsConfig,
} from "./stats";
import {
  classifySourceFile,
  countSourceLines,
  parseDfOutput,
  parseMemOutput,
  parseMultiMountProbe,
  parseSshConfigText,
} from "./stats-parse";

function makeMachine(overrides: Partial<DiskMachine>): DiskMachine {
  return {
    id: "host-a",
    host: "host-a",
    mount: "/",
    label: "host-a",
    local: false,
    status: "ok",
    usedPct: 50,
    availGb: 100,
    totalGb: 200,
    samples: [],
    updatedAt: 1000,
    ...overrides,
  };
}

describe("df and ssh parsers", () => {
  it("parses macOS APFS df output using total - available instead of system-volume capacity", () => {
    const out = [
      "Filesystem     1024-blocks      Used Available Capacity iused      ifree %iused  Mounted on",
      "/dev/disk3s1s1   971350180  12348104 128957752     9%  458731 1289577520    0%   /",
    ].join("\n");
    const parsed = parseDfOutput(out);
    expect(parsed).not.toBeNull();
    expect(parsed?.usedPct).toBeCloseTo(86.7, 1);
    expect(parsed?.availGb).toBeCloseTo(122.98, 1);
    expect(parsed?.totalGb).toBeCloseTo(926.35, 1);
  });

  it("parses multi-mount SSH probe output cleanly", () => {
    const out = [
      "dw-2-2",
      "===MOUNT:/",
      "Filesystem     1024-blocks      Used Available Capacity Mounted on",
      "/dev/nvme0n1p3   241438204 220123584   8977468      97% /",
      "===MOUNT:/mnt/pccfs2",
      "Filesystem                   1024-blocks         Used  Available Capacity Mounted on",
      "pccfs2.cs.byu.edu:/mnt/raid 164372622432 152508796768 3612275424      98% /mnt/pccfs2",
    ].join("\n");
    const parsed = parseMultiMountProbe(out);
    expect(parsed?.hostname).toBe("dw-2-2");
    expect(parsed?.mounts["/"]?.availGb).toBeCloseTo(8.56, 1);
    expect(parsed?.mounts["/mnt/pccfs2"]?.availGb).toBeCloseTo(3444.93, 1);
    expect(formatGb(parsed?.mounts["/mnt/pccfs2"]?.availGb ?? 0)).toBe("3.4TB");
  });

  it("parses Linux /proc/meminfo including swap", () => {
    const out = [
      "MemTotal:       16174364 kB",
      "MemFree:         5506364 kB",
      "MemAvailable:    7402820 kB",
      "SwapTotal:      16777208 kB",
      "SwapFree:        8572128 kB",
    ].join("\n");
    const parsed = parseMemOutput(out);
    expect(parsed).not.toBeNull();
    expect(parsed?.ramTotalGb).toBeCloseTo(15.43, 1);
    expect(parsed?.ramAvailGb).toBeCloseTo(7.06, 1);
    expect(parsed?.swapTotalGb).toBeCloseTo(16.0, 1);
    expect(parsed?.swapFreeGb).toBeCloseTo(8.18, 1);
    expect(parsed?.totalGb).toBeCloseTo(31.43, 1);
    expect(parsed?.availGb).toBeCloseTo(15.24, 1);
    expect(parsed?.usedPct).toBeCloseTo(51.5, 1);
  });

  it("parses macOS hw.memsize + vm.swapusage + vm_stat including swap", () => {
    const out = [
      "MEMSIZE:17179869184",
      "SWAP:total = 12288.00M  used = 10722.50M  free = 1565.50M  (encrypted)",
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free:                                     6042.",
      "Pages active:                                 193833.",
      "Pages inactive:                               184586.",
      "Pages wired down:                             371616.",
      "Pages purgeable:                                1914.",
      "Anonymous pages:                              241462.",
      "Pages occupied by compressor:                 229296.",
    ].join("\n");
    const parsed = parseMemOutput(out);
    expect(parsed).not.toBeNull();
    expect(parsed?.ramTotalGb).toBeCloseTo(16.0, 1);
    expect(parsed?.ramAvailGb).toBeCloseTo(3.18, 1);
    expect(parsed?.swapTotalGb).toBeCloseTo(12.0, 1);
    expect(parsed?.swapFreeGb).toBeCloseTo(1.53, 1);
    expect(parsed?.totalGb).toBeCloseTo(28.0, 1);
    expect(parsed?.availGb).toBeCloseTo(4.71, 1);
  });

  it("parses memory-only and combined mount+memory SSH probes", () => {
    const out = [
      "neutron",
      "===MEM",
      "MemTotal:       16777216 kB",
      "MemAvailable:    8388608 kB",
      "SwapTotal:       8388608 kB",
      "SwapFree:        4194304 kB",
    ].join("\n");
    const parsed = parseMultiMountProbe(out);
    expect(parsed?.hostname).toBe("neutron");
    expect(parsed?.mounts).toEqual({});
    expect(parsed?.memory?.totalGb).toBe(24);
    expect(parsed?.memory?.availGb).toBe(12);
    expect(parsed?.memory?.usedPct).toBe(50);
  });

  it("extracts concrete Host aliases and Include entries from ssh config", () => {
    const cfg = `
      Include ~/.ssh/extra.conf
      # Host commented-out
      Host neutron rneutron
        HostName neutron
      Host *.d *
        User remote
      Host dw-2-2
        HostName dw-2-2.cs.byu.edu
    `;
    expect(parseSshConfigText(cfg)).toEqual({
      hosts: ["neutron", "rneutron", "dw-2-2"],
      includes: ["~/.ssh/extra.conf"],
    });
  });
});

describe("warning rules, bucketed history, and sparkline math", () => {
  it("evaluates pct and gb warning points including per-machine overrides", () => {
    const cfg: StatsConfig = {
      defaultWarn: { unit: "pct", value: 85 },
      overrides: {
        neutron: { unit: "gb", value: 100 },
      },
      targets: [],
      repos: [],
      memoryHosts: [],
    };
    expect(evaluateDiskSeverity(makeMachine({ id: "ok", usedPct: 70 }), cfg)).toBe("ok");
    expect(evaluateDiskSeverity(makeMachine({ id: "hot", usedPct: 88 }), cfg)).toBe("warn");
    expect(evaluateDiskSeverity(makeMachine({ id: "crit", usedPct: 97 }), cfg)).toBe("critical");
    expect(evaluateDiskSeverity(makeMachine({ id: "neutron", usedPct: 80, availGb: 77 }), cfg)).toBe("warn");
    expect(evaluateDiskSeverity(makeMachine({ id: "neutron", usedPct: 95, availGb: 10 }), cfg)).toBe("critical");
  });

  it("maps GB-left rule to used-% sparkline threshold line", () => {
    expect(warnRuleAsUsedPct({ unit: "pct", value: 85 }, 500)).toBe(85);
    expect(warnRuleAsUsedPct({ unit: "gb", value: 100 }, 500)).toBe(80);
  });

  it("downsamples samples into fixed time buckets, updating the active bucket in place", () => {
    const bucket = 30 * 60_000;
    const s1 = recordBucketedSample([], { at: bucket * 10 + 1000, v: 1 }, bucket, 3);
    const s2 = recordBucketedSample(s1, { at: bucket * 10 + 60_000, v: 2 }, bucket, 3);
    const s3 = recordBucketedSample(s2, { at: bucket * 11 + 1000, v: 3 }, bucket, 3);
    const s4 = recordBucketedSample(s3, { at: bucket * 12 + 1000, v: 4 }, bucket, 3);
    const s5 = recordBucketedSample(s4, { at: bucket * 13 + 1000, v: 5 }, bucket, 3);
    expect(s2.map((x) => x.v)).toEqual([2]);
    expect(s5.map((x) => x.v)).toEqual([3, 4, 5]);
  });

  it("records SLOC samples only on new commits", () => {
    const s1 = recordCommitSlocSample([], { at: 1, sha: "aaa", total: 100 });
    const s2 = recordCommitSlocSample(s1, { at: 2, sha: "aaa", total: 100 });
    const s3 = recordCommitSlocSample(s2, { at: 3, sha: "bbb", total: 120 });
    expect(s2).toHaveLength(1);
    expect(s3.map((x) => x.total)).toEqual([100, 120]);
  });

  it("builds valid SVG sparkline paths even with a single sample", () => {
    const geom = buildSparkline([88], { width: 52, height: 14, min: 0, max: 100, threshold: 85 });
    expect(geom.linePath).toMatch(/^M0 [\d.]+ L52 [\d.]+$/);
    expect(geom.thresholdY).not.toBeNull();
  });

  it("sanitizes invalid config values, targets, and repos safely with empty defaults", () => {
    const clean = sanitizeStatsConfig({
      defaultWarn: { unit: "gb", value: -5 },
      overrides: { neutron: { unit: "pct", value: 150 } },
      targets: [
        { host: "dw-2-2", mount: "/mnt/pccfs2/" },
        { host: "bad;rm -rf /", mount: "/mnt/x" },
      ],
      repos: [
        { host: "neutron", path: "~/dev/note-agent/" },
        { host: "neutron", path: "relative/unsafe" },
      ],
      memoryHosts: ["local", "neutron", "neutron", "bad;host"],
    });
    expect(clean.defaultWarn).toEqual({ unit: "gb", value: 1 });
    expect(clean.overrides.neutron).toEqual({ unit: "pct", value: 99 });
    expect(clean.targets).toEqual([{ host: "dw-2-2", mount: "/mnt/pccfs2" }]);
    expect(clean.repos).toEqual([{ host: "neutron", path: "~/dev/note-agent" }]);
    expect(clean.memoryHosts).toEqual(["local", "neutron"]);
    expect(DEFAULT_STATS_CONFIG.targets).toEqual([]);
    expect(DEFAULT_STATS_CONFIG.repos).toEqual([]);
    expect(DEFAULT_STATS_CONFIG.memoryHosts).toEqual([]);
    expect(diskTargetId("dw-2-2", "/mnt/pccfs2")).toBe("dw-2-2:/mnt/pccfs2");
    expect(diskTargetLabel("dw-2-2", "/mnt/pccfs2")).toBe("pccfs2");
    expect(repoTargetId("neutron", "~/dev/note-agent")).toBe("neutron:~/dev/note-agent");
    expect(repoTargetLabel("~/dev/note-agent")).toBe("note-agent");
    expect(memoryTargetId("neutron")).toBe("mem:neutron");
    expect(memoryTargetLabel("local", "photon")).toBe("photon mem");
  });

  it("sorts local first, neutron second, then warnings before healthy", () => {
    const sorted = sortDiskMachines(
      [
        makeMachine({ id: "calm", usedPct: 40 }),
        makeMachine({ id: "dw-2-2", usedPct: 97 }),
        makeMachine({ id: "neutron", usedPct: 92 }),
        makeMachine({ id: "local", local: true, usedPct: 87 }),
      ],
      DEFAULT_STATS_CONFIG,
    );
    expect(sorted.map((m) => m.id)).toEqual(["local", "neutron", "dw-2-2", "calm"]);
  });

  it("formats MB, GB, TB, and SLOC compactly", () => {
    expect(formatGb(0.5)).toBe("512MB");
    expect(formatGb(8.64)).toBe("8.6GB");
    expect(formatGb(77)).toBe("77GB");
    expect(formatGb(1228.8)).toBe("1.2TB");
    expect(formatGb(2048)).toBe("2.0TB");
    expect(formatSloc(850)).toBe("850");
    expect(formatSloc(142_350)).toBe("142.3k");
    const now = Date.parse("2026-12-12T00:00:00.000Z");
    expect(formatCountdownShort("2026-12-11T23:59:00.000Z", now)).toBe("now");
    expect(formatCountdownShort("2026-12-12T00:00:30.000Z", now)).toBe("<1m");
    expect(formatCountdownShort("2026-12-12T00:42:00.000Z", now)).toBe("42m");
    expect(formatCountdownShort("2026-12-12T04:12:00.000Z", now)).toBe("4h 12m");
    expect(formatCountdownShort("2026-12-15T09:00:00.000Z", now)).toBe("3d 9h");
  });
});

describe("SLOC classification", () => {
  it("classifies source files and skips vendor/generated files", () => {
    expect(classifySourceFile("apps/sidebar/src/App.svelte")?.name).toBe("Svelte");
    expect(classifySourceFile("crates/canvas-core/src/lib.rs")?.name).toBe("Rust");
    expect(classifySourceFile("vendor/t3code/index.ts")).toBeNull();
    expect(classifySourceFile("apps/sidebar/src/foo.d.ts")).toBeNull();
  });

  it("counts non-blank non-comment lines", () => {
    const sample = `
      // top comment
      /* block
         comment */
      export const x = 1;
      export const y = 2;
    `;
    expect(countSourceLines(sample, { name: "TypeScript", lineComment: "//" })).toBe(2);
  });
});
