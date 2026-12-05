import { describe, expect, it } from "vitest";
import {
  buildSparkline,
  DEFAULT_STATS_CONFIG,
  diskTargetId,
  diskTargetLabel,
  evaluateDiskSeverity,
  formatGb,
  formatSloc,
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
  parseMultiMountProbe,
  parseRemoteDiskProbe,
  parseSshConfigText,
  reconstructSlocHistory,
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

  it("parses Linux df -kP output and remote hostname probe", () => {
    const out = [
      "neutron",
      "Filesystem     1024-blocks      Used Available Capacity Mounted on",
      "/dev/nvme0n1p2   960558692 836230012  80648204      92% /",
    ].join("\n");
    const parsed = parseRemoteDiskProbe(out);
    expect(parsed?.hostname).toBe("neutron");
    expect(parsed?.df.usedPct).toBeCloseTo(91.6, 1);
    expect(parsed?.df.availGb).toBeCloseTo(76.91, 1);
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

describe("warning rules and sparkline math", () => {
  it("evaluates pct and gb warning points including per-machine overrides", () => {
    const cfg: StatsConfig = {
      defaultWarn: { unit: "pct", value: 85 },
      overrides: {
        neutron: { unit: "gb", value: 100 },
      },
      targets: [],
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

  it("builds valid SVG sparkline paths even with a single sample", () => {
    const geom = buildSparkline([88], { width: 52, height: 14, min: 0, max: 100, threshold: 85 });
    expect(geom.linePath).toMatch(/^M0 [\d.]+ L52 [\d.]+$/);
    expect(geom.thresholdY).not.toBeNull();
  });

  it("sanitizes invalid config values and targets safely with empty default targets", () => {
    const clean = sanitizeStatsConfig({
      defaultWarn: { unit: "gb", value: -5 },
      overrides: { neutron: { unit: "pct", value: 150 } },
      targets: [
        { host: "dw-2-2", mount: "/mnt/pccfs2/" },
        { host: "bad;rm -rf /", mount: "/mnt/x" },
      ],
    });
    expect(clean.defaultWarn).toEqual({ unit: "gb", value: 1 });
    expect(clean.overrides.neutron).toEqual({ unit: "pct", value: 99 });
    expect(clean.targets).toEqual([{ host: "dw-2-2", mount: "/mnt/pccfs2" }]);
    expect(DEFAULT_STATS_CONFIG.targets).toEqual([]);
    expect(diskTargetId("dw-2-2", "/mnt/pccfs2")).toBe("dw-2-2:/mnt/pccfs2");
    expect(diskTargetLabel("dw-2-2", "/mnt/pccfs2")).toBe("pccfs2");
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
  });
});

describe("SLOC classification and history", () => {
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

  it("reconstructs SLOC history from git numstat log", () => {
    const log = [
      "@@@1700000200",
      "50\t10\tapps/sidebar/src/a.ts",
      "100\t0\tvendor/skip.ts",
      "@@@1700000100",
      "20\t30\tcrates/core/src/b.rs",
    ].join("\n");
    const hist = reconstructSlocHistory(1000, 1700000300_000, log);
    expect(hist.map((p) => p.total)).toEqual([970, 960, 1000]);
  });
});
