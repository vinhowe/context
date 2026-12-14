import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { mkDiskTempDir } from "./disk-tmp.ts";
import {
  beginSetupMarkers,
  finishSetupMarkers,
  linkLocalConfigs,
  parseStoreDirFromModulesYaml,
} from "./setup-worktree.ts";

void describe("setup-worktree markers", () => {
  void it("transitions running -> done on success and clears running marker", () => {
    const tmp = mkDiskTempDir("setup-worktree-ok-");
    try {
      const paths = beginSetupMarkers(tmp.dir, 4242);
      assert.equal(readFileSync(paths.running, "utf8").trim(), "4242");
      assert.equal(existsSync(paths.done), false);

      finishSetupMarkers(paths, 0);
      assert.equal(existsSync(paths.running), false);
      assert.equal(existsSync(paths.done), true);
      assert.equal(existsSync(paths.failed), false);
    } finally {
      tmp.cleanup();
    }
  });

  void it("transitions running -> failed with error tail on non-zero exit", () => {
    const tmp = mkDiskTempDir("setup-worktree-fail-");
    try {
      const paths = beginSetupMarkers(tmp.dir, 99);
      finishSetupMarkers(paths, 1, "ERR_PNPM_LOCKFILE_MISMATCH");
      assert.equal(existsSync(paths.running), false);
      assert.equal(existsSync(paths.done), false);
      const failed = readFileSync(paths.failed, "utf8");
      assert.match(failed, /code 1/);
      assert.match(failed, /ERR_PNPM_LOCKFILE_MISMATCH/);
    } finally {
      tmp.cleanup();
    }
  });
});

void describe("linkLocalConfigs", () => {
  void it("symlinks present source files and never overwrites real files in the worktree", () => {
    const root = mkDiskTempDir("setup-worktree-src-");
    const wt = mkDiskTempDir("setup-worktree-dst-");
    try {
      writeFileSync(join(root.dir, ".env"), "FOO=bar\n");
      mkdirSync(join(root.dir, "apps/canvas-ipad/Configs"), { recursive: true });
      writeFileSync(join(root.dir, "apps/canvas-ipad/Configs/Local.xcconfig"), "TEAM=ABC\n");
      // Real file already in worktree must survive untouched.
      writeFileSync(join(wt.dir, ".env"), "CUSTOM=1\n");

      const linked = linkLocalConfigs(root.dir, wt.dir, [
        ".env",
        "apps/canvas-ipad/Configs/Local.xcconfig",
        "missing.env",
      ]);
      assert.deepEqual(linked, ["apps/canvas-ipad/Configs/Local.xcconfig"]);
      assert.equal(readFileSync(join(wt.dir, ".env"), "utf8"), "CUSTOM=1\n");
      assert.equal(lstatSync(join(wt.dir, ".env")).isSymbolicLink(), false);
      const xcconfigDst = join(wt.dir, "apps/canvas-ipad/Configs/Local.xcconfig");
      assert.equal(lstatSync(xcconfigDst).isSymbolicLink(), true);
      assert.equal(readlinkSync(xcconfigDst), join(root.dir, "apps/canvas-ipad/Configs/Local.xcconfig"));
    } finally {
      root.cleanup();
      wt.cleanup();
    }
  });
});

void describe("parseStoreDirFromModulesYaml", () => {
  void it("extracts quoted and unquoted storeDir paths", () => {
    assert.equal(
      parseStoreDirFromModulesYaml("hoistedDependencies: {}\nstoreDir: /home/vin/.pnpm-store\n"),
      "/home/vin/.pnpm-store",
    );
    assert.equal(parseStoreDirFromModulesYaml("storeDir: '/mnt/data/.pnpm-store'\n"), "/mnt/data/.pnpm-store");
    assert.equal(parseStoreDirFromModulesYaml("packageManager: pnpm@12\n"), null);
  });
});
