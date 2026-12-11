import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { resolveT3VersionFromLauncher } from "./localServer";

const tempDirs: string[] = [];

function makePackageDir(pkgJson: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), "agents-t3-ver-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "bin"), { recursive: true });
  if (pkgJson !== null) {
    writeFileSync(join(dir, "package.json"), pkgJson, "utf8");
  }
  return join(dir, "bin", "t3.mjs");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("resolveT3VersionFromLauncher", () => {
  it("reads the trimmed version from the package.json beside bin/t3.mjs", () => {
    const launcher = makePackageDir(JSON.stringify({ name: "t3", version: " 0.1.14 " }));
    expect(resolveT3VersionFromLauncher(launcher)).toBe("0.1.14");
  });

  it("throws a clear error when package.json is missing or lacks a non-empty version", () => {
    expect(() => resolveT3VersionFromLauncher(makePackageDir(null))).toThrow(/Could not read t3 package manifest/);
    expect(() => resolveT3VersionFromLauncher(makePackageDir(JSON.stringify({ name: "t3" })))).toThrow(
      /Invalid or missing "version"/,
    );
    expect(() => resolveT3VersionFromLauncher(makePackageDir(JSON.stringify({ version: "   " })))).toThrow(
      /Invalid or missing "version"/,
    );
  });
});
