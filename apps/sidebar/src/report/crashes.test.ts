import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { crashesReport } from "./crashes";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "crashes-cli-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("crashesReport", () => {
  it("summarizes bundles, uncaptured .ips reports, errors.jsonl, and minidump counts", () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, "crashes"), { recursive: true });
    mkdirSync(join(dir, "ips"), { recursive: true });
    mkdirSync(join(dir, "minidumps"), { recursive: true });

    writeFileSync(
      join(dir, "crashes", "2026-12-02T10-15-00-000Z-renderer-gone.json"),
      JSON.stringify({
        at: "2026-12-02T10:15:00.000Z",
        kind: "renderer-gone",
        message: "context renderer gone: oom (exit 137), reloading",
        where: "context",
        build: { commit: "abcdef123456", branch: "main", dirty: false },
        breadcrumbs: [{ at: "2026-12-02T10:14:58.000Z", cat: "context-window", msg: "created" }],
      }),
    );
    writeFileSync(
      join(dir, "ips", "Context-2026-12-02-102000.ips"),
      [
        JSON.stringify({ app_name: "Context" }),
        JSON.stringify({
          procName: "Context",
          exception: { type: "EXC_CRASH", signal: "SIGABRT" },
          faultingThread: 0,
          usedImages: [{ name: "Context" }],
          threads: [{ frames: [{ imageIndex: 0, symbol: "abort" }] }],
        }),
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "errors.jsonl"),
      [
        JSON.stringify({ at: "2026-12-02T10:10:00.000Z", source: "main", level: "error", message: "boom" }),
        JSON.stringify({ at: "2026-12-02T10:11:00.000Z", source: "main", level: "error", message: "boom" }),
      ].join("\n") + "\n",
    );
    writeFileSync(join(dir, "minidumps", "dump1.dmp"), "dmp");

    const output = crashesReport(["--from", dir]).join("\n");
    expect(output).toContain("1 bundles, 1 .ips, 1 minidumps");
    expect(output).toContain("[renderer-gone] [main@abcdef12]");
    expect(output).toContain("context renderer gone: oom");
    expect(output).toContain("[context-window] created");
    expect(output).toContain("Uncaptured macOS .ips reports (1):");
    expect(output).toContain("EXC_CRASH SIGABRT");
    expect(output).toContain("2x  2026-12-02T10:11:00.000Z  [main] boom");
  });
});
