import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { BreadcrumbRing, matchesAppIps, parseIpsReport } from "$shared/crashes";
import { previousCrashes, readUncleanPreviousSession, writeCrashBundle, writeSessionRecord } from "./crash-report.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "crash-report-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const SAMPLE_IPS = [
  JSON.stringify({ app_name: "Context", timestamp: "2026-12-02 10:00:00.00 -0700" }),
  JSON.stringify({
    procName: "Context Helper (GPU)",
    exception: { type: "EXC_BAD_ACCESS", signal: "SIGSEGV" },
    termination: { namespace: "SIGNAL", indicator: "Segmentation fault: 11" },
    asi: { libsystem_c: ["CHECK failed: gpu_channel"] },
    faultingThread: 0,
    usedImages: [{ name: "Electron Framework" }, { name: "wm.node" }],
    threads: [
      {
        name: "CrGpuMain",
        frames: [
          { imageIndex: 0, symbol: "gpu::CommandBuffer::Flush" },
          { imageIndex: 1, imageOffset: 4096 },
        ],
      },
    ],
  }),
].join("\n");

describe("matchesAppIps and parseIpsReport", () => {
  it("matches both Context*.ips and Electron*.ips reports", () => {
    expect(matchesAppIps("Context-2026-12-02-100000.ips")).toBe(true);
    expect(matchesAppIps("Context Helper (Renderer)-2026-12-02.ips")).toBe(true);
    expect(matchesAppIps("Electron-2026-12-02-100000.ips")).toBe(true);
    expect(matchesAppIps("Safari-2026-12-02-100000.ips")).toBe(false);
  });

  it("extracts process name, exception, termination, ASI, thread name, and frames from .ips", () => {
    const parsed = parseIpsReport("/tmp/Context-1.ips", SAMPLE_IPS);
    expect(parsed).not.toBeNull();
    expect(parsed?.message).toContain("[Context Helper (GPU)]");
    expect(parsed?.message).toContain("EXC_BAD_ACCESS SIGSEGV");
    expect(parsed?.message).toContain("Segmentation fault: 11");
    expect(parsed?.stack).toContain("thread: CrGpuMain");
    expect(parsed?.stack).toContain("CHECK failed: gpu_channel");
    expect(parsed?.stack).toContain("Electron Framework gpu::CommandBuffer::Flush");
    expect(parsed?.stack).toContain("wm.node +4096");
  });
});

describe("previousCrashes, session sentinel, and crash bundles", () => {
  it("collects new Context .ips reports and Crashpad .dmp minidumps since last start", () => {
    const root = makeTempDir();
    const logsDir = join(root, "logs");
    const reportsDir = join(root, "DiagnosticReports");
    const dumpsDir = join(root, "Crashpad");
    mkdirSync(logsDir, { recursive: true });
    mkdirSync(reportsDir, { recursive: true });
    mkdirSync(join(dumpsDir, "completed"), { recursive: true });

    // First run initializes last-start marker and returns empty.
    expect(previousCrashes(logsDir, { reportsDir, crashDumpsDir: dumpsDir })).toEqual([]);

    // Crash artifacts written after start marker are picked up on next boot.
    // Bump mtime explicitly so Linux CLOCK_REALTIME_COARSE filesystem ticks can't lag behind Date.now().
    const ipsPath = join(reportsDir, "Context-2026-12-02.ips");
    const dmpPath = join(dumpsDir, "completed", "abc123.dmp");
    writeFileSync(ipsPath, SAMPLE_IPS);
    writeFileSync(dmpPath, "minidump");
    const startedAtMs = Number(readFileSync(join(logsDir, "last-start"), "utf8"));
    const afterStart = new Date(startedAtMs + 5_000);
    utimesSync(ipsPath, afterStart, afterStart);
    utimesSync(dmpPath, afterStart, afterStart);
    const found = previousCrashes(logsDir, { reportsDir, crashDumpsDir: dumpsDir });
    expect(found).toHaveLength(2);
    expect(found.map((c) => c.kind).sort()).toEqual(["ips", "minidump"]);
  });

  it("detects unclean previous sessions unless shutdown was clean or restart was planned", () => {
    const dir = makeTempDir();
    const ring = new BreadcrumbRing(3);
    ring.push("lifecycle", "one");
    ring.push("lifecycle", "two");
    ring.push("lifecycle", "three");
    ring.push("lifecycle", "four");
    expect(ring.snapshot().map((b) => b.msg)).toEqual(["two", "three", "four"]);

    writeSessionRecord(dir, {
      pid: 42,
      startedAt: "2026-12-02T10:00:00.000Z",
      clean: false,
      build: { commit: "deadbeef1234", branch: "main", dirty: false },
      breadcrumbs: ring.snapshot(),
    });
    expect(readUncleanPreviousSession(dir, true)).toBeNull();
    const unclean = readUncleanPreviousSession(dir, false);
    expect(unclean?.pid).toBe(42);
    expect(unclean?.breadcrumbs).toHaveLength(3);

    writeSessionRecord(dir, {
      pid: 42,
      startedAt: "2026-12-02T10:00:00.000Z",
      endedAt: "2026-12-02T10:05:00.000Z",
      clean: true,
      breadcrumbs: [],
    });
    expect(readUncleanPreviousSession(dir, false)).toBeNull();
  });

  it("writes crash bundles and prunes to the newest 30 files", () => {
    const dir = makeTempDir();
    for (let i = 0; i < 34; i++) {
      writeCrashBundle(dir, {
        at: `2026-12-02T10:${String(i).padStart(2, "0")}:00.000Z`,
        kind: "renderer-gone",
        message: `crash ${String(i)}`,
      });
    }
    const kept = readdirSync(join(dir, "crashes")).sort();
    expect(kept).toHaveLength(30);
    expect(kept[0]).toContain("10-04-00");
    expect(kept.at(-1)).toContain("10-33-00");
  });
});
