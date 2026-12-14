import { describe, expect, it } from "vitest";
import {
  analyzeProcessTrend,
  filterProcessRows,
  formatCompactCount,
  formatGrowthRate,
  formatMemKb,
  sortProcessRows,
  type ProcessRow,
  type ProcessSample,
} from "./task-manager.js";

function makeRow(overrides: Partial<ProcessRow> = {}): ProcessRow {
  return {
    key: "pid:100:1",
    pid: 100,
    kind: "tab",
    title: "GitHub",
    footprintKb: 100_000,
    workingSetKb: 90_000,
    peakKb: 110_000,
    cpuPct: 1.5,
    samples: [],
    growthMbPerHr: null,
    leakLevel: "none",
    ...overrides,
  };
}

describe("task-manager shared helpers", () => {
  it("formats memory, counts, and growth rates cleanly", () => {
    expect(formatMemKb(512)).toBe("512 KB");
    expect(formatMemKb(5 * 1024)).toBe("5.0 MB");
    expect(formatMemKb(412 * 1024)).toBe("412 MB");
    expect(formatMemKb(1.84 * 1024 * 1024)).toBe("1.84 GB");
    expect(formatCompactCount(420)).toBe("420");
    expect(formatCompactCount(2_340)).toBe("2.34k");
    expect(formatCompactCount(18_400)).toBe("18.4k");
    expect(formatGrowthRate(0.4)).toBe("steady");
    expect(formatGrowthRate(42.3)).toBe("+42 MB/h");
    expect(formatGrowthRate(-15)).toBe("-15 MB/h");
    expect(formatGrowthRate(1536)).toBe("+1.5 GB/h");
  });

  it("stays quiet when memory is flat or noisy", () => {
    const flat: ProcessSample[] = Array.from({ length: 12 }, (_, i) => ({
      at: i * 3_000,
      footprintKb: 200_000 + (i % 2 === 0 ? 500 : -500),
      domNodes: 1000,
      jsEventListeners: 80,
    }));
    const res = analyzeProcessTrend(flat);
    expect(res.leakLevel).toBe("none");
    expect(res.growthMbPerHr).not.toBeNull();
  });

  it("flags sustained listener leaks with high priority", () => {
    const samples: ProcessSample[] = Array.from({ length: 10 }, (_, i) => ({
      at: i * 3_000,
      footprintKb: 150_000 + i * 100,
      domNodes: 800,
      jsEventListeners: 100 + i * 10,
    }));
    const res = analyzeProcessTrend(samples);
    expect(res.leakLevel).toBe("likely");
    expect(res.leakReason).toBe("Listeners +90");
  });

  it("ignores single step jumps followed by flat plateaus", () => {
    const stepSamples: ProcessSample[] = Array.from({ length: 12 }, (_, i) => ({
      at: i * 3_000,
      footprintKb: i < 6 ? 180_000 : 240_000,
      domNodes: i < 6 ? 450 : 2_550,
      jsEventListeners: i < 6 ? 100 : 350,
    }));
    const res = analyzeProcessTrend(stepSamples);
    expect(res.leakLevel).toBe("none");
  });

  it("flags monotonic footprint leaks", () => {
    const samples: ProcessSample[] = Array.from({ length: 10 }, (_, i) => ({
      at: i * 3_000,
      footprintKb: 200_000 + i * 2_048, // +2 MB every 3s => +2400 MB/h
    }));
    const res = analyzeProcessTrend(samples);
    expect(res.leakLevel).toBe("likely");
    expect(res.growthMbPerHr).toBeGreaterThan(2000);
  });

  it("filters by category and query, and sorts reliably", () => {
    const rows = [
      makeRow({ key: "main", pid: 1, kind: "main", title: "Context Main", footprintKb: 180_000 }),
      makeRow({ key: "tab1", pid: 2, kind: "tab", title: "Linear", footprintKb: 420_000, leakLevel: "likely" }),
      makeRow({ key: "ext1", pid: 3, kind: "extension", title: "1Password", footprintKb: 60_000 }),
    ];
    expect(filterProcessRows(rows, "app", "").map((r) => r.key)).toEqual(["main"]);
    expect(filterProcessRows(rows, "tabs", "").map((r) => r.key)).toEqual(["tab1"]);
    expect(filterProcessRows(rows, "extensions", "").map((r) => r.key)).toEqual(["ext1"]);
    expect(filterProcessRows(rows, "leaks", "").map((r) => r.key)).toEqual(["tab1"]);
    expect(filterProcessRows(rows, "all", "pass").map((r) => r.key)).toEqual(["ext1"]);
    expect(sortProcessRows(rows, "footprint", "desc").map((r) => r.key)).toEqual(["tab1", "main", "ext1"]);
  });
});
